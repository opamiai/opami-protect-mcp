import type { OpamiProtect, Placeholder } from "opami-protect";
import { assertTableFits, type ConversationStore } from "./conversations.js";
import type { LabelChannel, LabelTable } from "./labels-transport.js";
import type { MapStore } from "./map-store.js";
import { markSplit, ToolError } from "./tool-result.js";

/** The most Unicode code points the API takes in one request; longer texts go through an SDK Session. */
export const MAX_CHARS_PER_REQUEST = 20_000;

/** True when `text` has more than `max` code points. Stops counting as soon as it knows. */
export function longerThan(text: string, max: number): boolean {
  if (text.length <= max) return false; // code points never outnumber UTF-16 units
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) i++; // a surrogate pair is one code point
    }
    if (++n > max) return true;
  }
  return false;
}

function unexpected(): ToolError {
  return new ToolError("unexpected_response", "Unexpected response from the API");
}

function toEntries(placeholders: readonly Placeholder[]) {
  return placeholders.map((p) => ({ placeholder: p.placeholder, entity_id: p.entityId, type: p.type, text: p.text }));
}

/**
 * Protects `text` in placeholders mode and keeps the map in the store. Shared by protect_text and protect_file.
 *
 * Up to MAX_CHARS_PER_REQUEST code points: one SDK `protect` call, the same request as before sessions existed.
 * Longer: a new SDK Session for this one call, which splits the text into overlapping parts (one request each),
 * links labels by exact spelling and merges the parts. The session's merged map is kept under one map_id; the
 * session itself is dropped, so two calls never share labels. The map stays in memory and is never sent.
 */
export async function protectPlaceholders(
  client: OpamiProtect,
  store: MapStore,
  text: string,
  exclude?: string[],
  labels?: LabelContext,
) {
  const options = exclude ? { exclude } : {};
  if (labels) return protectWithLabels(labels, store, text, options);
  if (!longerThan(text, MAX_CHARS_PER_REQUEST)) {
    const r = await client.protect(text, options);
    if (typeof r.text !== "string" || !Array.isArray(r.placeholders)) throw unexpected();
    const entries = toEntries(r.placeholders);
    return {
      placeholder_text: r.text,
      map_id: store.put(entries),
      placeholder_count: entries.length,
      entries,
      usage: { characters: r.usage.characters, cost_eur: r.usage.costEur },
      request_id: r.requestId,
      request_ids: [r.requestId],
    };
  }
  const session = client.session({ maxChars: MAX_CHARS_PER_REQUEST });
  let r: Awaited<ReturnType<typeof session.protect>>;
  try {
    r = await session.protect(text, options);
  } catch (err) {
    throw markSplit(err);
  }
  const first = r.requestIds[0];
  if (typeof r.text !== "string" || first === undefined) throw unexpected();
  const entries = toEntries(session.placeholders);
  return {
    placeholder_text: r.text,
    map_id: store.put(entries),
    placeholder_count: entries.length,
    entries,
    usage: { characters: r.usage.characters, cost_eur: r.usage.costEur },
    request_id: first,
    request_ids: r.requestIds,
  };
}

/** What a call with a `conversation` needs: its id, the table store and a way to build a labelled SDK client. */
export interface LabelContext {
  readonly id: string;
  readonly conversations: ConversationStore;
  readonly getLabelClient: (channel: LabelChannel) => OpamiProtect;
}

/** Splits `text` into pieces of at most `max` code points, cutting at a blank line, a line break or a space when one is near. */
export function splitForLabels(text: string, max: number = MAX_CHARS_PER_REQUEST): string[] {
  if (!longerThan(text, max)) return [text];
  const parts: string[] = [];
  let pos = 0;
  while (pos < text.length) {
    let end = pos;
    for (let n = 0; end < text.length && n < max; n++) {
      const c = text.charCodeAt(end);
      const d = end + 1 < text.length ? text.charCodeAt(end + 1) : 0;
      end += c >= 0xd800 && c <= 0xdbff && d >= 0xdc00 && d <= 0xdfff ? 2 : 1;
    }
    if (end < text.length) {
      const min = pos + Math.floor((end - pos) * 0.8);
      for (const sep of ["\n\n", "\n", " "]) {
        const at = text.lastIndexOf(sep, end - sep.length);
        if (at >= min) {
          end = at + sep.length;
          break;
        }
      }
    }
    parts.push(text.slice(pos, end));
    pos = end;
  }
  return parts;
}

/** Adds decimal strings such as "0.00001800" without rounding. */
function sumDecimals(values: readonly string[]): string {
  const places = Math.max(0, ...values.map((v) => (v.split(".")[1] ?? "").length));
  let total = 0n;
  for (const v of values) {
    const [whole = "0", frac = ""] = v.split(".");
    total += BigInt(whole + frac.padEnd(places, "0"));
  }
  const digits = total.toString().padStart(places + 1, "0");
  return places === 0 ? digits : `${digits.slice(0, -places)}.${digits.slice(-places)}`;
}

/**
 * Placeholders mode with a conversation's label table. The table goes out with each part, in order, and the
 * answer's table goes out with the next one; the new table is kept only when every part succeeded, so a failed
 * call can be repeated. The API links labels across parts through the table, so no SDK Session is used here.
 * Calls on one conversation run one after another. The table never leaves memory except to the API.
 */
async function protectWithLabels(
  labels: LabelContext,
  store: MapStore,
  text: string,
  options: { exclude?: string[] },
) {
  return labels.conversations.run(labels.id, async () => {
    let table: LabelTable = labels.conversations.get(labels.id) ?? { entries: [] };
    assertTableFits(labels.id, table);
    const channel: LabelChannel = { send: table, received: undefined };
    const client = labels.getLabelClient(channel);
    const pieces = splitForLabels(text);
    const out: string[] = [];
    const entries: ReturnType<typeof toEntries> = [];
    const seen = new Set<string>();
    const costs: string[] = [];
    const requestIds: string[] = [];
    let characters = 0;
    for (const piece of pieces) {
      if (pieces.length > 1 && piece.trim() === "") {
        out.push(piece);
        continue;
      }
      channel.send = table;
      channel.received = undefined;
      let r: Awaited<ReturnType<OpamiProtect["protect"]>>;
      try {
        r = await client.protect(piece, options);
      } catch (err) {
        throw pieces.length > 1 ? markSplit(err) : err;
      }
      if (typeof r.text !== "string" || !Array.isArray(r.placeholders) || !channel.received) throw unexpected();
      table = channel.received;
      out.push(r.text);
      for (const e of toEntries(r.placeholders)) {
        if (seen.has(e.placeholder)) continue;
        seen.add(e.placeholder);
        entries.push(e);
      }
      costs.push(r.usage.costEur);
      characters += r.usage.characters;
      requestIds.push(r.requestId);
    }
    const first = requestIds[0];
    if (first === undefined) throw unexpected();
    labels.conversations.set(labels.id, table);
    return {
      placeholder_text: out.join(""),
      map_id: store.put(entries),
      placeholder_count: entries.length,
      entries,
      usage: { characters, cost_eur: sumDecimals(costs) },
      request_id: first,
      request_ids: requestIds,
    };
  });
}
