import { afterEach, describe, expect, it } from "vitest";
import { detectPiiOutput } from "../src/tools/detect-pii.js";
import { connect } from "./helpers/connect.js";
import { mockApi } from "./helpers/mock-api.js";

const TEXT = "👋🏽 Olá José, mail jose@exemplo.pt".normalize("NFC");
const body = {
  request_id: "req_det_1",
  model: "protect-v1",
  detections: [
    { text: "José", type: "person.name.first", start: 7, end: 11, entity_id: "e1", score: 0.9731 },
    { text: "jose@exemplo.pt", type: "contact.email", start: 18, end: 33, entity_id: "e2" },
  ],
  model_ms: 12,
  usage: { characters: 33, cost_eur: "0.00003300" },
};

let api: ReturnType<typeof mockApi> | undefined;
afterEach(() => api?.restore());

async function call(args: Record<string, unknown> = { text: TEXT }) {
  const { client } = await connect();
  const res = await client.callTool({ name: "detect_pii", arguments: args });
  return { client, res };
}

describe("detect_pii", () => {
  it("makes one POST /v1/detect with output detections and no exclude key", async () => {
    api = mockApi([{ body }]);
    await call();
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]!.method).toBe("POST");
    expect(api.requests[0]!.url).toMatch(/\/v1\/detect$/);
    const b = api.requests[0]!.body as Record<string, unknown>;
    expect(b).toMatchObject({ model: "protect-v1", output: "detections", text: TEXT });
    expect("exclude" in b).toBe(false);
  });

  it("passes exclude through unchanged (order and duplicates kept)", async () => {
    api = mockApi([{ body }]);
    const exclude = ["contact.email", "person", "contact.email"];
    await call({ text: TEXT, exclude });
    expect(api.requests).toHaveLength(1);
    const b = api.requests[0]!.body as any;
    expect(b.exclude).toEqual(exclude);
    expect(b.output).toBe("detections");
  });

  it("sends an empty exclude list as []", async () => {
    api = mockApi([{ body }]);
    await call({ text: TEXT, exclude: [] });
    expect((api.requests[0]!.body as any).exclude).toEqual([]);
  });

  it("accepts 50 exclude entries and sends them all", async () => {
    api = mockApi([{ body }]);
    const exclude = Array.from({ length: 50 }, (_, i) => `cat${i}`);
    const { res } = await call({ text: TEXT, exclude });
    expect(res.isError).toBeFalsy();
    expect((api.requests[0]!.body as any).exclude).toEqual(exclude);
  });

  it("refuses 51 exclude entries with zero fetches", async () => {
    api = mockApi([{ body }]);
    const exclude = Array.from({ length: 51 }, (_, i) => `cat${i}`);
    const { res } = await call({ text: TEXT, exclude });
    expect(res.isError).toBe(true);
    const text = (res.content as any)[0].text as string;
    expect(text).toContain("Input validation error");
    expect(text).toContain("exclude");
    expect(api.requests.length).toBe(0);
  });

  it("refuses non-string exclude entries with zero fetches", async () => {
    api = mockApi([{ body }]);
    const { res } = await call({ text: TEXT, exclude: [1] });
    expect(res.isError).toBe(true);
    expect(api.requests.length).toBe(0);
  });

  it("API unknown_category is a typed tool error that does not echo the input", async () => {
    api = mockApi([
      { status: 400, body: { error: { code: "unknown_category", message: "Unknown category: foo" }, request_id: "req_uc" } },
    ]);
    const input = "Ana Silva ana@exemplo.pt";
    const { res } = await call({ text: input, exclude: ["foo"] });
    expect(res.isError).toBe(true);
    const e = JSON.parse((res.content as any)[0].text);
    expect(e.code).toBe("unknown_category");
    expect(e.request_id).toBe("req_uc");
    expect(res.structuredContent).toBeUndefined();
    expect(JSON.stringify(res)).not.toContain(input);
  });

  it("tools/list describes exclude as an array of at most 50 strings", async () => {
    api = mockApi([{ body }]);
    const { client } = await connect();
    const t = (await client.listTools()).tools.find((x) => x.name === "detect_pii")!;
    const ex = (t.inputSchema.properties as any).exclude;
    expect(ex.type).toBe("array");
    expect(ex.maxItems).toBe(50);
    expect(ex.items.type).toBe("string");
    expect(ex.description).toMatch(/at most 50/i);
  });

  it("structuredContent matches the schema and the text content", async () => {
    api = mockApi([{ body }]);
    const { res } = await call();
    const sc = res.structuredContent as any;
    expect(detectPiiOutput.safeParse(sc).success).toBe(true);
    expect(JSON.parse((res.content as any)[0].text)).toEqual(sc);
    expect(sc.usage.cost_eur).toBe("0.00003300");
    expect(sc.request_id).toBe("req_det_1");
  });

  it("returns the SDK's UTF-16 offsets (emoji before a detection)", async () => {
    api = mockApi([{ body }]);
    const { res } = await call();
    const d = (res.structuredContent as any).detections;
    expect(d[0]).toMatchObject({ start: 9, end: 13 });
    expect(d[1]).toMatchObject({ start: 20, end: 35 });
    for (const x of d) expect(TEXT.slice(x.start, x.end)).toBe(x.text);
  });

  it("model_ms is null when the API does not send it", async () => {
    const older: Record<string, unknown> = { ...body };
    delete older.model_ms;
    api = mockApi([{ body: older }]);
    const { res } = await call();
    expect((res.structuredContent as any).model_ms).toBeNull();
  });

  it("each detection has exactly the expected keys, in order", async () => {
    api = mockApi([{ body }]);
    const { res } = await call();
    const d = (res.structuredContent as any).detections;
    expect(d).toHaveLength(2);
    expect(Object.keys(d[0])).toEqual(["text", "type", "start", "end", "entity_id", "score"]);
    expect(d[0]).toEqual({
      text: "José", type: "person.name.first", start: 9, end: 13,
      entity_id: "e1", score: 0.9731,
    });
    expect(Object.keys(d[1])).toEqual(Object.keys(d[0]));
    // No score from the API: the SDK reports 1.
    expect(d[1]).toEqual({
      text: "jose@exemplo.pt", type: "contact.email", start: 20, end: 35,
      entity_id: "e2", score: 1,
    });
    expect((res.structuredContent as any).model_ms).toBe(12);
    expect(d.map((x: any) => x.entity_id)).toEqual(["e1", "e2"]);
  });

  it("usage.characters is 33 and the mock offsets fit the text", async () => {
    api = mockApi([{ body }]);
    const { res } = await call();
    const sc = res.structuredContent as any;
    expect(sc.usage.characters).toBe(33);
    expect(Array.from(TEXT)).toHaveLength(33);
    expect(sc.detections.every((x: any) => !("code_point_start" in x))).toBe(true);
  });

  it("empty detections is not an error", async () => {
    api = mockApi([{ body: { ...body, detections: [] } }]);
    const { res } = await call();
    expect(res.isError).toBeFalsy();
    expect((res.structuredContent as any).detections).toEqual([]);
  });

  it("API 401 is a tool error and a later call succeeds", async () => {
    api = mockApi([
      { status: 401, body: { error: { code: "unauthorized", message: "nope" }, request_id: "req_err" } },
      { body },
    ]);
    const { client, res } = await call();
    expect(res.isError).toBe(true);
    const e = JSON.parse((res.content as any)[0].text);
    expect(e.code).toBe("unauthorized");
    expect(e.request_id).toBe("req_err");
    const next = await client.callTool({ name: "detect_pii", arguments: { text: TEXT } });
    expect(next.isError).toBeFalsy();
  });

  it("tools/list describes detect_pii", async () => {
    api = mockApi([{ body }]);
    const { client } = await connect();
    const t = (await client.listTools()).tools.find((x) => x.name === "detect_pii")!;
    expect(t.inputSchema.required).toEqual(["text"]);
    expect(Object.keys(t.inputSchema.properties!)).toContain("exclude");
    expect(t.outputSchema).toBeDefined();
    expect(t.description).toContain("UTF-16");
    expect(t.description).toContain("JavaScript string");
    expect(t.description).not.toContain("code_point");
    expect(t.description).toMatch(/real value/);
  });
});
