import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConversationStore, CONVERSATION_TTL_MS, MAX_CONVERSATIONS } from "../src/conversations.js";
import { splitForLabels } from "../src/protect-placeholders.js";
import { connect } from "./helpers/connect.js";
import { mockApi } from "./helpers/mock-api.js";

const usage = { characters: 10, cost_eur: "0.00001000" };
const table1 = {
  language: "en",
  entries: [{ placeholder: "[PERSON_1]", text: "Marta Silva", type: "person.name.full" }],
};
const table2 = {
  language: "en",
  entries: [
    { placeholder: "[PERSON_1]", text: "Marta Silva", type: "person.name.full" },
    { placeholder: "[PERSON_1]", text: "Marta", type: "person.name.given" },
    { placeholder: "[PERSON_2]", text: "Rui Costa", type: "person.name.full" },
  ],
};
const ph = (p: string, text: string) => ({ placeholder: p, entity_id: p, type: "person.name.full", text });
const first = {
  request_id: "req_1",
  model: "protect-v1",
  detections: [],
  usage,
  placeholder_text: "[PERSON_1] asked for a refund.",
  placeholders: [ph("[PERSON_1]", "Marta Silva")],
  labels: table1,
};
const second = {
  request_id: "req_2",
  model: "protect-v1",
  detections: [],
  usage,
  placeholder_text: "[PERSON_1] called again. [PERSON_2] answered.",
  placeholders: [ph("[PERSON_1]", "Marta Silva"), ph("[PERSON_2]", "Rui Costa")],
  labels: table2,
};

let api: ReturnType<typeof mockApi> | undefined;
afterEach(() => {
  api?.restore();
  api = undefined;
});

async function protect(client: Awaited<ReturnType<typeof connect>>["client"], args: Record<string, unknown>) {
  return client.callTool({ name: "protect_text", arguments: args });
}

describe("conversation: protect_text", () => {
  it("sends the first call's table with the second call of the same id, and no Idempotency-Key", async () => {
    api = mockApi([{ body: first }, { body: second }]);
    const { client } = await connect();
    const a = await protect(client, { text: "Marta Silva asked for a refund.", conversation: "chat-1" });
    const b = await protect(client, { text: "Marta called again. Rui Costa answered.", conversation: "chat-1" });
    expect(a.isError).toBeFalsy();
    expect(b.isError).toBeFalsy();
    expect(api.requests).toHaveLength(2);
    expect(api.requests[0]!.body).toMatchObject({ output: "placeholders", labels: { entries: [] } });
    expect(api.requests[1]!.body).toMatchObject({ output: "placeholders", labels: table1 });
    for (const r of api.requests) expect(r.headers["idempotency-key"]).toBeUndefined();
    expect((b.structuredContent as any).placeholder_text).toBe(second.placeholder_text);
  });

  it("a different id gets its own table", async () => {
    api = mockApi([{ body: first }, { body: first }]);
    const { client } = await connect();
    await protect(client, { text: "Marta Silva asked for a refund.", conversation: "chat-1" });
    await protect(client, { text: "Marta Silva asked for a refund.", conversation: "chat-2" });
    expect(api.requests[1]!.body).toMatchObject({ labels: { entries: [] } });
  });

  it("never puts the table or a real value in the result or the tool descriptions", async () => {
    api = mockApi([{ body: first }]);
    const { client } = await connect();
    const res = await protect(client, { text: "Marta Silva asked for a refund.", conversation: "chat-1" });
    expect(JSON.stringify(res)).not.toContain("Marta");
    expect(JSON.stringify(res)).not.toContain("labels");
    const tools = (await client.listTools()).tools;
    expect(JSON.stringify(tools)).not.toContain("Marta");
  });

  it("calls without conversation are unchanged: no labels, an Idempotency-Key as before", async () => {
    api = mockApi([{ body: { ...first, labels: undefined } }]);
    const { client } = await connect();
    const res = await protect(client, { text: "Marta Silva asked for a refund." });
    expect(res.isError).toBeFalsy();
    expect(api.requests[0]!.body).not.toHaveProperty("labels");
    expect(api.requests[0]!.headers["idempotency-key"]).toBeTruthy();
  });

  it("refuses conversation with output replace, naming the id only", async () => {
    api = mockApi([{ body: first }]);
    const { client } = await connect();
    const res = await protect(client, { text: "x y", output: "replace", conversation: "chat-1" });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toContain("chat-1");
    expect(api.requests).toHaveLength(0);
  });

  it("keeps the old table when the call fails, and the error names the id only", async () => {
    api = mockApi([{ body: first }, { status: 503, body: { error: { code: "service_unavailable", message: "down" } } }, { body: second }]);
    const { client } = await connect();
    await protect(client, { text: "Marta Silva asked for a refund.", conversation: "chat-1" });
    const bad = await protect(client, { text: "Marta again.", conversation: "chat-1" });
    expect(bad.isError).toBe(true);
    expect(JSON.stringify(bad)).not.toContain("Marta Silva");
    await protect(client, { text: "Marta called again. Rui Costa answered.", conversation: "chat-1" });
    expect(api.requests[2]!.body).toMatchObject({ labels: table1 });
  });

  it("rejects an id with odd characters", async () => {
    api = mockApi([{ body: first }]);
    const { client } = await connect();
    const res = await protect(client, { text: "x", conversation: "a b/../c" }).catch((e: unknown) => e);
    expect((res as { isError?: boolean }).isError ?? true).toBe(true);
    expect(api.requests).toHaveLength(0);
  });

  it("splits a long text and threads the table through the parts in order", async () => {
    const long = ("Marta Silva wrote a line.\n").repeat(1700); // about 44,000 characters
    expect(splitForLabels(long).join("")).toBe(long);
    const parts = splitForLabels(long).length;
    expect(parts).toBeGreaterThan(2);
    const answers = Array.from({ length: parts }, (_, i) => ({
      request_id: `req_${i + 1}`,
      model: "protect-v1",
      detections: [],
      usage,
      placeholder_text: `[PERSON_1] part ${i + 1}\n`,
      placeholders: [ph("[PERSON_1]", "Marta Silva")],
      labels: { language: "en", entries: [...table1.entries, ...(i % 2 ? [{ placeholder: "[PERSON_1]", text: `v${i}` }] : [])] },
    }));
    api = mockApi(answers.map((body) => ({ body })));
    const { client } = await connect();
    const res = await protect(client, { text: long, conversation: "big" });
    expect(res.isError).toBeFalsy();
    expect(api.requests).toHaveLength(parts);
    expect((api.requests[0]!.body as any).labels).toEqual({ entries: [] });
    for (let i = 1; i < parts; i++) expect((api.requests[i]!.body as any).labels).toEqual(answers[i - 1]!.labels);
    const sc = res.structuredContent as any;
    expect(sc.request_ids).toHaveLength(parts);
    expect(sc.usage.characters).toBe(10 * parts);
    expect(sc.placeholder_count).toBe(1);
  });
});

describe("conversation: robustness", () => {
  it("accepts a returned table without entries as an empty table", async () => {
    api = mockApi([{ body: { ...first, labels: { language: "en" } } }, { body: first }]);
    const { client } = await connect();
    const a = await protect(client, { text: "Marta Silva asked for a refund.", conversation: "c" });
    expect(a.isError).toBeFalsy();
    await protect(client, { text: "again", conversation: "c" });
    expect(api.requests[1]!.body).toMatchObject({ labels: { language: "en", entries: [] } });
  });

  it("an API error with a table in the request shows none of the table or text", async () => {
    api = mockApi([{ body: first }, { status: 400, body: { error: { code: "invalid_request", message: "labels are invalid" } } }]);
    const { client } = await connect();
    await protect(client, { text: "Marta Silva asked for a refund.", conversation: "c" });
    const bad = await protect(client, { text: "Rui Costa again", conversation: "c" });
    expect(bad.isError).toBe(true);
    const s = JSON.stringify(bad);
    for (const v of ["Marta", "Silva", "Rui", "Costa", "person.name"]) expect(s).not.toContain(v);
  });

  it("a connection failure shows none of the table or text", async () => {
    api = mockApi([{ body: first }, { network: "dropped" }]);
    const { client } = await connect();
    await protect(client, { text: "Marta Silva asked for a refund.", conversation: "c" });
    const bad = await protect(client, { text: "Rui Costa again", conversation: "c" });
    expect(bad.isError).toBe(true);
    for (const v of ["Marta", "Rui"]) expect(JSON.stringify(bad)).not.toContain(v);
  });

  it("two concurrent calls on one conversation: the second sees the first's table", async () => {
    api = mockApi([{ body: first }, { body: second }]);
    const { client } = await connect();
    const [a, b] = await Promise.all([
      protect(client, { text: "Marta Silva asked for a refund.", conversation: "c" }),
      protect(client, { text: "Marta called again. Rui Costa answered.", conversation: "c" }),
    ]);
    expect(a.isError).toBeFalsy();
    expect(b.isError).toBeFalsy();
    expect(api.requests[0]!.body).toMatchObject({ labels: { entries: [] } });
    expect(api.requests[1]!.body).toMatchObject({ labels: table1 });
  });

  it.each([408, 503, 429])("never retries a labels call (status %i)", async (status) => {
    api = mockApi([{ status, headers: { "retry-after": "0" }, body: { error: { code: "service_unavailable", message: "x" } } }, { body: first }]);
    const { client } = await connect();
    const res = await protect(client, { text: "Marta Silva asked for a refund.", conversation: "c" });
    expect(res.isError).toBe(true);
    expect(api.requests).toHaveLength(1);
  });
});

describe("conversation: protect_file", () => {
  it("masks a file with the conversation's table", async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "conv-"));
    try {
      await fsp.writeFile(path.join(dir, "a.txt"), "Marta Silva asked for a refund.");
      api = mockApi([{ body: first }, { body: second }]);
      const { client } = await connect({}, { roots: [dir] });
      await protect(client, { text: "Marta Silva asked for a refund.", conversation: "chat-1" });
      const res = await client.callTool({ name: "protect_file", arguments: { path: path.join(dir, "a.txt"), conversation: "chat-1" } });
      expect(res.isError).toBeFalsy();
      expect(api.requests[1]!.body).toMatchObject({ labels: table1 });
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("conversation: restore_text", () => {
  it("restores from the table: first entry of each placeholder, unknown placeholders stay", async () => {
    api = mockApi([{ body: first }, { body: second }]);
    const { client } = await connect();
    await protect(client, { text: "Marta Silva asked for a refund.", conversation: "chat-1" });
    await protect(client, { text: "Marta called again. Rui Costa answered.", conversation: "chat-1" });
    const res = await client.callTool({
      name: "restore_text",
      arguments: { text: "Thanks [PERSON_1] and [PERSON_2]. Not [PERSON_9].", conversation: "chat-1" },
    });
    expect(res.structuredContent).toEqual({
      restored_text: "Thanks Marta Silva and Rui Costa. Not [PERSON_9].",
      restored_count: 2,
      not_found_count: 1,
    });
  });

  it("names the id when the conversation is unknown", async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: "restore_text", arguments: { text: "[PERSON_1]", conversation: "nope" } });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toContain("nope");
    expect(JSON.stringify(res)).toContain("conversation_not_found");
  });

  it("needs exactly one of map_id and conversation", async () => {
    const { client } = await connect();
    for (const args of [{ text: "x" }, { text: "x", map_id: "map_a", conversation: "c" }]) {
      const res = await client.callTool({ name: "restore_text", arguments: args });
      expect(res.isError).toBe(true);
      expect(JSON.stringify(res)).toContain("invalid_arguments");
    }
  });

  it("still restores by map_id as before", async () => {
    api = mockApi([{ body: first }]);
    const { client } = await connect();
    const p = await protect(client, { text: "Marta Silva asked for a refund." });
    const map_id = (p.structuredContent as any).map_id;
    const res = await client.callTool({ name: "restore_text", arguments: { text: "[PERSON_1] ok", map_id } });
    expect((res.structuredContent as any).restored_text).toBe("Marta Silva ok");
  });
});

describe("ConversationStore", () => {
  const t = (n: number) => ({ entries: [{ placeholder: "[A_1]", text: `v${n}` }] });

  it("drops the least recently used conversation past the cap", () => {
    expect(MAX_CONVERSATIONS).toBe(200);
    const s = new ConversationStore(() => 0, 3);
    s.set("a", t(1));
    s.set("b", t(2));
    s.set("c", t(3));
    s.get("a"); // a is now the most recent
    s.set("d", t(4));
    expect(s.get("b")).toBeUndefined();
    expect(s.get("a")).toBeDefined();
    expect(s.get("c")).toBeDefined();
    expect(s.get("d")).toBeDefined();
    expect(s.size).toBe(3);
  });

  it("holds 200 and drops the oldest on the 201st", () => {
    const s = new ConversationStore(() => 0);
    for (let i = 0; i <= 200; i++) s.set(`c${i}`, t(i));
    expect(s.size).toBe(200);
    expect(s.get("c0")).toBeUndefined();
    expect(s.get("c1")).toBeDefined();
  });

  it("drops a conversation after 2 hours without use; use renews it", () => {
    let now = 0;
    const s = new ConversationStore(() => now);
    s.set("a", t(1));
    s.set("b", t(2));
    now = CONVERSATION_TTL_MS - 1;
    expect(s.get("a")).toBeDefined();
    now = CONVERSATION_TTL_MS + 5;
    expect(s.get("b")).toBeUndefined();
    expect(s.get("a")).toBeDefined();
    now = CONVERSATION_TTL_MS * 3;
    expect(s.get("a")).toBeUndefined();
  });

  it("never shows its tables when serialised", () => {
    const s = new ConversationStore();
    s.set("a", t(1));
    expect(JSON.stringify(s)).toBe('{"conversations":1}');
  });

  it("runs calls on one id one after another", async () => {
    const s = new ConversationStore();
    const log: string[] = [];
    const slow = s.run("a", async () => {
      await new Promise((r) => setTimeout(r, 20));
      log.push("1");
    });
    const fast = s.run("a", async () => void log.push("2"));
    await Promise.all([slow, fast]);
    expect(log).toEqual(["1", "2"]);
  });

  it("evicts through the server too: an evicted conversation restores nothing", async () => {
    api = mockApi([{ body: first }]);
    const { client } = await connect({ conversations: new ConversationStore(Date.now, 1) });
    await protect(client, { text: "x", conversation: "one" });
    await protect(client, { text: "x", conversation: "two" });
    const res = await client.callTool({ name: "restore_text", arguments: { text: "[PERSON_1]", conversation: "one" } });
    expect(res.isError).toBe(true);
  });
});

describe("conversation: labels not available", () => {
  it("fails loudly instead of ignoring conversation", async () => {
    const { createServer } = await import("../src/server.js");
    const { registerProtectText } = await import("../src/tools/protect-text.js");
    const { MapStore } = await import("../src/map-store.js");
    const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
    void createServer;
    const server = new McpServer({ name: "t", version: "0" });
    registerProtectText(server, new MapStore(), () => {
      throw new Error("must not be called");
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "c", version: "0" });
    await Promise.all([server.connect(st), client.connect(ct)]);
    await client.listTools();
    const res = await client.callTool({ name: "protect_text", arguments: { text: "x", conversation: "c1" } });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toContain("conversation_unavailable");
  });
});
