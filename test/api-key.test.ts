import { afterEach, describe, expect, it, vi } from "vitest";
import { keyProblem } from "../src/api-key.js";
import { MapStore } from "../src/map-store.js";
import { createServer } from "../src/server.js";
import { connect } from "./helpers/connect.js";
import { mockApi } from "./helpers/mock-api.js";

const SECRET_TEXT = "Maria Souza maria@example.com";
const protectBody = {
  request_id: "req_1",
  model: "protect-v1",
  detections: [],
  usage: { characters: 29, cost_eur: "0.00002900" },
  placeholder_text: "[PERSON_1] [EMAIL_1]",
  placeholders: [
    { placeholder: "[PERSON_1]", entity_id: "e1", type: "person.name.full", text: "Maria Souza" },
    { placeholder: "[EMAIL_1]", entity_id: "e2", type: "contact.email", text: "maria@example.com" },
  ],
};

let api: ReturnType<typeof mockApi> | undefined;
afterEach(() => {
  api?.restore();
  api = undefined;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const parse = (res: any) => JSON.parse((res.content as { text: string }[])[0]!.text);
const calls = (c: Awaited<ReturnType<typeof connect>>["client"]) => [
  () => c.callTool({ name: "protect_text", arguments: { text: SECRET_TEXT } }),
  () => c.callTool({ name: "protect_text", arguments: { text: SECRET_TEXT, output: "replace" } }),
  () => c.callTool({ name: "detect_pii", arguments: { text: SECRET_TEXT } }),
];

describe("keyProblem", () => {
  it("1. classifies values", () => {
    expect(keyProblem({})).toBe("missing");
    expect(keyProblem({ OPAMI_API_KEY: "" })).toBe("empty");
    expect(keyProblem({ OPAMI_API_KEY: "  " })).toBe("empty");
    for (const v of ["opk_x\n", " opk_x", "opk x"]) expect(keyProblem({ OPAMI_API_KEY: v })).toBe("invalid");
    expect(keyProblem({ OPAMI_API_KEY: "opk_live_abc123" })).toBeNull();
  });
});

describe("OPAMI_API_KEY through the real lazy client", () => {
  it("2. key is sent as the SDK sends it", async () => {
    vi.stubEnv("OPAMI_API_KEY", "opk_env_test");
    api = mockApi([{ body: protectBody }]);
    const { client } = await connect({}, { client: "env" });
    const results = [
      await client.callTool({ name: "protect_text", arguments: { text: SECRET_TEXT } }),
      await client.callTool({ name: "detect_pii", arguments: { text: SECRET_TEXT } }),
    ];
    expect(api.requests).toHaveLength(2);
    for (const r of api.requests) {
      expect(r.headers.authorization).toBe("Bearer opk_env_test");
      expect(JSON.stringify(r.body)).not.toContain("opk_env_test");
    }
    for (const r of results) {
      expect(r.isError).toBeFalsy();
      expect(JSON.stringify(r)).not.toContain("opk_env_test");
    }
  });

  it("3. unset key: server starts and lists tools", async () => {
    vi.stubEnv("OPAMI_API_KEY", undefined);
    expect(() => createServer()).not.toThrow();
    const { client } = await connect({}, { client: "env" });
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["protect_text", "protect_file", "detect_pii", "restore_text"]));
  });

  for (const [label, value, prefix] of [
    ["4. unset", undefined, "OPAMI_API_KEY is not set."],
    ["5. empty", "", "OPAMI_API_KEY is empty."],
    ["5. whitespace", "   ", "OPAMI_API_KEY is empty."],
  ] as const) {
    it(`${label} key: API tools refuse with no call`, async () => {
      vi.stubEnv("OPAMI_API_KEY", value);
      api = mockApi([{ body: protectBody }]);
      const out = vi.spyOn(process.stdout, "write");
      const err = vi.spyOn(process.stderr, "write");
      const con = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m));
      const { client } = await connect({}, { client: "env" });
      for (const call of calls(client)) {
        const res = await call();
        expect(res.isError).toBe(true);
        expect(res.structuredContent).toBeUndefined();
        const body = parse(res);
        expect(body.code).toBe("missing_api_key");
        expect(body.message).toContain("OPAMI_API_KEY");
        expect(body.message).toContain("https://console.opami.ai");
        expect(body.message.startsWith(prefix)).toBe(true);
        expect(JSON.stringify(res)).not.toContain("Maria");
      }
      expect(api.requests).toHaveLength(0);
      expect(out).not.toHaveBeenCalled();
      expect(err).not.toHaveBeenCalled();
      for (const s of con) expect(s).not.toHaveBeenCalled();
    });
  }

  it("6. invalid key", async () => {
    vi.stubEnv("OPAMI_API_KEY", "opk_x\n");
    api = mockApi([{ body: protectBody }]);
    const out = vi.spyOn(process.stdout, "write");
    const err = vi.spyOn(process.stderr, "write");
    const con = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m));
    const { client } = await connect({}, { client: "env" });
    for (const call of calls(client)) {
      const res = await call();
      expect(res.isError).toBe(true);
      const body = parse(res);
      expect(body.code).toBe("invalid_api_key");
      expect(body.message).toContain("https://console.opami.ai");
      expect(JSON.stringify(res)).not.toContain("opk_x");
    }
    expect(api.requests).toHaveLength(0);
    expect(out).not.toHaveBeenCalled();
    expect(err).not.toHaveBeenCalled();
    for (const s of con) expect(s).not.toHaveBeenCalled();
  });

  it("7. restore_text works with no key", async () => {
    vi.stubEnv("OPAMI_API_KEY", undefined);
    api = mockApi([{ body: protectBody }]);
    const store = new MapStore();
    const id = store.put(protectBody.placeholders);
    const { client } = await connect({ store }, { client: "env" });
    const res = await client.callTool({ name: "restore_text", arguments: { text: "[PERSON_1] [EMAIL_1]", map_id: id } });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toEqual({ restored_text: SECRET_TEXT, restored_count: 2, not_found_count: 0 });
    expect(api.requests).toHaveLength(0);
  });

  it("8. a failed check is not memoised", async () => {
    vi.stubEnv("OPAMI_API_KEY", undefined);
    api = mockApi([{ body: protectBody }]);
    const { client } = await connect({}, { client: "env" });
    const first = await client.callTool({ name: "protect_text", arguments: { text: SECRET_TEXT } });
    expect(first.isError).toBe(true);
    expect(api.requests).toHaveLength(0);
    vi.stubEnv("OPAMI_API_KEY", "opk_env_test");
    const second = await client.callTool({ name: "protect_text", arguments: { text: SECRET_TEXT } });
    expect(second.isError).toBeFalsy();
    expect(api.requests).toHaveLength(1);
  });
});
