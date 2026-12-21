import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { OpamiProtect } from "opami-protect";
import { z } from "zod";
import { ok, runTool } from "../tool-result.js";

export const detectPiiInput = {
  text: z.string().describe("The text to scan."),
  exclude: z
    .array(z.string())
    .max(50)
    .optional()
    .describe("Categories, sub-categories or types to leave out of the results. At most 50 entries."),
};

export const detectPiiOutput = z.object({
  detections: z.array(
    z.object({
      text: z.string().describe("The real value found."),
      type: z.string(),
      start: z.number().int().min(0).describe("Start offset in UTF-16 code units, as a JavaScript string index: text.slice(start, end) equals the detection text."),
      end: z.number().int().min(0).describe("End offset in UTF-16 code units, as a JavaScript string index (exclusive)."),
      entity_id: z.string(),
      score: z
        .number()
        .min(0)
        .max(1)
        .describe("The model's confidence, 0 to 1. Not calibrated. 1 where the model gives no score (checksum-validated values, rules, untyped spans)."),
    }),
  ),
  usage: z.object({ characters: z.number().int(), cost_eur: z.string() }),
  model_ms: z
    .number()
    .int()
    .min(0)
    .nullable()
    .describe("The time the model itself took, in whole milliseconds; null if the API did not send it."),
  request_id: z.string(),
});

export type DetectPiiOutput = z.infer<typeof detectPiiOutput>;

const DESCRIPTION =
  "Finds private and sensitive data (names, emails, phone numbers and similar) in a text and returns each one with its " +
  "type and position, without changing the text. The text is sent to the Opami Protect API, which keeps " +
  "nothing. Each detection includes the real value, so the result shows the private data to you; use " +
  "protect_text instead to avoid seeing it. start and end are UTF-16 code units, as JavaScript string " +
  "indices, so text.slice(start, end) gives the value. score is the model's confidence from 0 to 1 (not " +
  "calibrated; 1 for checksum-validated values and rule matches). model_ms is the model's own run time. " +
  "exclude takes at most 50 entries.";

export function registerDetectPii(server: McpServer, getClient: () => OpamiProtect): void {
  server.registerTool(
    "detect_pii",
    { description: DESCRIPTION, inputSchema: detectPiiInput, outputSchema: detectPiiOutput },
    ({ text, exclude }) =>
      runTool(async () => {
        const r = await getClient().detect({ text, output: "detections", ...(exclude && { exclude }) });
        return ok(detectPiiOutput, {
          detections: r.detections.map((d) => ({
            text: d.text,
            type: d.type,
            start: d.start,
            end: d.end,
            entity_id: d.entityId,
            score: d.score,
          })),
          usage: { characters: r.usage.characters, cost_eur: r.usage.costEur },
          model_ms: r.modelMs,
          request_id: r.requestId,
        });
      }),
  );
}
