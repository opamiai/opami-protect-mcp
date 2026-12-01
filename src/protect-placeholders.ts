import type { OpamiProtect } from "opami-protect";
import type { MapStore } from "./map-store.js";
import { ToolError } from "./tool-result.js";

/** One SDK protect call in placeholders mode; keeps the map in the store. Shared by protect_text and protect_file. */
export async function protectPlaceholders(
  client: OpamiProtect,
  store: MapStore,
  text: string,
  exclude?: string[],
) {
  const r = await client.protect(text, exclude ? { exclude } : {});
  if (typeof r.text !== "string" || !Array.isArray(r.placeholders)) {
    throw new ToolError("unexpected_response", "Unexpected response from the API");
  }
  const entries = r.placeholders.map((p) => ({
    placeholder: p.placeholder,
    entity_id: p.entityId,
    type: p.type,
    text: p.text,
  }));
  const mapId = store.put(entries);
  return {
    placeholder_text: r.text,
    map_id: mapId,
    placeholder_count: entries.length,
    entries,
    usage: { characters: r.usage.characters, cost_eur: r.usage.costEur },
    request_id: r.requestId,
  };
}
