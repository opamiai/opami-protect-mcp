import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MapStore } from "../src/map-store.js";
import { retryAfterSentence, withRetryAfter } from "../src/tool-result.js";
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
const replaceBody = {
  request_id: "req_ok",
  model: "protect-v1",
  detections,
  usage,
  replaced_text: "Bea Souza wrote to bea@example.org",
  replacements: [{ start: 0, end: 9, type: "person.name.full", value: "Bea Souza" }],
};
const detectionsBody = { request_id: "req_ok", model: "protect-v1", detections, usage };

const TOOLS = ["protect_text", "detect_pii", "protect_file"] as const;
type Tool = (typeof TOOLS)[number];

let dir: string;
let api: ReturnType<typeof mockApi> | undefined;
let closers: (() => Promise<void>)[];

beforeEach(async () => {
  dir = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "retryafter-")));
  await fsp.writeFile(path.join(dir, "in.txt"), FILE_CONTENT);
  closers = [];
});
afterEach(async () => {
  for (const c of closers) await c();
  api?.restore();
  api = undefined;
  await fsp.rm(dir, { recursive: true, force: true });
});

function argsFor(tool: Tool, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return tool === "protect_file" ? { path: path.join(dir, "in.txt") } : { text: TEXT, ...extra };
}
function successFor(tool: Tool, extra: Record<string, unknown> = {}) {
  if (tool === "detect_pii") return detectionsBody;
  return extra.output === "replace" ? replaceBody : placeholdersBody;
}
async function setup(store = new MapStore()) {
  const c = await connect({ store }, { roots: [dir] });
  closers.push(c.close);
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

describe("retryAfterSentence / withRetryAfter", () => {
  it("gives the three forms", () => {
    expect(retryAfterSentence(0)).toBe("You can try again now.");
    expect(retryAfterSentence(1)).toBe("Wait 1 second before trying again.");
    expect(retryAfterSentence(2)).toBe("Wait 2 seconds before trying again.");
    expect(retryAfterSentence(3600)).toBe("Wait 3600 seconds before trying again.");
  });
  it("trims trailing space before the sentence", () => {
    expect(withRetryAfter("Too many requests.  ", 5)).toBe("Too many requests. Wait 5 seconds before trying again.");
  });
});

interface Row {
  name: string;
  status: number;
  code: string;
  retryAfter: string;
  noMessage?: boolean;
  expected: Record<string, unknown>;
  extra?: Record<string, unknown>;
}
const base = (message: string, code: string) => ({ message, code, request_id: "req_ra" });
const MSG = "Too many requests.";
const ROWS: Row[] = [
  { name: "429 retry-after 1", status: 429, code: "rate_limited", retryAfter: "1", expected: { ...base(`${MSG} Wait 1 second before trying again.`, "rate_limited"), retry_after: 1 } },
  { name: "503 model_busy retry-after 2", status: 503, code: "model_busy", retryAfter: "2", expected: { ...base(`${MSG} Wait 2 seconds before trying again.`, "model_busy"), retry_after: 2 } },
  { name: "429 retry-after 61", status: 429, code: "rate_limited", retryAfter: "61", expected: { ...base(`${MSG} Wait 61 seconds before trying again.`, "rate_limited"), retry_after: 61 } },
  { name: "503 model_busy retry-after 120", status: 503, code: "model_busy", retryAfter: "120", expected: { ...base(`${MSG} Wait 120 seconds before trying again.`, "model_busy"), retry_after: 120 } },
  { name: "503 service_unavailable retry-after 3600", status: 503, code: "service_unavailable", retryAfter: "3600", expected: { ...base(`${MSG} Wait 3600 seconds before trying again.`, "service_unavailable"), retry_after: 3600 } },
  { name: "429 retry-after 0", status: 429, code: "rate_limited", retryAfter: "0", expected: { ...base(`${MSG} You can try again now.`, "rate_limited"), retry_after: 0 } },
  { name: "429 no error.message, retry-after 90", status: 429, code: "rate_limited", retryAfter: "90", noMessage: true, expected: { ...base("The API returned HTTP 429 (rate_limited). Wait 90 seconds before trying again.", "rate_limited"), retry_after: 90 } },
  ...["Wed, 21 Oct 2026 07:28:00 GMT", "1.5", "-1", "abc"].map((v): Row => ({
    name: `429 unparseable retry-after "${v}"`, status: 429, code: "rate_limited", retryAfter: v, expected: base(MSG, "rate_limited"),
  })),
];

describe.each(TOOLS)("%s", (tool) => {
  it.each(ROWS)("$name", async (row) => {
    const { client, store } = await setup();
    const error = row.noMessage ? { code: row.code } : { code: row.code, message: MSG };
    api = mockApi([{ status: row.status, headers: { "retry-after": row.retryAfter }, body: { error, request_id: "req_ra" } }]);
    const res = await client.callTool({ name: tool, arguments: argsFor(tool) });
    expect(parseError(res)).toEqual(row.expected);
    if (tool === "protect_text") expect(store.size).toBe(0);

    api.restore();
    api = mockApi([{ body: successFor(tool) }]);
    const next = await client.callTool({ name: tool, arguments: argsFor(tool) });
    expect(next.isError).toBeFalsy();
  }, 30_000);
});

describe("protect_text output replace", () => {
  it("429 retry-after 61", async () => {
    const { client, store } = await setup();
    const extra = { output: "replace" };
    api = mockApi([
      { status: 429, headers: { "retry-after": "61" }, body: { error: { code: "rate_limited", message: MSG }, request_id: "req_ra" } },
    ]);
    const res = await client.callTool({ name: "protect_text", arguments: argsFor("protect_text", extra) });
    expect(parseError(res)).toEqual({ ...base(`${MSG} Wait 61 seconds before trying again.`, "rate_limited"), retry_after: 61 });
    expect(store.size).toBe(0);

    api.restore();
    api = mockApi([{ body: successFor("protect_text", extra) }]);
    const next = await client.callTool({ name: "protect_text", arguments: argsFor("protect_text", extra) });
    expect(next.isError).toBeFalsy();
  }, 30_000);
});
