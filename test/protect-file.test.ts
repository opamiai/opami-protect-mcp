import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MapStore } from "../src/map-store.js";
import { protectFileOutput } from "../src/tools/protect-file.js";
import { connect } from "./helpers/connect.js";
import { mockApi } from "./helpers/mock-api.js";

const NAME = "Ana Silva";
const EMAIL = "ana@example.com";
const TEXT = `Olá, ${NAME}\r\nEscreveu para ${EMAIL} — ação ✓\r\n`;
const entries = [
  { placeholder: "[PERSON_1]", entity_id: "e1", type: "person.name.full", text: NAME },
  { placeholder: "[EMAIL_1]", entity_id: "e2", type: "contact.email", text: EMAIL },
];
const PH_TEXT = "Olá, [PERSON_1]\r\nEscreveu para [EMAIL_1] — ação ✓\r\n";
const body = {
  request_id: "req_f1",
  model: "protect-v1",
  detections: [],
  usage: { characters: 40, cost_eur: "0.00004000" },
  placeholder_text: PH_TEXT,
  placeholders: entries,
};

let api: ReturnType<typeof mockApi> | undefined;
let dir: string;
let real: string;
beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "pf-"));
  real = await fsp.realpath(dir);
  await fsp.writeFile(path.join(dir, "a.txt"), TEXT);
});
afterEach(async () => {
  api?.restore();
  api = undefined;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await fsp.rm(dir, { recursive: true, force: true });
});

async function setup(store = new MapStore()) {
  const c = await connect({ store }, { roots: [dir] });
  return { ...c, store };
}
const callFile = (c: Awaited<ReturnType<typeof setup>>, args: Record<string, unknown>) =>
  c.client.callTool({ name: "protect_file", arguments: args });
const snapshot = async () => {
  const names = (await fsp.readdir(dir)).sort();
  return Promise.all(
    names.map(async (n) => ({ n, b: await fsp.readFile(path.join(dir, n)), m: (await fsp.stat(path.join(dir, n))).mtimeMs })),
  );
};

describe("protect_file", () => {
  it("1. one fetch, request body, structured result", async () => {
    api = mockApi([{ body }]);
    const c = await setup();
    const res = await callFile(c, { path: path.join(dir, "a.txt") });
    expect(res.isError).toBeFalsy();
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]!.url).toMatch(/\/v1\/detect$/);
    const b = api.requests[0]!.body as Record<string, unknown>;
    expect(b).toMatchObject({ model: "protect-v1", output: "placeholders", text: TEXT });
    expect("exclude" in b).toBe(false);
    const sc = res.structuredContent as Record<string, any>;
    expect(Object.keys(sc).sort()).toEqual(["map_id", "placeholder_count", "placeholder_text", "request_id", "usage"]);
    expect(sc.map_id).toMatch(/^map_[A-Za-z0-9_-]{12}$/);
    expect(sc.placeholder_count).toBe(2);
    expect(sc.placeholder_text).toBe(PH_TEXT);
    expect(sc.request_id).toBe("req_f1");
    expect(typeof sc.usage.cost_eur).toBe("string");
    expect(protectFileOutput.safeParse(sc).success).toBe(true);
    expect(JSON.parse((res.content as { text: string }[])[0]!.text)).toEqual(sc);
  });

  it("2. no real value or path in the result; store holds the entries", async () => {
    api = mockApi([{ body }]);
    const c = await setup();
    const res = await callFile(c, { path: path.join(dir, "a.txt") });
    const s = JSON.stringify(res);
    for (const v of [NAME, EMAIL, dir, real]) expect(s).not.toContain(v);
    expect(c.store.get((res.structuredContent as any).map_id)).toEqual(entries);
  });

  it("3. restore_text returns the file text exactly", async () => {
    api = mockApi([{ body }]);
    const c = await setup();
    const res = await callFile(c, { path: path.join(dir, "a.txt") });
    const sc = res.structuredContent as any;
    const r = await c.client.callTool({
      name: "restore_text",
      arguments: { text: sc.placeholder_text, map_id: sc.map_id },
    });
    expect((r.structuredContent as any).restored_text).toBe(TEXT);
  });

  it("4. a leading BOM is dropped from request and restored text", async () => {
    await fsp.writeFile(path.join(dir, "bom.txt"), "﻿" + TEXT);
    api = mockApi([{ body }]);
    const c = await setup();
    const res = await callFile(c, { path: path.join(dir, "bom.txt") });
    expect((api.requests[0]!.body as any).text).toBe(TEXT);
    const sc = res.structuredContent as any;
    const r = await c.client.callTool({
      name: "restore_text",
      arguments: { text: sc.placeholder_text, map_id: sc.map_id },
    });
    expect((r.structuredContent as any).restored_text).toBe(TEXT);
  });

  it("5. relative path with one root; exclude passes through", async () => {
    api = mockApi([{ body }]);
    const c = await setup();
    const res = await callFile(c, { path: "a.txt", exclude: ["contact"] });
    expect(res.isError).toBeFalsy();
    expect((api.requests[0]!.body as any).exclude).toEqual(["contact"]);
    expect((api.requests[0]!.body as any).text).toBe(TEXT);
  });

  it("6. 51 exclude items: error and no fetch", async () => {
    api = mockApi([{ body }]);
    const c = await setup();
    const res = await callFile(c, { path: "a.txt", exclude: Array.from({ length: 51 }, (_, i) => `t${i}`) });
    expect(res.isError).toBe(true);
    expect(api.requests).toHaveLength(0);
  });

  it("7. extra return_map / output never give a map or a replace call", async () => {
    api = mockApi([{ body }]);
    const c = await setup();
    const res = await callFile(c, { path: "a.txt", return_map: true, output: "replace" });
    expect(api.requests).toHaveLength(1);
    expect((api.requests[0]!.body as any).output).toBe("placeholders");
    const s = JSON.stringify(res);
    expect(s).not.toContain(NAME);
    expect((res.structuredContent as any)?.placeholders).toBeUndefined();
  });

  it("8. tools/list entry", async () => {
    const c = await setup();
    const t = (await c.client.listTools()).tools.find((x) => x.name === "protect_file")!;
    expect(Object.keys(t.inputSchema.properties ?? {}).sort()).toEqual(["conversation", "exclude", "path"]);
    expect(t.inputSchema.required).toEqual(["path"]);
    expect(Object.keys((t.outputSchema?.properties ?? {}) as object).sort()).toEqual([
      "map_id",
      "placeholder_count",
      "placeholder_text",
      "request_id",
      "request_ids",
      "usage",
    ]);
    expect(t.outputSchema?.required ?? []).not.toContain("request_ids");
    for (const w of ["map_id", "restore_text", "1 MB", "Opami Protect API"]) expect(t.description).toContain(w);
  });

  it("9. unset key: missing_api_key, no fetch, handle closed once", async () => {
    vi.stubEnv("OPAMI_API_KEY", undefined);
    api = mockApi([{ body }]);
    const closes = spyClose();
    const c = await connect({}, { client: "env", roots: [dir] });
    const res = await callFile({ ...c, store: new MapStore() }, { path: "a.txt" });
    expect(res.isError).toBe(true);
    expect(JSON.parse((res.content as { text: string }[])[0]!.text).code).toBe("missing_api_key");
    for (const v of [NAME, EMAIL]) expect(JSON.stringify(res)).not.toContain(v);
    expect(api.requests).toHaveLength(0);
    expect(closes.count()).toBe(1);
  });

  it("10. API 402: error with code and request_id, store unchanged, next call works", async () => {
    api = mockApi([
      { status: 402, body: { error: { code: "insufficient_credit", message: "No credit" }, request_id: "req_402" } },
      { body },
    ]);
    const closes = spyClose();
    const c = await setup();
    const res = await callFile(c, { path: "a.txt" });
    expect(res.isError).toBe(true);
    const e = JSON.parse((res.content as { text: string }[])[0]!.text);
    expect(e.code).toBe("insufficient_credit");
    expect(e.request_id).toBe("req_402");
    expect(c.store.size).toBe(0);
    expect(closes.count()).toBe(1);
    const next = await callFile(c, { path: "a.txt" });
    expect(next.isError).toBeFalsy();
    expect(c.store.size).toBe(1);
  });

  it("11. handle closed exactly once on success", async () => {
    api = mockApi([{ body }]);
    const closes = spyClose();
    const c = await setup();
    await callFile(c, { path: "a.txt" });
    expect(closes.count()).toBe(1);
  });

  it("12. two calls give two map_ids", async () => {
    api = mockApi([{ body }]);
    const c = await setup();
    const a = await callFile(c, { path: "a.txt" });
    const b = await callFile(c, { path: "a.txt" });
    const sa = a.structuredContent as any;
    const sb = b.structuredContent as any;
    expect(sa.map_id).not.toBe(sb.map_id);
    for (const sc of [sa, sb]) {
      const r = await c.client.callTool({
        name: "restore_text",
        arguments: { text: sc.placeholder_text, map_id: sc.map_id },
      });
      expect((r.structuredContent as any).restored_text).toBe(TEXT);
    }
  });

  it("13. the temp dir is unchanged", async () => {
    api = mockApi([{ body }]);
    const before = await snapshot();
    const c = await setup();
    await callFile(c, { path: "a.txt" });
    expect(await snapshot()).toEqual(before);
  });

  it("13b. the temp dir is unchanged after an API error", async () => {
    api = mockApi([{ status: 402, body: { error: { code: "insufficient_credit", message: "No credit" }, request_id: "req_402" } }]);
    const before = await snapshot();
    const c = await setup();
    const res = await callFile(c, { path: "a.txt" });
    expect(res.isError).toBe(true);
    expect(await snapshot()).toEqual(before);
  });

  it("14. no stdout, stderr or console writes", async () => {
    api = mockApi([{ body }]);
    const out = vi.spyOn(process.stdout, "write");
    const err = vi.spyOn(process.stderr, "write");
    const con = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m));
    const c = await setup();
    await callFile(c, { path: "a.txt" });
    expect(out).not.toHaveBeenCalled();
    expect(err).not.toHaveBeenCalled();
    for (const s of con) expect(s).not.toHaveBeenCalled();
  });
});

/** Wraps fsp.open so each returned handle's close() is counted. */
function spyClose() {
  let n = 0;
  const orig = fsp.open.bind(fsp);
  vi.spyOn(fsp, "open").mockImplementation((async (...args: Parameters<typeof fsp.open>) => {
    const h = await orig(...args);
    const close = h.close.bind(h);
    h.close = async () => {
      n++;
      return close();
    };
    return h;
  }) as typeof fsp.open);
  return { count: () => n };
}
