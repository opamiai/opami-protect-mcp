import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { restore } from "opami-protect";
import { MAX_MAPS, MapStore } from "../src/map-store.js";
import { createServer } from "../src/server.js";
import { countPlaceholders, restoreTextOutput } from "../src/tools/restore-text.js";
import { connect } from "./helpers/connect.js";
import { mockApi } from "./helpers/mock-api.js";

const ORIGINAL = "José Silva escreveu a José Silva: jose@example.com, José Silva";
const PLACEHOLDER_TEXT = "[PERSON_1] escreveu a [PERSON_1]: [EMAIL_1], [PERSON_1]";
const entries = [
  { placeholder: "[PERSON_1]", entity_id: "e1", type: "person.name.full", text: "José Silva" },
  { placeholder: "[EMAIL_1]", entity_id: "e2", type: "contact.email", text: "jose@example.com" },
];
const protectBody = {
  request_id: "req_1",
  model: "protect-v1",
  detections: [],
  usage: { characters: 60, cost_eur: "0.00006000" },
  placeholder_text: PLACEHOLDER_TEXT,
  placeholders: entries,
};

let api: ReturnType<typeof mockApi> | undefined;
afterEach(() => {
  api?.restore();
  delete process.env.OPAMI_API_KEY;
});

const restoreCall = (client: Client, args: Record<string, unknown>) =>
  client.callTool({ name: "restore_text", arguments: args });

describe("restore_text", () => {
  it("lists with schemas and annotations", async () => {
    const { client } = await connect();
    const tool = (await client.listTools()).tools.find((t) => t.name === "restore_text")!;
    expect(tool.inputSchema.required).toEqual(["text"]);
    expect(Object.keys(tool.inputSchema.properties ?? {}).sort()).toEqual(["conversation", "map_id", "text"]);
    expect(tool.outputSchema?.required).toEqual(
      expect.arrayContaining(["restored_text", "restored_count", "not_found_count"]),
    );
    expect(tool.annotations).toMatchObject({ readOnlyHint: true, idempotentHint: true, openWorldHint: false });
  });

  it("1. round trip is exact with zero fetches during restore", async () => {
    api = mockApi([{ body: protectBody }]);
    const { client } = await connect({ store: new MapStore() });
    const p = await client.callTool({ name: "protect_text", arguments: { text: ORIGINAL } });
    const sc = p.structuredContent as { placeholder_text: string; map_id: string };
    expect(api.requests).toHaveLength(1);
    const res = await restoreCall(client, { text: sc.placeholder_text, map_id: sc.map_id });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toEqual({ restored_text: ORIGINAL, restored_count: 4, not_found_count: 0 });
    expect(api.requests).toHaveLength(1);
  });

  it("2. works with no key and no injected client; protect_text fails as a control", async () => {
    delete process.env.OPAMI_API_KEY;
    api = mockApi([{ body: protectBody }]);
    const store = new MapStore();
    const id = store.put(entries);
    const server = createServer({ store });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "0" });
    await Promise.all([server.connect(st), client.connect(ct)]);
    const res = await restoreCall(client, { text: PLACEHOLDER_TEXT, map_id: id });
    expect(res.structuredContent).toEqual({ restored_text: ORIGINAL, restored_count: 4, not_found_count: 0 });
    const control = await client.callTool({ name: "protect_text", arguments: { text: ORIGINAL } });
    expect(control.isError).toBe(true);
    expect(api.requests).toHaveLength(0);
  });

  it("3. unknown map_id is a map_not_found tool error without echo", async () => {
    api = mockApi([{ body: protectBody }]);
    const { client } = await connect({ store: new MapStore() });
    const res = await restoreCall(client, { text: "[PERSON_1] secret-text", map_id: "map_unknown123" });
    expect(res.isError).toBe(true);
    expect(res.structuredContent).toBeUndefined();
    const body = JSON.parse((res.content as { text: string }[])[0]!.text);
    expect(body.code).toBe("map_not_found");
    expect(body.request_id).toBeUndefined();
    const raw = JSON.stringify(res);
    expect(raw).not.toContain("secret-text");
    expect(raw).not.toContain("map_unknown123");
    expect(api.requests).toHaveLength(0);
  });

  it("4. a new server instance does not know an old map_id", async () => {
    const store = new MapStore();
    const id = store.put(entries);
    const { client } = await connect({ store: new MapStore() });
    const res = await restoreCall(client, { text: PLACEHOLDER_TEXT, map_id: id });
    expect(res.isError).toBe(true);
    expect(JSON.parse((res.content as { text: string }[])[0]!.text).code).toBe("map_not_found");
  });

  it("5. repeat restore works and the map is unchanged", async () => {
    const store = new MapStore();
    const id = store.put(entries);
    const { client } = await connect({ store });
    for (let i = 0; i < 2; i++) {
      const res = await restoreCall(client, { text: PLACEHOLDER_TEXT, map_id: id });
      expect(res.structuredContent).toEqual({ restored_text: ORIGINAL, restored_count: 4, not_found_count: 0 });
    }
    expect(store.size).toBe(1);
    expect(store.get(id)).toEqual(entries);
  });

  it("6. empty text gives empty text", async () => {
    const store = new MapStore();
    const id = store.put(entries);
    const { client } = await connect({ store });
    const res = await restoreCall(client, { text: "", map_id: id });
    expect(res.structuredContent).toEqual({ restored_text: "", restored_count: 0, not_found_count: 0 });
  });

  it("7. missing map_id is refused before the handler", async () => {
    api = mockApi([{ body: protectBody }]);
    const store = new MapStore();
    store.put(entries);
    const { client } = await connect({ store });
    const missing = await restoreCall(client, { text: "x" }).catch((e) => e);
    const empty = await restoreCall(client, { text: "x", map_id: "" }).catch((e) => e);
    for (const r of [missing, empty]) {
      expect(r instanceof Error || (r as { isError?: boolean }).isError === true).toBe(true);
    }
    expect(api.requests).toHaveLength(0);
    expect(store.size).toBe(1);
  });

  const cases: [string, string, typeof entries, string, number, number][] = [
    ["8", "[PERSON_1] met [PERSON_2] at [EMAIL_1]", entries, "José Silva met [PERSON_2] at jose@example.com", 2, 1],
    ["9a", "Write to [EMAIL_1]. Again: [EMAIL_1], [EMAIL_1].", entries, "Write to jose@example.com. Again: jose@example.com, jose@example.com.", 3, 0],
    ["9b", "[EMAIL_1] [PERSON_1] [PERSON_1]", entries, "jose@example.com José Silva José Silva", 3, 0],
    [
      "10",
      "See [link](x), arr[0], [Note], [PERSON_1], [person_1], [PESSOA_1], [PERSON_10], [[EMAIL_1]]",
      entries,
      "See [link](x), arr[0], [Note], José Silva, [person_1], [PESSOA_1], [PERSON_10], [jose@example.com]",
      2,
      3,
    ],
    ["11", "plain text, no tokens", entries, "plain text, no tokens", 0, 0],
    ["12", "[PERSON_9] and [EMAIL_4]", entries, "[PERSON_9] and [EMAIL_4]", 0, 2],
    [
      "13",
      "[PERSON_1]",
      [{ placeholder: "[PERSON_1]", entity_id: "e1", type: "person.name.full", text: "[EMAIL_9]" }],
      "[EMAIL_9]",
      1,
      0,
    ],
  ];

  for (const [name, text, ents, expected, restored, notFound] of cases) {
    it(`${name}. counts and restored_text, zero requests, SDK parity`, async () => {
      api = mockApi([{ body: protectBody }]);
      const store = new MapStore();
      const id = store.put(ents);
      const { client } = await connect({ store });
      const res = await restoreCall(client, { text, map_id: id });
      expect(res.isError).toBeFalsy();
      expect(res.structuredContent).toEqual({
        restored_text: expected,
        restored_count: restored,
        not_found_count: notFound,
      });
      expect((res.structuredContent as { restored_text: string }).restored_text).toBe(restore(text, ents));
      expect(restoreTextOutput.safeParse(res.structuredContent).success).toBe(true);
      expect(JSON.parse((res.content as { text: string }[])[0]!.text)).toEqual(res.structuredContent);
      expect(api.requests).toHaveLength(0);
    });
  }

  it("15. countPlaceholders unit cases", () => {
    expect(countPlaceholders("[PERSON_1] [EMAIL_1] [x]", [])).toEqual({ restored: 0, notFound: 2 });
    expect(countPlaceholders("[PERSON_123456]", entries)).toEqual({ restored: 0, notFound: 1 });
    expect(countPlaceholders("[PERSON_1234567]", entries)).toEqual({ restored: 0, notFound: 0 });
    expect(countPlaceholders("[_1] [1_1]", entries)).toEqual({ restored: 0, notFound: 0 });
    expect(countPlaceholders("[PESSOA_Ç_1]", entries)).toEqual({ restored: 0, notFound: 0 });
    expect(countPlaceholders("[PERSON_1] [PERSON_1]", entries)).toEqual({ restored: 2, notFound: 0 });
  });
});

describe("restore_text map cap (R-34)", () => {
  const text = PLACEHOLDER_TEXT;
  const fill = (store: MapStore, n: number) => Array.from({ length: n }, () => store.put(entries));
  const body = (res: unknown) => JSON.parse(((res as { content: { text: string }[] }).content)[0]!.text);

  it("MAX_MAPS is 500; 500 puts all resolve and a sample restores", async () => {
    expect(MAX_MAPS).toBe(500);
    api = mockApi([]);
    const store = new MapStore();
    const ids = fill(store, 500);
    expect(store.size).toBe(500);
    expect(ids.every((id) => store.get(id) !== undefined)).toBe(true);
    const { client } = await connect({ store });
    const res = await restoreCall(client, { text, map_id: ids[250]! });
    expect(res.structuredContent).toEqual({ restored_text: ORIGINAL, restored_count: 4, not_found_count: 0 });
    expect(api.requests).toHaveLength(0);
  });

  it("501st put evicts the first id only", async () => {
    api = mockApi([]);
    const store = new MapStore();
    const ids = fill(store, 501);
    expect(store.size).toBe(500);
    const { client } = await connect({ store });
    const res = await restoreCall(client, { text, map_id: ids[0]! });
    expect(res.isError).toBe(true);
    expect(body(res).code).toBe("map_not_found");
    expect(ids.slice(1).every((id) => store.get(id) !== undefined)).toBe(true);
    const ok = await restoreCall(client, { text, map_id: ids[500]! });
    expect(ok.isError).toBeFalsy();
    expect(api.requests).toHaveLength(0);
  });

  it("506 puts evict oldest first and reads do not refresh age", async () => {
    api = mockApi([]);
    const store = new MapStore();
    const ids = fill(store, 500);
    const { client } = await connect({ store });
    const first = await restoreCall(client, { text, map_id: ids[0]! });
    expect(first.isError).toBeFalsy();
    expect(store.get(ids[0]!)).toBeDefined();
    ids.push(...fill(store, 6));
    expect(store.size).toBe(500);
    expect(ids.slice(0, 6).every((id) => store.get(id) === undefined)).toBe(true);
    expect(ids.slice(6).every((id) => store.get(id) !== undefined)).toBe(true);
    const gone = await restoreCall(client, { text, map_id: ids[0]! });
    expect(gone.isError).toBe(true);
    expect(api.requests).toHaveLength(0);
  });

  it("map_not_found text explains eviction and does not echo input", async () => {
    api = mockApi([]);
    const { client } = await connect({ store: new MapStore() });
    const res = await restoreCall(client, { text: "[PERSON_1] secret-text", map_id: "map_evicted123" });
    const msg = JSON.stringify(body(res));
    expect(body(res).code).toBe("map_not_found");
    expect(msg).toContain("may have been dropped to save memory");
    expect(msg).toContain("Protect the original text again");
    expect(msg).not.toContain("map_evicted123");
    expect(msg).not.toContain("secret-text");
    expect(api.requests).toHaveLength(0);
  });
});
