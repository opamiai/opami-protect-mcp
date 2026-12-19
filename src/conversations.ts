import { z } from "zod";
import type { OpamiProtect } from "opami-protect";
import type { LabelChannel, LabelTable } from "./labels-transport.js";
import { ToolError } from "./tool-result.js";

/** The most conversations the store keeps. */
export const MAX_CONVERSATIONS = 200;
/** A conversation is dropped after this long without use. */
export const CONVERSATION_TTL_MS = 2 * 60 * 60 * 1000;
/** The API's limits for one label table. */
export const MAX_TABLE_ENTRIES = 5_000;
export const MAX_TABLE_TEXT_BYTES = 256 * 1024;

export const conversationField = z
  .string()
  .regex(/^[A-Za-z0-9._:@-]{1,64}$/, "1 to 64 characters: letters, digits and . _ : @ -")
  .describe("A short id you choose, such as a chat or task id.");

interface Held {
  table: LabelTable;
  usedAt: number;
}

/**
 * One label table per conversation id, for this server process. Memory only: no disk, no logging.
 * Holds at most MAX_CONVERSATIONS; the least recently used is dropped first, and a conversation unused for
 * CONVERSATION_TTL_MS is dropped. `get` and `set` count as use. Calls on one conversation run one after another.
 */
export class ConversationStore {
  readonly #held = new Map<string, Held>(); // oldest use first
  readonly #tails = new Map<string, Promise<unknown>>();
  readonly #now: () => number;
  readonly #max: number;
  readonly #ttl: number;

  constructor(now: () => number = Date.now, max: number = MAX_CONVERSATIONS, ttlMs: number = CONVERSATION_TTL_MS) {
    this.#now = now;
    this.#max = max;
    this.#ttl = ttlMs;
  }

  #sweep(): void {
    const now = this.#now();
    for (const [id, h] of this.#held) {
      if (now - h.usedAt <= this.#ttl) break;
      this.#held.delete(id);
    }
  }

  get(id: string): LabelTable | undefined {
    this.#sweep();
    const h = this.#held.get(id);
    if (!h) return undefined;
    this.#held.delete(id);
    this.#held.set(id, { table: h.table, usedAt: this.#now() });
    return h.table;
  }

  set(id: string, table: LabelTable): void {
    this.#sweep();
    this.#held.delete(id);
    while (this.#held.size >= this.#max) {
      const oldest = this.#held.keys().next();
      if (oldest.done) break;
      this.#held.delete(oldest.value);
    }
    this.#held.set(id, { table: Object.freeze({ ...table, entries: Object.freeze([...table.entries]) }), usedAt: this.#now() });
  }

  /** Runs `fn` after every earlier call on the same conversation has ended. */
  run<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.#tails.get(id) ?? Promise.resolve()).then(fn);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.#tails.set(id, tail);
    void tail.then(() => {
      if (this.#tails.get(id) === tail) this.#tails.delete(id);
    });
    return run;
  }

  get size(): number {
    this.#sweep();
    return this.#held.size;
  }

  /** Never exposes the tables themselves. */
  toJSON(): { conversations: number } {
    return { conversations: this.size };
  }
}

/** What protect_text and protect_file need to keep labels across calls. */
export interface LabelDeps {
  readonly conversations: ConversationStore;
  readonly getLabelClient: (channel: LabelChannel) => OpamiProtect;
}

/** The label context for a call, or undefined without a conversation. Fails loudly when labels cannot run. */
export function labelContext(conversation: string | undefined, labels: LabelDeps | undefined) {
  if (conversation === undefined) return undefined;
  if (!labels) {
    throw new ToolError("conversation_unavailable", `Labels are not available in this server, so conversation "${conversation}" was not used and nothing was sent.`);
  }
  return { id: conversation, ...labels };
}

/** Refuses a table the API would refuse. The message names the conversation id only. */
export function assertTableFits(id: string, table: LabelTable): void {
  let bytes = 0;
  for (const e of table.entries) bytes += Buffer.byteLength(e.text, "utf8");
  if (table.entries.length > MAX_TABLE_ENTRIES || bytes > MAX_TABLE_TEXT_BYTES) {
    throw new ToolError(
      "conversation_full",
      `The label table of conversation "${id}" is full (5,000 entries or 256 KiB). Use a new conversation id.`,
    );
  }
}

/** The first entry of each placeholder: the value to put back. */
export function firstEntries(table: LabelTable): { placeholder: string; text: string }[] {
  const seen = new Set<string>();
  const out: { placeholder: string; text: string }[] = [];
  for (const e of table.entries) {
    if (seen.has(e.placeholder)) continue;
    seen.add(e.placeholder);
    out.push({ placeholder: e.placeholder, text: e.text });
  }
  return out;
}
