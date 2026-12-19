import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import * as sdk from "opami-protect";
import { OpamiProtect } from "opami-protect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withRetryAfter } from "../src/tool-result.js";
import { connect } from "./helpers/connect.js";

vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

// ---------- Part 1: static scan ----------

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

/** Same text with every comment character replaced by a space (\n and \r kept). */
function codeView(file: string, text: string): string {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const chars = text.split("");
  const blank = (ranges: ts.CommentRange[] | undefined) => {
    for (const r of ranges ?? []) {
      for (let i = r.pos; i < r.end; i++) if (chars[i] !== "\n" && chars[i] !== "\r") chars[i] = " ";
    }
  };
  const visit = (node: ts.Node) => {
    blank(ts.getLeadingCommentRanges(text, node.getFullStart()));
    blank(ts.getTrailingCommentRanges(text, node.getEnd()));
    for (const c of node.getChildren(sf)) visit(c);
  };
  visit(sf);
  return chars.join("");
}

interface View {
  file: string;
  rel: string;
  raw: string;
  code: string;
}
async function loadViews(): Promise<View[]> {
  const files = await listTs(SRC);
  return Promise.all(
    files.map(async (file) => {
      const raw = await fsp.readFile(file, "utf8");
      return { file, rel: path.relative(path.dirname(SRC), file).split(path.sep).join("/"), raw, code: codeView(file, raw) };
    }),
  );
}

function findAll(views: View[], re: RegExp): string[] {
  const hits: string[] = [];
  for (const v of views) {
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
    for (const m of v.code.matchAll(g)) {
      const line = v.code.slice(0, m.index).split("\n").length;
      hits.push(`${v.rel}:${line}: ${m[0]}`);
    }
  }
  return hits;
}

const FORBIDDEN: Record<string, RegExp> = {
  "fetch call": /\bfetch\s*\(/g,
  "fetch member": /\.\s*fetch\b/g,
  "fetch key": /\bfetch\s*:/g,
  "fetch as value": /[=,({[:]\s*fetch\b/g,
  "http client import": /(?:from|import\s*\(|require\s*\()\s*["'](?:node:)?(?:http|https|http2|net|tls|dgram|undici|axios|node-fetch|cross-fetch|isomorphic-fetch|got|ky|superagent|request|needle|ws)(?:\/[^"']*)?["']/g,
  "http object": /\bnew\s+(?:XMLHttpRequest|WebSocket|EventSource|Request|Response|Headers)\s*\(/g,
  "api host": /api-protect\.opami\.ai/g,
  "api path": /\/v1\/detect\b/g,
  idempotencyKey: /\bidempotencyKey\b/g,
  "Idempotency-Key header": /idempotency-key/gi,
  maxRetries: /\bmaxRetries\b/g,
  "response handling": /\.\s*(?:status|statusText|headers)\b/g,
};

/**
 * The one file that may touch the request: it passes `labels` through the SDK's own `fetch` option until the SDK
 * has a `labels` option. Rules it may break are listed here; every other rule, and every other file, stays strict.
 */
const LABELS_SHIM = "src/labels-transport.ts";
const SHIM_MAY_BREAK = new Set([
  "fetch member",
  "fetch key",
  "fetch as value",
  "http object",
  "Idempotency-Key header",
  "maxRetries",
  "response handling",
]);

describe("static scan of src", () => {
  let views: View[];
  beforeEach(async () => {
    views = await loadViews();
  });

  it("code view keeps length and line count", () => {
    expect(views.length).toBeGreaterThan(5);
    for (const v of views) {
      expect(v.code.length, v.rel).toBe(v.raw.length);
      expect(v.code.split("\n").length, v.rel).toBe(v.raw.split("\n").length);
    }
  });

  it("blanks comments but keeps string literals", () => {
    const text = 'const u = "https://x"; // fetch(\n/* fetch( */ const a = `//y`;\n';
    const c = codeView("x.ts", text);
    expect(c.length).toBe(text.length);
    expect(c).toContain('"https://x"');
    expect(c).toContain("`//y`");
    expect(c).not.toMatch(/fetch/);
  });

  for (const [name, re] of Object.entries(FORBIDDEN)) {
    it(`no ${name}`, () => {
      const rest = SHIM_MAY_BREAK.has(name) ? views.filter((v) => v.rel !== LABELS_SHIM) : views;
      expect(findAll(rest, re)).toEqual([]);
    });
  }

  it("never creates or extends SDK error classes", () => {
    const names = Object.entries(sdk)
      .filter(([, v]) => typeof v === "function" && (v === sdk.OpamiProtectError || v.prototype instanceof sdk.OpamiProtectError))
      .map(([k]) => k);
    expect(names.length).toBeGreaterThanOrEqual(22);
    const hits: string[] = [];
    for (const n of names) {
      hits.push(...findAll(views, new RegExp(`\\bnew\\s+${n}\\s*\\(`, "g")));
      hits.push(...findAll(views, new RegExp(`\\bextends\\s+${n}\\b`, "g")));
    }
    expect(hits).toEqual([]);
  });

  it("labels shim: no API host, path or network module, and nothing else may build a client", () => {
    const shim = views.find((v) => v.rel === LABELS_SHIM);
    expect(shim).toBeDefined();
    const others = views.filter((v) => v.rel !== LABELS_SHIM);
    for (const re of [/\bglobalThis\s*\.\s*fetch\b/g, /\bheaders\s*\.\s*delete\b/g]) expect(findAll(others, re)).toEqual([]);
    expect([...shim!.code.matchAll(/\bnew\s+OpamiProtect\s*\(/g)]).toHaveLength(1);
  });

  it("builds new OpamiProtect() exactly once, with no arguments, in src/sdk-client.ts", () => {
    const re = /\bnew\s+OpamiProtect\s*\(/g;
    const found: { rel: string; rest: string }[] = [];
    for (const v of views) {
      if (v.rel === LABELS_SHIM) continue;
      for (const m of v.code.matchAll(re)) found.push({ rel: v.rel, rest: v.code.slice(m.index + m[0].length) });
    }
    expect(found).toHaveLength(1);
    expect(found[0]!.rel).toBe("src/sdk-client.ts");
    expect(found[0]!.rest).toMatch(/^\s*\)/);
  });
});

// ---------- Part 2: MCP vs SDK parity ----------

const KEY = "opk_test_ts26";
const TEXT = "Ana Silva wrote to ana@example.com";
const EXCLUDE = ["contact.phone"];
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
const detectionsBody = { request_id: "req_3", model: "protect-v1", detections, usage };

type Step = { status: number; headers?: Record<string, string>; body: unknown } | { reject: Error };
interface Recorded {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function scriptedFetch(steps: Step[]): Recorded[] {
  const requests: Recorded[] = [];
  let i = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(input),
        method: init?.method ?? "GET",
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      const step = steps[Math.min(i++, steps.length - 1)]!;
      if ("reject" in step) throw step.reject;
      return new Response(JSON.stringify(step.body), {
        status: step.status,
        headers: { "content-type": "application/json", ...step.headers },
      });
    }),
  );
  return requests;
}

const apiErr = (code: string, message: string) => ({ error: { code, message }, request_id: "req_1" });
const refused = () =>
  new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) });

type PathName = "A" | "B" | "C" | "D";
const PATHS: { name: PathName; tool: string; valid: unknown }[] = [
  { name: "A", tool: "protect_text", valid: placeholdersBody },
  { name: "B", tool: "protect_text", valid: replaceBody },
  { name: "C", tool: "detect_pii", valid: detectionsBody },
  { name: "D", tool: "protect_file", valid: placeholdersBody },
];
const CASES: { name: string; steps: (valid: unknown) => Step[] }[] = [
  { name: "1. 200", steps: (v) => [{ status: 200, body: v }] },
  { name: "2. 400 invalid_request", steps: () => [{ status: 400, body: apiErr("invalid_request", "m") }] },
  {
    name: "3. 503 then 200",
    steps: (v) => [
      { status: 503, body: apiErr("service_unavailable", "m") },
      { status: 200, body: v },
    ],
  },
  {
    name: "4. 429 Retry-After 0 then 200",
    steps: (v) => [
      { status: 429, headers: { "retry-after": "0" }, body: apiErr("rate_limited", "m") },
      { status: 200, body: v },
    ],
  },
  { name: "5. ECONNREFUSED then 200", steps: (v) => [{ reject: refused() }, { status: 200, body: v }] },
  { name: "6. malformed {}", steps: () => [{ status: 200, body: {} }] },
];

let root: string;
let realRoot: string;
beforeEach(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), "sdk-only-"));
  realRoot = await fsp.realpath(root);
  await fsp.writeFile(path.join(root, "in.txt"), TEXT);
  vi.stubEnv("OPAMI_API_KEY", KEY);
});
afterEach(async () => {
  await fsp.rm(root, { recursive: true, force: true });
});

async function runTool(p: PathName, steps: Step[]) {
  const requests = scriptedFetch(steps);
  const { client, close } = await connect({}, { client: "env", roots: [realRoot] });
  try {
    const args: Record<string, unknown> =
      p === "D"
        ? { path: path.join(realRoot, "in.txt"), exclude: EXCLUDE }
        : { text: TEXT, exclude: EXCLUDE, ...(p === "B" ? { output: "replace" } : {}) };
    const name = p === "C" ? "detect_pii" : p === "D" ? "protect_file" : "protect_text";
    const res = await client.callTool({ name, arguments: args });
    return { res, requests };
  } finally {
    await close();
  }
}

async function runSdk(p: PathName, steps: Step[]) {
  const requests = scriptedFetch(steps);
  const c = new OpamiProtect();
  try {
    const r =
      p === "A" || p === "D"
        ? await c.protect(TEXT, { exclude: EXCLUDE })
        : p === "B"
          ? await c.detect({ text: TEXT, exclude: EXCLUDE, output: "replace" })
          : await c.detect({ text: TEXT, exclude: EXCLUDE, output: "detections" });
    return { result: r as { requestId: string }, error: undefined as unknown, requests };
  } catch (error) {
    return { result: undefined, error, requests };
  }
}

const withoutKey = (h: Record<string, string>) => {
  const rest = { ...h };
  delete rest["idempotency-key"];
  return rest;
};
const distinctKeys = (r: Recorded[]) => new Set(r.map((x) => x.headers["idempotency-key"])).size;

describe("MCP vs SDK request parity", () => {
  for (const p of PATHS) {
    for (const c of CASES) {
      it(`path ${p.name} × case ${c.name}`, async () => {
        const steps = c.steps(p.valid);
        const mcp = await runTool(p.name, steps);
        const direct = await runSdk(p.name, steps);

        // Same requests.
        expect(mcp.requests.length).toBe(direct.requests.length);
        expect(mcp.requests.length).toBeGreaterThan(0);
        mcp.requests.forEach((m, i) => {
          const d = direct.requests[i]!;
          expect(m.url).toBe(d.url);
          expect(m.method).toBe(d.method);
          expect(m.body).toEqual(d.body);
          expect(withoutKey(m.headers)).toEqual(withoutKey(d.headers));
        });
        // The SDK's idempotency keys.
        for (const r of [...mcp.requests, ...direct.requests]) {
          expect(r.headers["idempotency-key"]).toBeTruthy();
        }
        expect(distinctKeys(mcp.requests)).toBe(distinctKeys(direct.requests));

        // Same outcome, following what the SDK did.
        const text = (mcp.res.content as { text: string }[])[0]!.text;
        if (direct.result) {
          expect(mcp.res.isError).toBeFalsy();
          expect((mcp.res.structuredContent as { request_id: string }).request_id).toBe(direct.result.requestId);
        } else if (direct.error instanceof sdk.APIError) {
          const e = direct.error;
          expect(mcp.res.isError).toBe(true);
          const json = JSON.parse(text) as Record<string, unknown>;
          expect(json.code).toBe(e.code);
          expect(json.request_id).toBe(e.requestId);
          if (e.retryAfter !== null) {
            expect(json.message).toBe(withRetryAfter(e.message, e.retryAfter));
            expect(json.retry_after).toBe(e.retryAfter);
          } else {
            expect(json.message).toBe(e.message);
            expect("retry_after" in json).toBe(false);
          }
        } else {
          expect(direct.error).toBeInstanceOf(sdk.OpamiProtectError);
          expect(mcp.res.isError).toBe(true);
          if (c.name.startsWith("6.")) {
            expect((JSON.parse(text) as { message: string }).message).toBe((direct.error as Error).message);
          }
        }
      });
    }
  }

  it("two identical protect_text calls send different idempotency keys", async () => {
    const requests = scriptedFetch([{ status: 200, body: placeholdersBody }]);
    const { client, close } = await connect({}, { client: "env" });
    try {
      for (let i = 0; i < 2; i++) {
        const res = await client.callTool({ name: "protect_text", arguments: { text: TEXT } });
        expect(res.isError).toBeFalsy();
      }
    } finally {
      await close();
    }
    expect(requests).toHaveLength(2);
    const [a, b] = requests.map((r) => r.headers["idempotency-key"]);
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    expect(a).not.toBe(b);
  });
});
