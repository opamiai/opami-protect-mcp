import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { OpamiProtect } from "opami-protect";
import { z } from "zod";
import { readTextFile } from "../file-text.js";
import { type LabelDeps } from "../conversations.js";
import type { MapStore } from "../map-store.js";
import { protectPlaceholders } from "../protect-placeholders.js";
import { ok, runTool } from "../tool-result.js";
import { openWorkspaceFile } from "../workspace.js";
import { CONVERSATION_NOTE, LONG_TEXT_NOTE, protectTextInput } from "./protect-text.js";

export const protectFileInput = {
  path: z
    .string()
    .min(1)
    .describe(
      "Path of a UTF-8 text file inside the client's workspace folders. Absolute, or relative when the client shares exactly one folder.",
    ),
  exclude: protectTextInput.exclude,
  conversation: protectTextInput.conversation,
};

export const protectFileOutput = z.object({
  placeholder_text: z.string(),
  map_id: z.string(),
  placeholder_count: z.number(),
  usage: z.object({ characters: z.number(), cost_eur: z.string() }),
  request_id: z.string(),
  request_ids: z
    .array(z.string())
    .optional()
    .describe("Only when the text was split: one request id per part, in order. request_id is the first."),
});

export type ProtectFileOutput = z.infer<typeof protectFileOutput>;

const DESCRIPTION =
  "Hides private and sensitive data (names, emails, phone numbers and similar) in a local UTF-8 text file without putting the file's content in your context. " +
  "Pass the file's path inside the workspace folders your client shares. " +
  "The server reads the file itself and sends its text to the Opami Protect API, which keeps nothing. " +
  "It returns the text with placeholders such as [PERSON_1] and a short map_id. " +
  "This is pseudonymisation, and it can be reversed: the server keeps the placeholder map in its own memory for this session, and restore_text with that map_id puts the real values back. " +
  "The real values stay in the server: protect_file has no return_map, so they and the map are never in the result. " +
  "Text files of up to 1 MB only; PDF, DOCX and other binary files are refused. " +
  "Files outside the workspace folders are refused, including through symlinks. " +
  LONG_TEXT_NOTE.replace("Placeholders mode splits a text", "It splits a file") +
  " " +
  CONVERSATION_NOTE;

export function registerProtectFile(
  server: McpServer,
  store: MapStore,
  getClient: () => OpamiProtect,
  labels?: LabelDeps,
): void {
  server.registerTool(
    "protect_file",
    {
      description: DESCRIPTION,
      inputSchema: protectFileInput,
      outputSchema: protectFileOutput,
    },
    ({ path, exclude, conversation }) =>
      runTool(async () => {
        const { handle, stat } = await openWorkspaceFile(server.server, path);
        try {
          const text = await readTextFile(handle, stat);
          const r = await protectPlaceholders(getClient(), store, text, exclude, conversation !== undefined && labels ? { id: conversation, ...labels } : undefined);
          return ok(protectFileOutput, {
            placeholder_text: r.placeholder_text,
            map_id: r.map_id,
            placeholder_count: r.placeholder_count,
            usage: r.usage,
            request_id: r.request_id,
            ...(r.request_ids.length > 1 && { request_ids: r.request_ids }),
          });
        } finally {
          await handle.close().catch(() => undefined);
        }
      }),
  );
}
