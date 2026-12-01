import { randomBytes } from "node:crypto";

/** One placeholder and the real value behind it. */
export interface MapEntry {
  readonly placeholder: string;
  readonly entity_id: string;
  readonly type: string;
  readonly text: string;
}

/** The most placeholder maps the store keeps. */
export const MAX_MAPS = 500;

/**
 * Placeholder maps for this session. Memory only: no disk, no logging.
 * Holds at most MAX_MAPS maps; adding past that drops the oldest by insertion.
 * `get` does not refresh a map's age.
 */
export class MapStore {
  readonly #maps = new Map<string, readonly MapEntry[]>();

  /** Copies and freezes the entries and returns a new `map_id`. */
  put(entries: readonly MapEntry[]): string {
    const copy = Object.freeze(entries.map((e) => Object.freeze({ ...e })));
    const id = "map_" + randomBytes(9).toString("base64url");
    while (this.#maps.size >= MAX_MAPS) {
      const oldest = this.#maps.keys().next();
      if (oldest.done) break;
      this.#maps.delete(oldest.value);
    }
    this.#maps.set(id, copy);
    return id;
  }

  get(id: string): readonly MapEntry[] | undefined {
    return this.#maps.get(id);
  }

  get size(): number {
    return this.#maps.size;
  }

  /** Never exposes the maps themselves. */
  toJSON(): { maps: number } {
    return { maps: this.size };
  }
}
