import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { OpamiProtectError } from "opami-protect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MapStore } from "../src/map-store.js";
import { MAX_CHARS_PER_REQUEST, longerThan } from "../src/protect-placeholders.js";
import { protectFileOutput } from "../src/tools/protect-file.js";
import { protectTextOutput } from "../src/tools/protect-text.js";
import {
  CONNECTION_FAILED_TOOL_MESSAGE,
  CONNECTION_NOT_OPENED_TOOL_MESSAGE,
  runTool,
  SESSION_ERROR_MESSAGES,
  SPLIT_BILLING_SENTENCE,
  SPLIT_CONNECTION_NOT_OPENED_TOOL_MESSAGE,
  TIMEOUT_TOOL_MESSAGE,
} from "../src/tool-result.js";
import { connect } from "./helpers/connect.js";

// Long texts and files (T-48): over MAX_CHARS_PER_REQUEST code points, protect goes through an SDK Session.

const VALUES = [
  { text: "Ana Silva", type: "person.name.full", prefix: "PERSON" },
  { text: "Bruno Costa", type: "person.name.full", prefix: "PERSON" },
  { text: "ana@example.com", type: "contact.email", prefix: "EMAIL" },
] as const;

/** About 60,000 ASCII characters in paragraphs, the values spread through it. */
function longText(chars = 60_000): string {
  const paras: string[] = [];
  let n = 0;
  let i = 0;
  while (n < chars) {
    const v = VALUES[i % VALUES.length]!.text;
    const p = `Paragraph ${i}: ${v} met the team about item ${i} and wrote a short report on the plan for next week.`;
    paras.push(p);
    n += p.length + 2;
    i++;
  }
  return paras.join("\n\n");
}

interface Recorded {
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

/** An API stand-in that answers each part with placeholders consistent with that part's own text. */
type FailKind = "api" | "dropped" | "refused" | "hang";

/** The installed SDK's default per-attempt timeout, read from its build. */
function sdkTimeoutMs(): number {
  const dist = readFileSync(createRequire(import.meta.url).resolve("opami-protect"), "utf8");
  const m = /DEFAULT_TIMEOUT_MS\s*=\s*([0-9.e]+)/.exec(dist);
  if (!m) throw new Error("DEFAULT_TIMEOUT_MS not found in the opami-protect build");
  return Number(m[1]);
}

const BILLING = "This input was split into several API requests. Parts sent before this failure have already run and may have been billed; calling the tool again sends every part again.";

function partAwareApi(opts: { failAt?: number; failKind?: FailKind; coverAll?: boolean } = {}) {
  const requests: Recorded[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: unknown, init?: RequestInit) => {
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push({ headers, body });
      const n = requests.length;
      const json = (b: unknown, status = 200) =>
        new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
      const kind = opts.failKind ?? "api";
      // Network failures apply from failAt on, so an SDK retry of a refused connection fails too.
      if (opts.failAt !== undefined && kind !== "api" && n >= opts.failAt) {
        if (kind === "dropped") throw new TypeError("fetch failed");
        if (kind === "refused") {
          throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) });
        }
        const signal = init?.signal;
        return new Promise<Response>((_resolve, reject) => {
          if (!signal) return;
          if (signal.aborted) reject(signal.reason);
          else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      }
      if (opts.failAt === n) {
        return json({ error: { code: "insufficient_credit", message: "Not enough credit." }, request_id: `req_err_${n}` }, 402);
      }
      const text = body["text"] as string;
      const usage = { characters: text.length, cost_eur: "0.00001000" };
      if (opts.coverAll) {
        return json({
          request_id: `req_${n}`,
          model: "protect-v1",
          detections: [{ text, type: "person.name.full", start: 0, end: text.length, entity_id: "e1" }],
          usage,
          placeholder_text: "[PERSON_1]",
          placeholders: [{ placeholder: "[PERSON_1]", entity_id: "e1", type: "person.name.full", text }],
        });
      }
      const found: { start: number; end: number; v: (typeof VALUES)[number] }[] = [];
      for (const v of VALUES) {
        for (let at = text.indexOf(v.text); at >= 0; at = text.indexOf(v.text, at + 1)) {
          found.push({ start: at, end: at + v.text.length, v });
        }
      }
      found.sort((a, b) => a.start - b.start);
      // Part-local labels in order of appearance, so the session has to relabel them.
      const labels = new Map<string, { placeholder: string; entity_id: string; type: string; text: string }>();
      const counts = new Map<string, number>();
      for (const f of found) {
        if (labels.has(f.v.text)) continue;
        const c = (counts.get(f.v.prefix) ?? 0) + 1;
        counts.set(f.v.prefix, c);
        labels.set(f.v.text, { placeholder: `[${f.v.prefix}_${c}]`, entity_id: `e${labels.size + 1}`, type: f.v.type, text: f.v.text });
      }
      let out = "";
      let pos = 0;
      for (const f of found) {
        out += text.slice(pos, f.start) + labels.get(f.v.text)!.placeholder;
        pos = f.end;
      }
      out += text.slice(pos);
      return json({
        request_id: `req_${n}`,
        model: "protect-v1",
        detections: found.map((f) => ({
          text: f.v.text,
          type: f.v.type,
          start: f.start,
          end: f.end,
          entity_id: labels.get(f.v.text)!.entity_id,
        })),
        usage,
        placeholder_text: out,
        placeholders: [...labels.values()],
      });
    }),
  );
  return requests;
}

/** No request may carry the map, a session label or any field beyond a plain detect request. */
function expectNoMapSent(requests: Recorded[], original: string) {
  for (const r of requests) {
    expect(Object.keys(r.body).sort()).toEqual(expect.arrayContaining(["model", "output", "text"]));
    for (const k of Object.keys(r.body)) expect(["model", "output", "text", "exclude"]).toContain(k);
    expect(r.body["output"]).toBe("placeholders");
    const text = r.body["text"] as string;
    expect(original).toContain(text);
    expect(text).not.toMatch(/\[[A-Z]+_\d+\]/);
  }
}

let dir: string;
beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "plong-"));
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await fsp.rm(dir, { recursive: true, force: true });
});

describe("longerThan", () => {
  it("counts code points, not UTF-16 units", () => {
    expect(longerThan("a".repeat(5), 5)).toBe(false);
    expect(longerThan("a".repeat(6), 5)).toBe(true);
    expect(longerThan("🚀".repeat(5), 5)).toBe(false); // 10 UTF-16 units, 5 code points
    expect(longerThan("🚀".repeat(6), 5)).toBe(true);
  });
});

describe("protect_file with a 60,000-character file", () => {
  it("splits it: one map_id, N requests, restore equals the original, no map sent", async () => {
    const TEXT = longText();
    expect(TEXT.length).toBeGreaterThanOrEqual(60_000);
    await fsp.writeFile(path.join(dir, "long.txt"), TEXT);
    const requests = partAwareApi();
    const store = new MapStore();
    const { client } = await connect({ store }, { roots: [dir] });
    const res = await client.callTool({ name: "protect_file", arguments: { path: path.join(dir, "long.txt") } });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent as Record<string, any>;
    expect(protectFileOutput.safeParse(sc).success).toBe(true);

    expect(requests.length).toBeGreaterThanOrEqual(3);
    for (const r of requests) expect([...(r.body["text"] as string)].length).toBeLessThanOrEqual(MAX_CHARS_PER_REQUEST);
    expect(sc.request_ids).toEqual(requests.map((_, i) => `req_${i + 1}`));
    expect(sc.request_id).toBe("req_1");
    expect(new Set(requests.map((r) => r.headers["idempotency-key"])).size).toBe(requests.length);
    expectNoMapSent(requests, TEXT);

    // One map, one label per distinct value across every part.
    expect(store.size).toBe(1);
    const map = store.get(sc.map_id)!;
    expect(map.map((e) => e.text).sort()).toEqual(VALUES.map((v) => v.text).sort());
    expect(new Set(map.map((e) => e.placeholder)).size).toBe(3);
    expect(sc.placeholder_count).toBe(3);
    expect(sc.usage.characters).toBe(requests.reduce((s, r) => s + (r.body["text"] as string).length, 0));
    expect(sc.usage.characters).toBeGreaterThan(TEXT.length); // the overlap is billed

    const all = JSON.stringify(res);
    for (const v of VALUES) expect(all).not.toContain(v.text);

    const r = await client.callTool({ name: "restore_text", arguments: { text: sc.placeholder_text, map_id: sc.map_id } });
    expect((r.structuredContent as any).restored_text).toBe(TEXT);
    expect((r.structuredContent as any).not_found_count).toBe(0);
  });

  it("an API error in a later part is a tool error with its code and request id, and stores nothing", async () => {
    await fsp.writeFile(path.join(dir, "long.txt"), longText());
    const requests = partAwareApi({ failAt: 2 });
    const store = new MapStore();
    const { client } = await connect({ store }, { roots: [dir] });
    const res = await client.callTool({ name: "protect_file", arguments: { path: path.join(dir, "long.txt") } });
    expect(res.isError).toBe(true);
    expect(res.structuredContent).toBeUndefined();
    const out = JSON.parse((res.content as { text: string }[])[0]!.text) as Record<string, unknown>;
    expect(out["code"]).toBe("insufficient_credit");
    expect(out["request_id"]).toBe("req_err_2");
    expect(out["message"]).toBe("Not enough credit. " + BILLING);
    expect(Object.keys(out).sort()).toEqual(["code", "message", "request_id"]); // no may_have_run
    expect(requests).toHaveLength(2); // stops at the failing part
    expect(store.size).toBe(0);
    for (const v of VALUES) expect(JSON.stringify(res)).not.toContain(v.text);
  });

  it("the same API error on a short single-call text has no billing sentence", async () => {
    const requests = partAwareApi({ failAt: 1 });
    const store = new MapStore();
    const { client } = await connect({ store });
    const res = await client.callTool({ name: "protect_text", arguments: { text: "Ana Silva wrote." } });
    expect(res.isError).toBe(true);
    const out = JSON.parse((res.content as { text: string }[])[0]!.text) as Record<string, unknown>;
    expect(out).toEqual({ message: "Not enough credit.", code: "insufficient_credit", request_id: "req_err_1" });
    expect(requests).toHaveLength(1);
    expect(store.size).toBe(0);
  });

  it("a dropped connection on part 2 may have run, with the billed-parts sentence, and stores nothing", async () => {
    await fsp.writeFile(path.join(dir, "long.txt"), longText());
    const requests = partAwareApi({ failAt: 2, failKind: "dropped" });
    const store = new MapStore();
    const { client } = await connect({ store }, { roots: [dir] });
    const res = await client.callTool({ name: "protect_file", arguments: { path: path.join(dir, "long.txt") } });
    expect(res.isError).toBe(true);
    expect(JSON.parse((res.content as { text: string }[])[0]!.text)).toEqual({
      message: CONNECTION_FAILED_TOOL_MESSAGE + " " + BILLING,
      code: "api_connection_failed",
      may_have_run: true,
    });
    expect(requests).toHaveLength(2);
    expect(store.size).toBe(0);
    for (const v of VALUES) expect(JSON.stringify(res)).not.toContain(v.text);
  });

  it("a timeout on part 2 may have run, with the billed-parts sentence, and stores nothing", async () => {
    await fsp.writeFile(path.join(dir, "long.txt"), longText());
    const requests = partAwareApi({ failAt: 2, failKind: "hang" });
    const store = new MapStore();
    const { client } = await connect({ store }, { roots: [dir] });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const pending = client.callTool({ name: "protect_file", arguments: { path: path.join(dir, "long.txt") } }, undefined, {
      timeout: 100 * sdkTimeoutMs(),
    });
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    await vi.advanceTimersByTimeAsync(sdkTimeoutMs() + 1);
    const res = await pending;
    expect(res.isError).toBe(true);
    expect(JSON.parse((res.content as { text: string }[])[0]!.text)).toEqual({
      message: TIMEOUT_TOOL_MESSAGE + " " + BILLING,
      code: "api_timeout",
      may_have_run: true,
    });
    expect(requests).toHaveLength(2);
    expect(store.size).toBe(0);
  });

  it("a refused connection on part 2 gives the split not-opened message with may_have_run true", async () => {
    await fsp.writeFile(path.join(dir, "long.txt"), longText());
    const requests = partAwareApi({ failAt: 2, failKind: "refused" });
    const store = new MapStore();
    const { client } = await connect({ store }, { roots: [dir] });
    const res = await client.callTool({ name: "protect_file", arguments: { path: path.join(dir, "long.txt") } });
    expect(res.isError).toBe(true);
    const out = JSON.parse((res.content as { text: string }[])[0]!.text) as Record<string, unknown>;
    expect(out).toEqual({
      message: SPLIT_CONNECTION_NOT_OPENED_TOOL_MESSAGE,
      code: "api_connection_failed",
      may_have_run: true,
    });
    expect(out["message"]).not.toContain(BILLING);
    expect(requests.length).toBeGreaterThanOrEqual(2);
    expect(store.size).toBe(0);
  });

  it("no safe border between parts is a session_error tool error with no text", async () => {
    const TEXT = longText(45_000);
    await fsp.writeFile(path.join(dir, "long.txt"), TEXT);
    partAwareApi({ coverAll: true });
    const store = new MapStore();
    const { client } = await connect({ store }, { roots: [dir] });
    const res = await client.callTool({ name: "protect_file", arguments: { path: path.join(dir, "long.txt") } });
    expect(res.isError).toBe(true);
    const out = JSON.parse((res.content as { text: string }[])[0]!.text) as Record<string, unknown>;
    expect(out).toEqual({ message: "session: no safe border between parts", code: "session_error" });
    expect(store.size).toBe(0);
  });
});

describe("protect_text with a long text", () => {
  it("splits it; return_map gives the merged map and restore works", async () => {
    const TEXT = longText();
    const requests = partAwareApi();
    const store = new MapStore();
    const { client } = await connect({ store });
    const res = await client.callTool({ name: "protect_text", arguments: { text: TEXT, return_map: true, exclude: ["contact.phone"] } });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent as Record<string, any>;
    expect(protectTextOutput.safeParse(sc).success).toBe(true);
    expect(requests.length).toBeGreaterThanOrEqual(3);
    for (const r of requests) expect(r.body["exclude"]).toEqual(["contact.phone"]);
    expectNoMapSent(requests, TEXT);
    expect(sc.placeholders).toEqual(store.get(sc.map_id));
    for (const p of sc.placeholders) {
      expect(Object.keys(p).sort()).toEqual(["entity_id", "placeholder", "text", "type"]);
      expect(p.entity_id).toBe(p.placeholder); // split input: entity_id is the entry's own placeholder
    }
    const r = await client.callTool({ name: "restore_text", arguments: { text: sc.placeholder_text, map_id: sc.map_id } });
    expect((r.structuredContent as any).restored_text).toBe(TEXT);
  });

  it("exactly MAX_CHARS_PER_REQUEST code points is one request with the whole text, no request_ids", async () => {
    const TEXT = longText().slice(0, MAX_CHARS_PER_REQUEST);
    const requests = partAwareApi();
    const { client } = await connect({ store: new MapStore() });
    const res = await client.callTool({ name: "protect_text", arguments: { text: TEXT } });
    expect(res.isError).toBeFalsy();
    expect(requests).toHaveLength(1);
    expect(requests[0]!.body["text"]).toBe(TEXT);
    const sc = res.structuredContent as Record<string, any>;
    expect(sc.request_id).toBe("req_1");
    expect(sc.request_ids).toBeUndefined();
  });

  it("two long calls never share a session: each gets its own map_id and map", async () => {
    const TEXT = longText();
    partAwareApi();
    const store = new MapStore();
    const { client } = await connect({ store });
    const a = (await client.callTool({ name: "protect_text", arguments: { text: TEXT } })).structuredContent as any;
    const b = (await client.callTool({ name: "protect_text", arguments: { text: TEXT } })).structuredContent as any;
    expect(a.map_id).not.toBe(b.map_id);
    expect(store.get(a.map_id)).toEqual(store.get(b.map_id));
    expect(store.get(b.map_id)).toHaveLength(3);
  });
});

describe("runTool and the session's fixed errors", () => {
  it.each([...SESSION_ERROR_MESSAGES])("RangeError %s is a session_error tool error", async (message) => {
    const res = await runTool(() => {
      throw new RangeError(message);
    });
    expect(res.isError).toBe(true);
    expect(JSON.parse((res.content as { text: string }[])[0]!.text)).toEqual({ message, code: "session_error" });
  });

  it("OpamiProtectError with a session message is a session_error tool error", async () => {
    const res = await runTool(() => {
      throw new OpamiProtectError("session: no safe border between parts", { mayHaveRun: true });
    });
    expect(JSON.parse((res.content as { text: string }[])[0]!.text)).toEqual({
      message: "session: no safe border between parts",
      code: "session_error",
    });
  });

  it("any other RangeError stays an internal error and echoes nothing", async () => {
    const res = await runTool(() => {
      throw new RangeError("session: Ana Silva");
    });
    const s = JSON.stringify(res);
    expect(s).toContain("Internal error in opami-protect-mcp");
    expect(s).not.toContain("Ana Silva");
  });
});

describe("the split-path messages", () => {
  it("are fixed and leave the single-call constants alone", () => {
    expect(SPLIT_BILLING_SENTENCE).toBe(BILLING);
    expect(SPLIT_CONNECTION_NOT_OPENED_TOOL_MESSAGE).toBe(
      "Could not connect to the Opami Protect API. This input was split into several API requests: the one that failed never reached the API, but parts sent before it have already run and may have been billed. Calling this tool again sends every part again.",
    );
    for (const m of [TIMEOUT_TOOL_MESSAGE, CONNECTION_FAILED_TOOL_MESSAGE, CONNECTION_NOT_OPENED_TOOL_MESSAGE]) {
      expect(m).not.toContain("split");
    }
  });
});
