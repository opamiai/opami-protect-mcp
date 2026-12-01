import { afterEach, describe, expect, it } from "vitest";
import { MapStore } from "../src/map-store.js";
import { protectTextOutput } from "../src/tools/protect-text.js";
import { connect } from "./helpers/connect.js";
import { mockApi } from "./helpers/mock-api.js";

const TEXT = "Ana Silva wrote to ana@example.com";
const entries = [
  { placeholder: "[PERSON_1]", entity_id: "e1", type: "person.name.full", text: "Ana Silva" },
  { placeholder: "[EMAIL_1]", entity_id: "e2", type: "contact.email", text: "ana@example.com" },
];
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
  placeholders: entries,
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

let api: ReturnType<typeof mockApi> | undefined;
afterEach(() => api?.restore());

async function call(args: Record<string, unknown>, store = new MapStore()) {
  const { client } = await connect({ store });
  const res = await client.callTool({ name: "protect_text", arguments: args });
  return { res, store };
}

describe("protect_text", () => {
  it("default call: one fetch, placeholder text, map_id, no real values", async () => {
    api = mockApi([{ body: placeholdersBody }]);
    const { res, store } = await call({ text: TEXT });
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]!.url).toMatch(/\/v1\/detect$/);
    expect(api.requests[0]!.body).toMatchObject({ model: "protect-v1", output: "placeholders", text: TEXT });
    const sc = res.structuredContent as Record<string, any>;
    expect(sc.placeholder_text).toBe(placeholdersBody.placeholder_text);
    expect(sc.map_id).toMatch(/^map_[A-Za-z0-9_-]{12}$/);
    expect(sc.placeholder_count).toBe(2);
    expect(sc.usage.characters).toBe(34);
    expect(typeof sc.usage.cost_eur).toBe("string");
    expect(sc.request_id).toBe("req_1");
    expect(sc.placeholders).toBeUndefined();
    expect(protectTextOutput.safeParse(sc).success).toBe(true);
    expect(JSON.parse((res.content as any)[0].text)).toEqual(sc);
    const all = JSON.stringify(res);
    for (const e of entries) expect(all).not.toContain(e.text);
    expect(store.get(sc.map_id)).toEqual(entries);
  });

  it("return_map returns the entries", async () => {
    api = mockApi([{ body: placeholdersBody }]);
    const { res } = await call({ text: TEXT, return_map: true });
    const sc = res.structuredContent as Record<string, any>;
    expect(sc.placeholders).toEqual(entries);
    for (const p of sc.placeholders) expect(Object.keys(p).sort()).toEqual(["entity_id", "placeholder", "text", "type"]);
  });

  it.each([false, true])("replace mode (return_map %s)", async (rm) => {
    api = mockApi([{ body: replaceBody }]);
    const { res, store } = await call({ text: TEXT, output: "replace", return_map: rm });
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]!.body).toMatchObject({ output: "replace" });
    const sc = res.structuredContent as Record<string, any>;
    expect(sc.replaced_text).toBe(replaceBody.replaced_text);
    expect(sc.usage).toBeDefined();
    expect(sc.request_id).toBe("req_2");
    expect(sc.map_id).toBeUndefined();
    expect(sc.placeholders).toBeUndefined();
    expect(protectTextOutput.safeParse(sc).success).toBe(true);
    expect(store.size).toBe(0);
  });

  it.each([
    [401, "unauthorized"],
    [402, "insufficient_credit"],
  ])("API %i %s is a tool error and stores nothing", async (status, code) => {
    api = mockApi([
      { status, body: { error: { code, message: "nope" }, request_id: "req_err" } },
      { body: placeholdersBody },
    ]);
    const store = new MapStore();
    const { client } = await connect({ store });
    const res = await client.callTool({ name: "protect_text", arguments: { text: TEXT } });
    expect(res.isError).toBe(true);
    const text = (res.content as any)[0].text as string;
    expect(text).toContain(code);
    expect(text).toContain("req_err");
    expect(store.size).toBe(0);
    const next = await client.callTool({ name: "protect_text", arguments: { text: TEXT } });
    expect(next.isError).toBeFalsy();
    expect(store.size).toBe(1);
  });

  it("a 200 without placeholder_text or placeholders is a tool error, nothing echoed", async () => {
    api = mockApi([{ body: { request_id: "req_x", model: "protect-v1", detections, usage } }]);
    const { res, store } = await call({ text: TEXT });
    expect(res.isError).toBe(true);
    const all = JSON.stringify(res);
    expect(all).toContain("did not include placeholder text"); // raised by the SDK before our own guard
    for (const e of entries) expect(all).not.toContain(e.text);
    expect(store.size).toBe(0);
  });

  it("two calls give two map_ids", async () => {
    api = mockApi([{ body: placeholdersBody }]);
    const store = new MapStore();
    const a = (await call({ text: TEXT }, store)).res.structuredContent as any;
    const b = (await call({ text: TEXT }, store)).res.structuredContent as any;
    expect(a.map_id).not.toBe(b.map_id);
    expect(store.size).toBe(2);
  });

  it("MapStore toJSON shows only the count", () => {
    const s = new MapStore();
    s.put(entries);
    expect(JSON.stringify(s)).toBe('{"maps":1}');
  });

  describe("empty and whitespace text", () => {
    const refused = (res: any) => {
      expect(res.isError).toBe(true);
      expect(res.structuredContent).toBeUndefined();
      const t = res.content[0].text as string;
      expect(t).toContain("Input validation error");
      expect(t).toContain("text");
    };

    it.each([
      ["placeholders", {}],
      ["replace", { output: "replace" }],
      ["return_map", { return_map: true }],
    ])("empty text is refused by the schema with no fetch (%s)", async (_n, extra) => {
      api = mockApi([{ body: placeholdersBody }]);
      const { res, store } = await call({ text: "", ...extra });
      refused(res);
      expect(api.requests).toHaveLength(0);
      expect(store.size).toBe(0);
    });

    it("empty text never calls getClient", async () => {
      api = mockApi([{ body: placeholdersBody }]);
      let n = 0;
      const store = new MapStore();
      const getClient = (() => {
        n++;
        throw new Error("no");
      }) as any;
      const { client } = await connect({ getClient, store });
      const res = await client.callTool({ name: "protect_text", arguments: { text: "" } });
      refused(res);
      expect(n).toBe(0);
    });

    it("empty text with the env client and no key is the schema refusal, not missing_api_key", async () => {
      const store = new MapStore();
      const { client } = await connect({ store }, { client: "env" });
      const res = await client.callTool({ name: "protect_text", arguments: { text: "" } });
      refused(res);
      expect(JSON.stringify(res)).not.toContain("missing_api_key");
    });

    it.each([" ", "\n\t  "])("whitespace text %j is sent unchanged and invalid_text is a tool error", async (ws) => {
      for (const mode of ["placeholders", "replace"]) {
        api = mockApi([
          { status: 400, body: { error: { code: "invalid_text", message: "Text is empty." }, request_id: "req_it" } },
        ]);
        const { res, store } = await call({ text: ws, ...(mode === "replace" && { output: "replace" }) });
        expect(api.requests).toHaveLength(1);
        const body = api.requests[0]!.body as Record<string, unknown>;
        expect(body.text).toBe(ws);
        if (mode === "replace") expect(body.output).toBe("replace");
        expect(res.isError).toBe(true);
        expect(res.structuredContent).toBeUndefined();
        const parsed = JSON.parse((res.content as any)[0].text);
        expect(parsed.code).toBe("invalid_text");
        expect(parsed.request_id).toBe("req_it");
        expect(store.size).toBe(0);
        api.restore();
      }
    });

    it('one character text "a" succeeds', async () => {
      // The fixture must be consistent with the input: the SDK checks detections against the text.
      api = mockApi([{ body: { ...placeholdersBody, detections: [], placeholders: [], placeholder_text: "a", usage: { characters: 1, cost_eur: "0.00000100" } } }]);
      const { res } = await call({ text: "a" });
      expect(res.isError).toBeFalsy();
      expect(api.requests).toHaveLength(1);
    });

    it("output schemas of the three usage tools name cost_eur and not cost_usd", async () => {
      const { client } = await connect();
      for (const name of ["protect_text", "protect_file", "detect_pii"]) {
        const tool = (await client.listTools()).tools.find((t) => t.name === name)!;
        const usageProps = (tool.outputSchema!.properties as any).usage.properties;
        expect(usageProps.cost_eur.type).toBe("string");
        expect(usageProps.cost_usd).toBeUndefined();
      }
    });

    it("tools/list marks text as minLength 1 and not empty", async () => {
      const { client } = await connect();
      const tool = (await client.listTools()).tools.find((t) => t.name === "protect_text")!;
      const t = (tool.inputSchema.properties as any).text;
      expect(t.type).toBe("string");
      expect(t.minLength).toBe(1);
      expect(t.description).toContain("Must not be empty");
    });
  });

  describe("exclude", () => {
    const names = ["contact.email", "person", "contact.email"];
    const fifty = Array.from({ length: 50 }, (_, i) => `cat${i}`);
    const bodyFor = (mode: string) => (mode === "replace" ? replaceBody : placeholdersBody);

    it.each(["placeholders", "replace"])("%s mode passes exclude unchanged (order, duplicates)", async (mode) => {
      api = mockApi([{ body: bodyFor(mode) }]);
      const { res } = await call({ text: TEXT, exclude: names, ...(mode === "replace" && { output: "replace" }) });
      expect(res.isError).toBeFalsy();
      expect(api.requests).toHaveLength(1);
      const body = api.requests[0]!.body as Record<string, unknown>;
      expect(body.exclude).toEqual(names);
      if (mode === "replace") expect(body.output).toBe("replace");
    });

    it.each(["placeholders", "replace"])("%s mode sends an empty exclude list", async (mode) => {
      api = mockApi([{ body: bodyFor(mode) }]);
      await call({ text: TEXT, exclude: [], ...(mode === "replace" && { output: "replace" }) });
      expect((api.requests[0]!.body as Record<string, unknown>).exclude).toEqual([]);
    });

    it.each(["placeholders", "replace"])("%s mode without exclude has no exclude key", async (mode) => {
      api = mockApi([{ body: bodyFor(mode) }]);
      await call({ text: TEXT, ...(mode === "replace" && { output: "replace" }) });
      expect(api.requests).toHaveLength(1);
      expect(Object.keys(api.requests[0]!.body as object)).not.toContain("exclude");
    });

    it("50 entries succeed and all reach the body", async () => {
      api = mockApi([{ body: placeholdersBody }]);
      const { res } = await call({ text: TEXT, exclude: fifty });
      expect(res.isError).toBeFalsy();
      expect((api.requests[0]!.body as any).exclude).toEqual(fifty);
    });

    it("51 entries are refused by the input schema before any fetch", async () => {
      api = mockApi([{ body: placeholdersBody }]);
      const { res, store } = await call({ text: TEXT, exclude: [...fifty, "extra"] });
      expect(res.isError).toBe(true);
      const text = (res.content as any)[0].text as string;
      expect(text).toContain("Input validation error");
      expect(text).toContain("exclude");
      expect(api.requests).toHaveLength(0);
      expect(store.size).toBe(0);
    });

    it("exclude: [1] is refused with no fetch", async () => {
      api = mockApi([{ body: placeholdersBody }]);
      const { res } = await call({ text: TEXT, exclude: [1] });
      expect(res.isError).toBe(true);
      expect(api.requests).toHaveLength(0);
    });

    it.each(["placeholders", "replace"])("unknown_category in %s mode is a tool error", async (mode) => {
      api = mockApi([
        { status: 400, body: { error: { code: "unknown_category", message: "Unknown category: foo" }, request_id: "req_uc" } },
      ]);
      const { res, store } = await call({ text: TEXT, exclude: ["foo"], ...(mode === "replace" && { output: "replace" }) });
      expect(res.isError).toBe(true);
      expect(res.structuredContent).toBeUndefined();
      const parsed = JSON.parse((res.content as any)[0].text);
      expect(parsed.code).toBe("unknown_category");
      expect(parsed.request_id).toBe("req_uc");
      expect(store.size).toBe(0);
      expect(JSON.stringify(res)).not.toContain(TEXT);
    });

    it("tools/list describes exclude with the limit", async () => {
      const { client } = await connect();
      const tool = (await client.listTools()).tools.find((t) => t.name === "protect_text")!;
      const ex = (tool.inputSchema.properties as any).exclude;
      expect(ex.type).toBe("array");
      expect(ex.maxItems).toBe(50);
      expect(ex.items.type).toBe("string");
      expect(ex.description).toContain("At most 50");
    });
  });
});
