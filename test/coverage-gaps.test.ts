// Rows of the coverage map that no other test covers.
import { afterEach, describe, expect, it } from "vitest";
import { connect } from "./helpers/connect.js";
import { mockApi } from "./helpers/mock-api.js";
import { withRetryAfter } from "../src/tool-result.js";

const okBody = {
  request_id: "req_ok",
  model: "protect-v1",
  detections: [{ text: "Ana Silva", type: "person.name.full", start: 0, end: 9, entity_id: "e1" }],
  usage: { characters: 9, cost_eur: "0.00000900" },
};

let api: ReturnType<typeof mockApi> | undefined;
afterEach(() => {
  api?.restore();
  api = undefined;
});

function errorJson(res: Awaited<ReturnType<Awaited<ReturnType<typeof connect>>["client"]["callTool"]>>) {
  expect(res.isError).toBe(true);
  expect(res.structuredContent).toBeUndefined();
  return JSON.parse((res.content as { text: string }[])[0]!.text) as Record<string, unknown>;
}

describe("retry_after (HTTP)", () => {
  it.each([
    ["rate_limited", 429],
    ["model_busy", 503],
  ] as const)("%s with a Retry-After header gives retry_after in the tool error, then the next call works", async (code, status) => {
    const { client, close } = await connect();
    try {
      api = mockApi([
        { status, headers: { "retry-after": "61" }, body: { error: { code, message: `msg-${code}` }, request_id: "req_ra" } },
        { body: okBody },
      ]);
      const res = await client.callTool({ name: "detect_pii", arguments: { text: "Ana Silva" } });
      expect(errorJson(res)).toEqual({ message: withRetryAfter(`msg-${code}`, 61), code, request_id: "req_ra", retry_after: 61 });

      const next = await client.callTool({ name: "detect_pii", arguments: { text: "Ana Silva" } });
      expect(next.isError).toBeFalsy();
      expect(next.structuredContent).toMatchObject({ detections: okBody.detections });
    } finally {
      await close();
    }
  });

  it("no Retry-After header means no retry_after key", async () => {
    const { client, close } = await connect();
    try {
      api = mockApi([{ status: 429, body: { error: { code: "rate_limited", message: "slow" }, request_id: "req_x" } }]);
      const res = await client.callTool({ name: "detect_pii", arguments: { text: "Ana Silva" } });
      expect(errorJson(res)).not.toHaveProperty("retry_after");
    } finally {
      await close();
    }
  });
});
