import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { APIErrorCode } from "opami-protect";
import { MapStore } from "../src/map-store.js";
import { connect } from "./helpers/connect.js";
import { mockApi } from "./helpers/mock-api.js";

const TEXT = "Ana Silva wrote to ana@example.com";
const FILE_CONTENT = "FILE-CONTENT Ana Silva ana@example.com";
const usage = { characters: 34, cost_eur: "0.00003400" };
const detections = [{ text: "Ana Silva", type: "person.name.full", start: 0, end: 9, entity_id: "e1" }];
const placeholdersBody = {
  request_id: "req_ok",
  model: "protect-v1",
  detections,
  usage,
  placeholder_text: "[PERSON_1] wrote to [EMAIL_1]",
  placeholders: [{ placeholder: "[PERSON_1]", entity_id: "e1", type: "person.name.full", text: "Ana Silva" }],
};
const detectionsBody = { request_id: "req_ok", model: "protect-v1", detections, usage };

const CODES: [APIErrorCode, number][] = [
  ["unauthorized", 401],
  ["key_expired", 401],
  ["not_admitted", 403],
  ["account_blocked", 403],
  ["account_not_active", 403],
  ["forbidden", 403],
  ["invalid_request", 400],
  ["unknown_model", 400],
  ["unknown_category", 400],
  ["invalid_text", 400],
  ["text_too_long", 413],
  ["request_too_large", 413],
  ["request_timeout", 408],
  ["insufficient_credit", 402],
  ["idempotency_key_reused", 409],
  ["rate_limited", 429],
  ["model_busy", 503],
  ["model_unavailable", 503],
  ["service_unavailable", 503],
  ["access_check_unavailable", 503],
];

const TOOLS = ["protect_text", "detect_pii", "protect_file"] as const;
type Tool = (typeof TOOLS)[number];

let dir: string;
let api: ReturnType<typeof mockApi> | undefined;
let closers: (() => Promise<void>)[];

beforeEach(async () => {
  dir = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "apierr-")));
  await fsp.writeFile(path.join(dir, "in.txt"), FILE_CONTENT);
  closers = [];
});
afterEach(async () => {
  for (const c of closers) await c();
  api?.restore();
  api = undefined;
  await fsp.rm(dir, { recursive: true, force: true });
});

function argsFor(tool: Tool): Record<string, unknown> {
  return tool === "protect_file" ? { path: path.join(dir, "in.txt") } : { text: TEXT };
}
function successFor(tool: Tool) {
  return tool === "detect_pii" ? detectionsBody : placeholdersBody;
}
async function setup(store = new MapStore()) {
  const c = await connect({ store }, { roots: [dir] });
  closers.push(c.close);
  await c.client.listTools();
  return { client: c.client, store };
}
function parseError(res: Awaited<ReturnType<Awaited<ReturnType<typeof setup>>["client"]["callTool"]>>) {
  expect(res.isError).toBe(true);
  expect(res.structuredContent).toBeUndefined();
  const content = res.content as { type: string; text: string }[];
  expect(content).toHaveLength(1);
  expect(content[0]!.type).toBe("text");
  const serialised = JSON.stringify(res);
  expect(serialised).not.toContain("Ana Silva");
  expect(serialised).not.toContain("ana@example.com");
  expect(serialised).not.toContain("FILE-CONTENT");
  return JSON.parse(content[0]!.text) as unknown;
}

describe("API errors", () => {
  it("listTools returns an outputSchema for protect_text, detect_pii and protect_file", async () => {
    const { client } = await setup();
    const tools = (await client.listTools()).tools;
    for (const name of TOOLS) {
      expect(tools.find((t) => t.name === name)?.outputSchema, name).toBeDefined();
    }
  });

  describe.each(TOOLS)("%s", (tool) => {
    it.each(CODES)("%s (HTTP %i) becomes a typed tool error, then the next call works", async (code, status) => {
      const { client, store } = await setup();
      api = mockApi([
        { status, body: { error: { code, message: `msg-${code}` }, request_id: `req_${code}` } },
      ]);
      const res = await client.callTool({ name: tool, arguments: argsFor(tool) });
      const note = code === "model_unavailable" ? " The call may have run on the API; to retry it, use a new Idempotency-Key." : "";
      expect(parseError(res)).toEqual({ message: `msg-${code}${code === "model_unavailable" ? "." : ""}${note}`, code, request_id: `req_${code}` });
      if (tool === "protect_text") expect(store.size).toBe(0);

      api.restore();
      api = mockApi([{ body: successFor(tool) }]);
      const next = await client.callTool({ name: tool, arguments: argsFor(tool) });
      expect(next.isError).toBeFalsy();
      expect(next.structuredContent).toBeDefined();
    }, 30_000);
  });

  it("unknown code without body request_id takes request_id from x-request-id", async () => {
    const { client } = await setup();
    api = mockApi([
      {
        status: 400,
        headers: { "x-request-id": "req_hdr" },
        body: { error: { code: "brand_new_code", message: "new" } },
      },
    ]);
    const res = await client.callTool({ name: "protect_text", arguments: { text: TEXT } });
    expect(parseError(res)).toEqual({ message: "new", code: "brand_new_code", request_id: "req_hdr" });
  });

  it("body with no code gives code and request_id null", async () => {
    const { client } = await setup();
    api = mockApi([{ status: 400, body: { error: { message: "x" } } }]);
    const res = await client.callTool({ name: "protect_text", arguments: { text: TEXT } });
    expect(parseError(res)).toEqual({ message: "x", code: null, request_id: null });
  });

  it("non-object body gives the generic HTTP message", async () => {
    const { client } = await setup();
    api = mockApi([{ status: 500, body: "oops" }]);
    const res = await client.callTool({ name: "protect_text", arguments: { text: TEXT } });
    expect(parseError(res)).toEqual({ message: "The API returned HTTP 500.", code: null, request_id: null });
  }, 30_000);
});
