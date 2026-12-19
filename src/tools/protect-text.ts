import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { OpamiProtect } from "opami-protect";
import { z } from "zod";
import { conversationField, type LabelDeps } from "../conversations.js";
import type { MapStore } from "../map-store.js";
import { protectPlaceholders } from "../protect-placeholders.js";
import { fail, ok, runTool, ToolError } from "../tool-result.js";

export const protectTextInput = {
  text: z.string().min(1).describe("The text to protect. Must not be empty."),
  exclude: z
    .array(z.string())
    .max(50)
    .optional()
    .describe('Categories, sub-categories or types to leave as they are (for example "contact.email"). At most 50.'),
  output: z
    .enum(["placeholders", "replace"])
    .optional()
    .describe('"placeholders" (default) or "replace" (fake data in 7 languages, costs 2x, cannot be restored).'),
  conversation: conversationField
    .optional()
    .describe(
      "A short id you choose, such as a chat or task id. Calls with the same id give the same person the same label. Placeholders mode only.",
    ),
  return_map: z
    .boolean()
    .optional()
    .describe("Also return the placeholder map with the real values. Default false."),
};

export const protectTextOutput = z.object({
  output: z.enum(["placeholders", "replace"]),
  placeholder_text: z.string().optional(),
  map_id: z.string().optional(),
  placeholder_count: z.number().optional(),
  placeholders: z
    .array(
      z.object({
        placeholder: z.string(),
        entity_id: z.string(),
        type: z.string(),
        text: z.string(),
      }),
    )
    .optional(),
  replaced_text: z.string().optional(),
  usage: z.object({ characters: z.number(), cost_eur: z.string() }),
  request_id: z.string(),
  request_ids: z
    .array(z.string())
    .optional()
    .describe("Only when the text was split: one request id per part, in order. request_id is the first."),
});

export type ProtectTextOutput = z.infer<typeof protectTextOutput>;

/** Shared by protect_text and protect_file. */
export const LONG_TEXT_NOTE =
  "Placeholders mode splits a text longer than 20,000 characters into overlapping parts, one API request each, and " +
  "returns one placeholder text and one map_id. The overlap is billed (about 1% of a long text). Labels are linked " +
  'across parts by exact spelling, so "Ana Silva" and "Dr. Silva" in different parts can stay two labels. If a later ' +
  "part fails, earlier parts have already run and may have been billed; calling again sends every part again.";

/** Shared by protect_text and protect_file. */
export const CONVERSATION_NOTE =
  "With conversation, the server keeps a label table for that id in its own memory (at most 200 conversations, " +
  "dropped after 2 hours without use, never written to disk), so the same person keeps the same label in later calls, " +
  "and restore_text with the same conversation puts the real values back. The table is sent to the API with each text, which keeps nothing.";

/** protect_text only (protect_file has no return_map). */
const RETURN_MAP_SPLIT_NOTE =
  " For a split text, return_map gives each entry's own placeholder as its entity_id, not an API entity id, so one " +
  "placeholder is one entity.";

const DESCRIPTION =
  "Hides private and sensitive data (names, emails, phone numbers and similar) in a text by replacing them with " +
  "placeholders such as [PERSON_1]. The text is sent to the Opami Protect API, which keeps nothing. " +
  "This is pseudonymisation, and it can be reversed: the server keeps the placeholder map in its own memory for this session and " +
  "returns a short map_id, and restore_text with that map_id puts the real values back. The real values " +
  "stay in the server and out of the result unless return_map is true. output: \"replace\" swaps in fake data instead; it " +
  "works in 7 languages, costs twice as much and cannot be restored. " +
  LONG_TEXT_NOTE +
  RETURN_MAP_SPLIT_NOTE +
  " " +
  CONVERSATION_NOTE;

export function registerProtectText(
  server: McpServer,
  store: MapStore,
  getClient: () => OpamiProtect,
  labels?: LabelDeps,
): void {
  server.registerTool(
    "protect_text",
    {
      description: DESCRIPTION,
      inputSchema: protectTextInput,
      outputSchema: protectTextOutput,
    },
    ({ text, exclude, output, return_map, conversation }) =>
      runTool(async () => {
        if (conversation !== undefined && output === "replace") {
          throw new ToolError("invalid_arguments", `conversation works only with output "placeholders" (conversation "${conversation}").`);
        }
        const client = getClient();
        if (output === "replace") {
          const r = await client.detect({ text, ...(exclude && { exclude }), output: "replace" });
          const replaced = (r as { replacedText?: unknown }).replacedText;
          if (typeof replaced !== "string") return fail("Unexpected response from the API");
          return ok(protectTextOutput, {
            output: "replace",
            replaced_text: replaced,
            usage: { characters: r.usage.characters, cost_eur: r.usage.costEur },
            request_id: r.requestId,
          });
        }
        const r = await protectPlaceholders(client, store, text, exclude, conversation !== undefined && labels ? { id: conversation, ...labels } : undefined);
        return ok(protectTextOutput, {
          output: "placeholders",
          placeholder_text: r.placeholder_text,
          map_id: r.map_id,
          placeholder_count: r.placeholder_count,
          ...(return_map === true && { placeholders: r.entries }),
          usage: r.usage,
          request_id: r.request_id,
          ...(r.request_ids.length > 1 && { request_ids: r.request_ids }),
        });
      }),
  );
}
