import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connect } from "./helpers/connect.js";
import { mockApi } from "./helpers/mock-api.js";

const URL_DETECT = "https://api-protect.opami.ai/v1/detect";
const TEXT = "Ana Silva wrote to ana@example.com";
const usage = { characters: 34, cost_eur: "0.00003400" };
const detections = [
  { text: "Ana Silva", type: "person.name.full", start: 0, end: 9, entity_id: "e1" },
  { text: "ana@example.com", type: "contact.email", start: 19, end: 34, entity_id: "e2" },
];
const placeholdersBody = {
  request_id: "req_1",
  model: "protect-v1",
  detections,
  usage,
  placeholder_text: "[PERSON_1] wrote to [EMAIL_1]",
  placeholders: [
    { placeholder: "[PERSON_1]", entity_id: "e1", type: "person.name.full", text: "Ana Silva" },
    { placeholder: "[EMAIL_1]", entity_id: "e2", type: "contact.email", text: "ana@example.com" },
  ],
};
const replaceBody = {
  request_id: "req_2",
  model: "protect-v1",
  detections,
  usage,
  replaced_text: "Bea Souza wrote to bea@example.org",
  replacements: [
    { start: 0, end: 9, type: "person.name.full", value: "Bea Souza" },
    { start: 19, end: 34, type: "contact.email", value: "bea@example.org" },
  ],
};
const detectBody = { request_id: "req_3", model: "protect-v1", detections, usage };

const FORBIDDEN: RegExp[] = [
  /OPAMI_BASE_URL/,
  /\bbase[ _-]?url\b/i,
  /\bstaging\b/i,
  /OPAMI_MODEL/,
  /["']model["']\s*:/,
];
const FORBIDDEN_KEYS = ["model", "base_url", "baseurl", "url", "endpoint", "api_url"];

let tmpRoot: string;
let api: ReturnType<typeof mockApi> | undefined;
beforeEach(async () => {
  tmpRoot = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "mbu-")));
  await fsp.writeFile(path.join(tmpRoot, "a.txt"), TEXT);
  vi.stubEnv("OPAMI_API_KEY", "opk_test_ts11");
});
afterEach(async () => {
  api?.restore();
  api = undefined;
  await fsp.rm(tmpRoot, { recursive: true, force: true });
});

describe("model and base URL come from the SDK", () => {
  it("sends model protect-v1 to the default URL on all 4 API calls", async () => {
    api = mockApi([{ body: placeholdersBody }, { body: replaceBody }, { body: placeholdersBody }, { body: detectBody }]);
    const { client, close } = await connect({}, { client: "env", roots: [tmpRoot] });
    const calls: [string, Record<string, unknown>][] = [
      ["protect_text", { text: TEXT }],
      ["protect_text", { text: TEXT, output: "replace" }],
      ["protect_file", { path: path.join(tmpRoot, "a.txt") }],
      ["detect_pii", { text: TEXT }],
    ];
    for (const [name, args] of calls) {
      const res = await client.callTool({ name, arguments: args });
      expect(res.isError, name).toBeFalsy();
    }
    await close();
    expect(api.requests).toHaveLength(4);
    for (const r of api.requests) {
      expect(r.method).toBe("POST");
      expect(r.url).toBe(URL_DETECT);
      expect((r.body as { model?: unknown }).model).toBe("protect-v1");
    }
  });

  it("ignores OPAMI_MODEL", async () => {
    vi.stubEnv("OPAMI_MODEL", "other-model");
    api = mockApi([{ body: placeholdersBody }]);
    const { client, close } = await connect({}, { client: "env", roots: [tmpRoot] });
    const res = await client.callTool({ name: "protect_text", arguments: { text: TEXT } });
    expect(res.isError).toBeFalsy();
    await close();
    expect(api.requests).toHaveLength(1);
    expect((api.requests[0]!.body as { model?: unknown }).model).toBe("protect-v1");
    expect(api.requests[0]!.url).toBe(URL_DETECT);
  });

  it("offers no model or URL setting and mentions none in tool descriptions or schemas", async () => {
    const { client, close } = await connect({}, { client: "env", roots: [tmpRoot] });
    const { tools } = await client.listTools();
    await close();
    expect(tools).toHaveLength(4);
    for (const t of tools) {
      const keys = Object.keys((t.inputSchema.properties ?? {}) as Record<string, unknown>);
      for (const k of keys) expect(FORBIDDEN_KEYS, `${t.name}.${k}`).not.toContain(k.toLowerCase());
      const haystacks = [t.description ?? "", JSON.stringify(t.inputSchema)];
      for (const h of haystacks) for (const re of FORBIDDEN) expect(h, `${t.name} matches ${re}`).not.toMatch(re);
    }
  });
});

const SRC = path.resolve(import.meta.dirname, "../src");

async function listTs(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listTs(p)));
    else if (e.name.endsWith(".ts")) out.push(p);
  }
  return out.sort();
}

function matchesIn(file: string, text: string, re: RegExp) {
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  return [...text.matchAll(g)].map((m) => ({
    where: `${path.relative(path.resolve(SRC, ".."), file)}:${text.slice(0, m.index).split("\n").length}`,
    match: m[0],
    arg: m[1],
    file,
  }));
}

describe("static scan of src", () => {
  it("every new OpamiProtect() is in src/sdk-client.ts with no arguments", async () => {
    const found = [];
    for (const f of await listTs(SRC)) found.push(...matchesIn(f, await fsp.readFile(f, "utf8"), /\bnew\s+OpamiProtect\s*\(\s*([^)\s])?/g));
    expect(found.length).toBeGreaterThanOrEqual(1);
    for (const m of found) {
      // The labels shim passes `labels` through the SDK's fetch option; no base URL, model or key literal (checked below).
      if (path.basename(m.file) === "labels-transport.ts" && path.dirname(m.file) === SRC) continue;
      expect(path.basename(m.file) === "sdk-client.ts" && path.dirname(m.file) === SRC, `${m.where}: ${m.match}`).toBe(true);
      expect(m.arg, `${m.where}: ${m.match}`).toBeUndefined();
    }
  });

  it.each([
    ["model:", /\bmodel\s*:/],
    ["protect-vN", /["'`]protect-v\d/],
    ["base url", /\bbase[_-]?url\b/i],
    ["staging", /\bstaging\b/i],
    ["OPAMI_* other than OPAMI_API_KEY", /\bOPAMI_(?!API_KEY\b)[A-Z0-9_]+/],
  ])("src has no %s", async (_label, re) => {
    const found = [];
    for (const f of await listTs(SRC)) found.push(...matchesIn(f, await fsp.readFile(f, "utf8"), re));
    expect(found.map((m) => `${m.where}: ${m.match}`)).toEqual([]);
  });

  it("README.md matches no forbidden mention pattern", async () => {
    const readme = await fsp.readFile(path.resolve(SRC, "../README.md"), "utf8");
    for (const re of FORBIDDEN) {
      expect(matchesIn("README.md", readme, re).map((m) => `${m.where}: ${m.match}`), String(re)).toEqual([]);
    }
  });
});
