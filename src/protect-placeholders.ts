import type { OpamiProtect, Placeholder } from "opami-protect";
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
) {
  const options = exclude ? { exclude } : {};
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
