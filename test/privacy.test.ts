import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connect } from "./helpers/connect.js";
import type { RecordedRequest } from "./helpers/mock-api.js";

const SENTINEL_KEY = "opk_sentinelKEY_9f3a7c51";
const SENTINEL_TEXT = "Zq9 Sentinel wrote to zq9.sentinel@example.com";
const NAME = "Zq9 Sentinel";
const EMAIL = "zq9.sentinel@example.com";
const FORBIDDEN = [SENTINEL_KEY, SENTINEL_TEXT, NAME, EMAIL];
const API_URL = "https://api-protect.opami.ai/v1/detect";

const entries = [
  { placeholder: "[PERSON_1]", entity_id: "e1", type: "person.name.full", text: NAME },
  { placeholder: "[EMAIL_1]", entity_id: "e2", type: "contact.email", text: EMAIL },
];
const okBody = {
  request_id: "req_priv_1",
  model: "protect-v1",
  detections: [
    { text: NAME, type: "person.name.full", start: 0, end: 12, entity_id: "e1" },
    { text: EMAIL, type: "contact.email", start: 22, end: 46, entity_id: "e2" },
  ],
  usage: { characters: 46, cost_eur: "0.00004600" },
  placeholder_text: "[PERSON_1] wrote to [EMAIL_1]",
  placeholders: entries,
};
const replaceBody = {
  request_id: "req_priv_2",
  model: "protect-v1",
  detections: okBody.detections,
  usage: okBody.usage,
  replaced_text: "Bea Souza wrote to bea@example.org",
  replacements: [
    { start: 0, end: 12, type: "person.name.full", value: "Bea Souza" },
    { start: 22, end: 46, type: "contact.email", value: "bea@example.org" },
  ],
};
const err400 = { error: { code: "invalid_request", message: "Request is invalid." } };

type Step = () => Response | Promise<Response>;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

let root: string;
let outside: string;
let realIn: string;

beforeEach(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), "priv-root-"));
  outside = await fsp.mkdtemp(path.join(os.tmpdir(), "priv-out-"));
  await fsp.writeFile(path.join(root, "in.txt"), SENTINEL_TEXT);
  await fsp.writeFile(path.join(outside, "out.txt"), SENTINEL_TEXT);
  realIn = path.join(await fsp.realpath(root), "in.txt");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await fsp.rm(root, { recursive: true, force: true });
  await fsp.rm(outside, { recursive: true, force: true });
});

describe("privacy: sentinel run over all tools", () => {
  it("is silent, leaks nothing, talks only to the API and only reads", async () => {
    vi.stubEnv("OPAMI_API_KEY", SENTINEL_KEY);

    // Fetch stub: each step queues the answer for the next request.
    const requests: RecordedRequest[] = [];
    let next: Step = () => json(okBody);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const headers: Record<string, string> = {};
        new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
        requests.push({
          url: String(input instanceof Request ? input.url : input),
          method: init?.method ?? "GET",
          headers,
          body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        });
        return next();
      }),
    );

    const silent = [
      vi.spyOn(process.stdout, "write"),
      vi.spyOn(process.stderr, "write"),
      vi.spyOn(console, "log"),
      vi.spyOn(console, "info"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "error"),
      vi.spyOn(console, "debug"),
      vi.spyOn(console, "trace"),
    ];
    const openSpy = vi.spyOn(fsp, "open");

    const listing = async () => ({
      root: (await fsp.readdir(root)).sort(),
      outside: (await fsp.readdir(outside)).sort(),
    });
    const before = await listing();

    const results: unknown[] = [];
    const errorTexts: string[] = [];
    let lastRes: any;

    /** Runs one step and returns the fetch and open deltas. */
    async function step(fn: () => Promise<unknown>): Promise<{ fetches: number; opens: number; res: any }> {
      const f0 = requests.length;
      const o0 = openSpy.mock.calls.length;
      let res: any;
      try {
        res = await fn();
        results.push(res);
        if (res?.isError) errorTexts.push(JSON.stringify(res));
      } catch (e) {
        errorTexts.push(String((e as Error)?.message ?? e));
        res = { thrown: e };
      }
      lastRes = res;
      return { fetches: requests.length - f0, opens: openSpy.mock.calls.length - o0, res };
    }

    const session = await connect({}, { client: "env", roots: [root] });
    const call = (name: string, args: Record<string, unknown>) => () =>
      session.client.callTool({ name, arguments: args });

    // connect() already ran initialize and tools/list: they opened nothing and fetched nothing.
    expect(requests).toHaveLength(0);
    expect(openSpy).toHaveBeenCalledTimes(0);
    const tl = await step(() => session.client.listTools());
    expect(tl).toMatchObject({ fetches: 0, opens: 0 });

    // ---- success calls ----
    next = () => json(okBody);
    const s1 = await step(call("protect_text", { text: SENTINEL_TEXT }));
    expect(s1.res.isError).toBeFalsy();
    expect(s1).toMatchObject({ fetches: 1, opens: 0 });
    const mapId = s1.res.structuredContent.map_id as string;
    expect(mapId).toMatch(/^map_/);

    const s2 = await step(call("protect_text", { text: SENTINEL_TEXT, return_map: true }));
    expect(s2.res.isError).toBeFalsy();
    expect(s2).toMatchObject({ fetches: 1, opens: 0 });

    next = () => json(replaceBody);
    const s3 = await step(call("protect_text", { text: SENTINEL_TEXT, output: "replace" }));
    expect(s3.res.isError).toBeFalsy();
    expect(s3).toMatchObject({ fetches: 1, opens: 0 });

    next = () => json(okBody);
    const s4 = await step(call("protect_file", { path: path.join(root, "in.txt") }));
    expect(s4.res.isError).toBeFalsy();
    expect(s4).toMatchObject({ fetches: 1, opens: 1 });
    expect(openSpy.mock.calls.at(-1)![0]).toBe(realIn);

    const s5 = await step(call("detect_pii", { text: SENTINEL_TEXT }));
    expect(s5.res.isError).toBeFalsy();
    expect(s5).toMatchObject({ fetches: 1, opens: 0 });

    const s6 = await step(call("restore_text", { text: "[PERSON_1] wrote", map_id: mapId }));
    expect(s6.res.isError).toBeFalsy();
    expect(s6).toMatchObject({ fetches: 0, opens: 0 });

    // ---- failing calls ----
    next = () => json(err400, 400);
    const f1 = await step(call("protect_text", { text: SENTINEL_TEXT }));
    expect(f1.res.isError).toBe(true);
    expect(f1).toMatchObject({ fetches: 1, opens: 0 });

    next = () => json({ error: { code: "rate_limited", message: "Too many requests." } }, 429, { "retry-after": "61" });
    const f2 = await step(call("protect_text", { text: SENTINEL_TEXT }));
    expect(f2.res.isError).toBe(true);
    expect(f2).toMatchObject({ fetches: 1, opens: 0 });

    next = () => json({ error: { code: "internal_error", message: "Server error." } }, 500);
    const f3 = await step(call("detect_pii", { text: SENTINEL_TEXT }));
    expect(f3.res.isError).toBe(true);
    expect(f3).toMatchObject({ fetches: 1, opens: 0 });

    next = () => {
      throw new TypeError("fetch failed");
    };
    const f4 = await step(call("detect_pii", { text: SENTINEL_TEXT }));
    expect(f4.res.isError).toBe(true);
    expect(f4).toMatchObject({ fetches: 1, opens: 0 });

    next = () => json({});
    const f5 = await step(call("protect_text", { text: SENTINEL_TEXT }));
    expect(f5.res.isError).toBe(true); // SDK 0.1.0 gives this error no code: assert isError only
    expect(f5).toMatchObject({ fetches: 1, opens: 0 });

    next = () => json(okBody);
    const f6 = await step(call("protect_text", { text: SENTINEL_TEXT, output: SENTINEL_TEXT }));
    expect(f6.res.isError === true || f6.res.thrown !== undefined).toBe(true);
    expect(f6).toMatchObject({ fetches: 0, opens: 0 });

    const f7 = await step(call("restore_text", { text: SENTINEL_TEXT, map_id: "map_unknown" }));
    expect(f7.res.isError).toBe(true);
    expect(JSON.stringify(f7.res)).toContain("map_not_found");
    expect(f7).toMatchObject({ fetches: 0, opens: 0 });

    const f8 = await step(call("protect_file", { path: path.join(outside, "out.txt") }));
    expect(f8.res.isError).toBe(true);
    expect(f8).toMatchObject({ fetches: 0, opens: 0 });

    next = () => json(err400, 400);
    const f9 = await step(call("protect_file", { path: path.join(root, "in.txt") }));
    expect(f9.res.isError).toBe(true);
    expect(f9).toMatchObject({ fetches: 1, opens: 1 });
    expect(openSpy.mock.calls.at(-1)![0]).toBe(realIn);

    await session.close();

    // 10: no key, on a separate connect with the same spies.
    vi.stubEnv("OPAMI_API_KEY", undefined);
    const session2 = await connect({}, { client: "env", roots: [root] });
    const f10 = await step(() =>
      session2.client.callTool({ name: "protect_text", arguments: { text: SENTINEL_TEXT } }),
    );
    expect(f10.res.isError).toBe(true);
    expect(JSON.stringify(f10.res)).toContain("missing_api_key");
    expect(f10).toMatchObject({ fetches: 0, opens: 0 });
    await session2.close();
    expect(lastRes).toBe(f10.res);

    // ---- checks ----
    for (const spy of silent) expect(spy).toHaveBeenCalledTimes(0);

    expect(errorTexts.length).toBeGreaterThanOrEqual(10);
    for (const t of errorTexts) for (const s of FORBIDDEN) expect(t).not.toContain(s);
    for (const r of results) expect(JSON.stringify(r)).not.toContain(SENTINEL_KEY);

    // The sentinels really reached the SDK.
    expect(
      requests.some(
        (r) =>
          r.headers["authorization"] === `Bearer ${SENTINEL_KEY}` &&
          (r.body as { text?: string }).text === SENTINEL_TEXT,
      ),
    ).toBe(true);

    // Network: only the API.
    expect(requests.length).toBeGreaterThan(0);
    for (const r of requests) expect(r.url).toBe(API_URL);

    // Disk: read-only opens, never out.txt, directories unchanged.
    const c = fsp.constants;
    const writeBits = c.O_WRONLY | c.O_RDWR | c.O_CREAT | c.O_APPEND | c.O_TRUNC;
    expect(openSpy.mock.calls.length).toBe(2);
    for (const [p, flags] of openSpy.mock.calls) {
      expect(typeof flags).toBe("number");
      expect((flags as number) & writeBits).toBe(0);
      expect(String(p)).not.toContain("out.txt");
    }
    expect(await listing()).toEqual(before);
  });
});
