import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { APITimeoutError, type OpamiProtect } from "opami-protect";
import { MapStore } from "../src/map-store.js";
import {
  CONNECTION_FAILED_TOOL_MESSAGE,
  CONNECTION_NOT_OPENED_TOOL_MESSAGE,
  TIMEOUT_TOOL_MESSAGE,
} from "../src/tool-result.js";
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

const TOOLS = ["protect_text", "detect_pii", "protect_file"] as const;
type Tool = (typeof TOOLS)[number];

const LEAKS = [
  "Ana Silva",
  "ana@example.com",
  "FILE-CONTENT",
  "fetch failed",
  "terminated",
  "ECONNREFUSED",
  "sdk-timeout-msg",
  "cause-sentinel",
  "api-protect.opami.ai",
];

let dir: string;
let api: ReturnType<typeof mockApi> | undefined;
let closers: (() => Promise<void>)[];

beforeEach(async () => {
  dir = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "connerr-")));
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
async function setup(deps: Parameters<typeof connect>[0] = {}) {
  const c = await connect(deps, { roots: [dir] });
  closers.push(c.close);
  return c.client;
}
function parseError(res: Record<string, unknown>) {
  expect(res["isError"]).toBe(true);
  expect(res["structuredContent"]).toBeUndefined();
  const content = res["content"] as { type: string; text: string }[];
  expect(content).toHaveLength(1);
  expect(content[0]!.type).toBe("text");
  for (const leak of LEAKS) expect(JSON.stringify(res), leak).not.toContain(leak);
  return JSON.parse(content[0]!.text) as unknown;
}

const MAY_RUN = { message: CONNECTION_FAILED_TOOL_MESSAGE, code: "api_connection_failed", may_have_run: true };

describe("connection errors", () => {
  describe.each(TOOLS)("dropped connection: %s", (tool) => {
    it("gives a may-have-run error without retry, then the next call works with a new key", async () => {
      const client = await setup();
      api = mockApi([{ network: "dropped" }, { body: successFor(tool) }]);
      const res = await client.callTool({ name: tool, arguments: argsFor(tool) });
      expect(parseError(res)).toEqual(MAY_RUN);
      expect(api.requests).toHaveLength(1);

      const next = await client.callTool({ name: tool, arguments: argsFor(tool) });
      expect(next.isError).toBeFalsy();
      expect(next.structuredContent).toBeDefined();
      expect(api.requests).toHaveLength(2);
      expect(api.requests[1]!.headers["idempotency-key"]).toBeTruthy();
      expect(api.requests[1]!.headers["idempotency-key"]).not.toBe(api.requests[0]!.headers["idempotency-key"]);
    });
  });

  it("body read failure gives the same result as a dropped connection", async () => {
    const client = await setup();
    api = mockApi([{ network: "body_read" }]);
    const res = await client.callTool({ name: "detect_pii", arguments: { text: TEXT } });
    expect(parseError(res)).toEqual(MAY_RUN);
    expect(api.requests).toHaveLength(1);
  });

  describe.each(["detect_pii", "protect_text"] as const)("connection never opened: %s", (tool) => {
    it("says the request never reached the API, then the next call works", async () => {
      const client = await setup();
      api = mockApi([{ network: "refused" }]);
      const res = await client.callTool({ name: tool, arguments: argsFor(tool) });
      expect(parseError(res)).toEqual({
        message: CONNECTION_NOT_OPENED_TOOL_MESSAGE,
        code: "api_connection_failed",
        may_have_run: false,
      });
      api.restore();
      api = mockApi([{ body: successFor(tool) }]);
      const next = await client.callTool({ name: tool, arguments: argsFor(tool) });
      expect(next.isError).toBeFalsy();
    });
  });

  describe.each(TOOLS)("timeout: %s", (tool) => {
    it("maps APITimeoutError to api_timeout", async () => {
      // Vendored SDK 0.1.0 cannot raise a timeout from HTTP (its timeout signal is a placeholder), so
      // this case injects a stub client. A follow-up moves it to an HTTP test once the SDK has the timeout.
      const reject = async () => {
        throw new APITimeoutError("sdk-timeout-msg", { cause: new Error("cause-sentinel") });
      };
      const stub = { detect: reject, protect: reject } as unknown as OpamiProtect;
      const client = await setup({ getClient: () => stub });
      const res = await client.callTool({ name: tool, arguments: argsFor(tool) });
      expect(parseError(res)).toEqual({ message: TIMEOUT_TOOL_MESSAGE, code: "api_timeout", may_have_run: true });
    });
  });

  it("message wording follows the connection error rules", () => {
    for (const m of [TIMEOUT_TOOL_MESSAGE, CONNECTION_FAILED_TOOL_MESSAGE]) {
      expect(m).toContain("may have reached the API");
      expect(m).toContain("may have been billed");
      expect(m).toContain("sends a new request");
    }
    expect(CONNECTION_NOT_OPENED_TOOL_MESSAGE).toContain("sends a new request");
    for (const m of [TIMEOUT_TOOL_MESSAGE, CONNECTION_FAILED_TOOL_MESSAGE, CONNECTION_NOT_OPENED_TOOL_MESSAGE]) {
      expect(m).not.toContain("Idempotency");
    }
  });

  it.each(["protect_text", "protect_file"] as const)("%s stores no map when the call fails", async (tool) => {
    const store = new MapStore();
    const client = await setup({ store });
    api = mockApi([{ network: "dropped" }]);
    const res = await client.callTool({ name: tool, arguments: argsFor(tool) });
    parseError(res);
    expect(store.size).toBe(0);
  });
});
