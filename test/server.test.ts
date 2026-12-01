import { afterEach, describe, expect, it } from "vitest";
import { APIError, OpamiProtectError } from "opami-protect";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.js";
import { ToolError, runTool } from "../src/tool-result.js";

describe("server", () => {
  const prev = process.env["OPAMI_API_KEY"];
  afterEach(() => {
    if (prev === undefined) delete process.env["OPAMI_API_KEY"];
    else process.env["OPAMI_API_KEY"] = prev;
  });

  it("registerTool works on the server and shows in tools/list", async () => {
    const server = createServer();
    server.registerTool("ping", { description: "ping" }, async () => ({
      content: [{ type: "text" as const, text: "pong" }],
    }));
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);
    expect((await client.listTools()).tools.map((t) => t.name)).toContain("ping");
    await client.close();
  });

  it("createServer() without OPAMI_API_KEY does not throw", () => {
    delete process.env["OPAMI_API_KEY"];
    expect(() => createServer()).not.toThrow();
  });
});

describe("runTool", () => {
  const text = (r: { content: unknown }) => JSON.stringify(r);

  it("maps an APIError", async () => {
    const err = new APIError("Bad key", { status: 401, code: "unauthorized", requestId: "req_1" });
    const r = await runTool(() => { throw err; });
    expect(r.isError).toBe(true);
    expect(JSON.parse((r.content[0] as { text: string }).text)).toEqual({
      message: "Bad key", code: "unauthorized", request_id: "req_1",
    });
    expect(text(r)).not.toContain(" at ");
    expect(text(r)).not.toContain(String(err.stack));
  });

  it("renders a ToolError with its code and message, no request_id", async () => {
    const r = await runTool(() => { throw new ToolError("no_roots", "No roots."); });
    expect(r.isError).toBe(true);
    expect(JSON.parse((r.content[0] as { text: string }).text)).toEqual({ message: "No roots.", code: "no_roots" });
    expect(r.structuredContent).toBeUndefined();
  });

  it("maps a plain OpamiProtectError", async () => {
    const err = new OpamiProtectError("Network down");
    const r = await runTool(() => { throw err; });
    expect(r.isError).toBe(true);
    expect(JSON.parse((r.content[0] as { text: string }).text)).toEqual({ message: "Network down" });
    expect(text(r)).not.toContain(String(err.stack));
  });

  it("hides any other error behind a fixed message", async () => {
    const err = new TypeError("secret detail");
    const r = await runTool(() => { throw err; });
    expect(r.isError).toBe(true);
    expect(JSON.parse((r.content[0] as { text: string }).text)).toEqual({
      message: "Internal error in opami-protect-mcp",
    });
    expect(text(r)).not.toContain("secret detail");
    expect(text(r)).not.toContain(String(err.stack));
  });
});
