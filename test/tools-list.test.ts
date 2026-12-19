import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connect } from "./helpers/connect.js";

const NAMES = ["detect_pii", "protect_file", "protect_text", "restore_text"];

const INPUTS: Record<string, { props: string[]; required: string[] }> = {
  protect_text: { props: ["text", "exclude", "output", "conversation", "return_map"], required: ["text"] },
  protect_file: { props: ["path", "exclude", "conversation"], required: ["path"] },
  detect_pii: { props: ["text", "exclude"], required: ["text"] },
  restore_text: { props: ["text", "map_id", "conversation"], required: ["text"] },
};

const OUTPUTS: Record<string, { props: string[]; required: string[] }> = {
  protect_text: {
    props: ["output", "placeholder_text", "map_id", "placeholder_count", "placeholders", "replaced_text", "usage", "request_id"],
    required: ["output", "usage", "request_id"],
  },
  protect_file: {
    props: ["placeholder_text", "map_id", "placeholder_count", "usage", "request_id"],
    required: ["placeholder_text", "map_id", "placeholder_count", "usage", "request_id"],
  },
  detect_pii: { props: ["detections", "usage", "request_id"], required: ["detections", "usage", "request_id"] },
  restore_text: {
    props: ["restored_text", "restored_count", "not_found_count"],
    required: ["restored_text", "restored_count", "not_found_count"],
  },
};

describe("tools/list contract", () => {
  const fetchStub = vi.fn();
  beforeEach(() => {
    fetchStub.mockReset();
    vi.stubGlobal("fetch", fetchStub);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("lists exactly the four tools", async () => {
    const { client, close } = await connect();
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toHaveLength(4);
    expect(new Set(names).size).toBe(4);
    expect([...names].sort()).toEqual(NAMES);
    await close();
  });

  it("has no account/key/billing surface and only the tools capability", async () => {
    const { client, close } = await connect();
    for (const t of (await client.listTools()).tools) {
      expect(t.name).not.toMatch(/account|key|billing|usage|balance|credit|quota/i);
    }
    const caps = client.getServerCapabilities();
    expect(caps).toHaveProperty("tools");
    expect(caps).not.toHaveProperty("resources");
    expect(caps).not.toHaveProperty("prompts");
    await close();
  });

  it("has the contracted input schemas", async () => {
    const { client, close } = await connect();
    const tools = (await client.listTools()).tools;
    for (const [name, want] of Object.entries(INPUTS)) {
      const tool = tools.find((t) => t.name === name)!;
      expect(tool.inputSchema.type).toBe("object");
      expect(Object.keys(tool.inputSchema.properties ?? {}).sort()).toEqual([...want.props].sort());
      expect([...(tool.inputSchema.required ?? [])].sort()).toEqual([...want.required].sort());
    }
    await close();
  });

  it("has output schemas that include the contracted fields", async () => {
    const { client, close } = await connect();
    const tools = (await client.listTools()).tools;
    for (const [name, want] of Object.entries(OUTPUTS)) {
      const out = tools.find((t) => t.name === name)!.outputSchema;
      expect(out).toBeDefined();
      expect(out!.type).toBe("object");
      expect(Object.keys(out!.properties ?? {})).toEqual(expect.arrayContaining(want.props));
      expect(out!.required ?? []).toEqual(expect.arrayContaining(want.required));
    }
    await close();
  });

  it("gives each tool a non-empty description", async () => {
    const { client, close } = await connect();
    for (const t of (await client.listTools()).tools) {
      expect(typeof t.description).toBe("string");
      expect(t.description!.trim().length).toBeGreaterThan(0);
    }
    await close();
  });

  it("lists the same four tools with OPAMI_API_KEY unset", async () => {
    vi.stubEnv("OPAMI_API_KEY", "");
    delete process.env["OPAMI_API_KEY"];
    const { client, close } = await connect({}, { client: "env" });
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(NAMES);
    await close();
  });
});
