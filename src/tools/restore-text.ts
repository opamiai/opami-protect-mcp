import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { restore } from "opami-protect";
import { z } from "zod";
import { conversationField, firstEntries, type ConversationStore } from "../conversations.js";
import { MAX_MAPS, type MapStore } from "../map-store.js";
import { ToolError, ok, runTool } from "../tool-result.js";

export const restoreTextInput = {
  text: z.string().describe("Text that holds placeholders such as [PERSON_1]."),
  map_id: z.string().min(1).optional().describe("The map_id returned by protect_text or protect_file."),
  conversation: conversationField
    .optional()
    .describe("Instead of map_id: the conversation id you gave protect_text or protect_file. Give one of the two."),
};

export const restoreTextOutput = z.object({
  restored_text: z.string(),
  restored_count: z.number().int().nonnegative().describe("Placeholders put back (each occurrence counts)."),
  not_found_count: z
    .number()
    .int()
    .nonnegative()
    .describe("Placeholder-shaped tokens such as [PERSON_7] that are not in this map_id's map; left as written."),
});

export type RestoreTextOutput = z.infer<typeof restoreTextOutput>;

const TOKEN = /\[[^[\]]+\]/g; // same tokenizer as SDK restore
const PLACEHOLDER_SHAPE = /^\[[A-Za-z][A-Za-z0-9_]*_[0-9]{1,6}\]$/; // API placeholder grammar

export function countPlaceholders(
  text: string,
  entries: readonly { placeholder: string }[],
): { restored: number; notFound: number } {
  const known = new Set(entries.map((e) => e.placeholder));
  let restored = 0;
  let notFound = 0;
  for (const [tok] of text.matchAll(TOKEN)) {
    if (known.has(tok)) restored++;
    else if (PLACEHOLDER_SHAPE.test(tok)) notFound++;
  }
  return { restored, notFound };
}

const DESCRIPTION =
  "Puts the real details back into a text that holds placeholders, using the placeholder map the server " +
  "kept for a map_id from protect_text or protect_file. It runs locally: no network call and no API key. " +
  "The result contains the real private and sensitive data, so call it only when you need them. Placeholders that " +
  "are not in this map (for example from another map_id, or edited) stay as written. The result gives " +
  "restored_count and not_found_count, so check not_found_count before you use the text. The maps live only in this server's memory: after a restart the " +
  "map is gone, so protect the text again. With conversation instead of map_id, it restores from that conversation's label table.";

export const MAP_NOT_FOUND =
  "No placeholder map for this map_id: it is gone. It may have been dropped to save memory (this server keeps only the " +
  `${MAX_MAPS} most recent maps), or the server has restarted. Protect the original text again with protect_text or protect_file, then restore with the new map_id.`;

export function conversationNotFound(id: string): string {
  return `No label table for conversation "${id}": it was never started, it was dropped after 2 hours without use or to save memory, or the server has restarted. Protect the text again with the same conversation id.`;
}

export function registerRestoreText(server: McpServer, store: MapStore, conversations?: ConversationStore): void {
  server.registerTool(
    "restore_text",
    {
      description: DESCRIPTION,
      inputSchema: restoreTextInput,
      outputSchema: restoreTextOutput,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ text, map_id, conversation }) =>
      runTool(() => {
        if ((map_id === undefined) === (conversation === undefined)) {
          throw new ToolError("invalid_arguments", "Give either map_id or conversation, not both and not neither.");
        }
        let entries: readonly { placeholder: string; text: string }[] | undefined;
        if (conversation !== undefined) {
          const table = conversations?.get(conversation);
          if (!table) throw new ToolError("conversation_not_found", conversationNotFound(conversation));
          entries = firstEntries(table);
        } else {
          entries = store.get(map_id!);
          if (!entries) throw new ToolError("map_not_found", MAP_NOT_FOUND);
        }
        const { restored, notFound } = countPlaceholders(text, entries);
        return ok(restoreTextOutput, { restored_text: restore(text, entries), restored_count: restored, not_found_count: notFound });
      }),
  );
}
