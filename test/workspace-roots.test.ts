import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ListRootsRequestSchema, type JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { createServer } from "../src/server.js";
import { ToolError } from "../src/tool-result.js";
import { getWorkspaceRoots } from "../src/workspace.js";

type Roots = { roots: { uri: string; name?: string }[] };

interface Linked {
  server: Server;
  sentMethods: string[];
  close: () => Promise<void>;
}

/**
 * Links a real MCP Client to createServer(). With `handler`, the client declares the roots
 * capability and answers roots/list with it; without, it declares no roots capability at all.
 */
async function link(handler?: () => Roots | Promise<Roots>): Promise<Linked> {
  const mcp = createServer();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const sentMethods: string[] = [];
  const send = serverTransport.send.bind(serverTransport);
  serverTransport.send = (async (message: JSONRPCMessage, options?: Parameters<typeof send>[1]) => {
    if ("method" in message) sentMethods.push(message.method);
    return send(message, options);
  }) as typeof serverTransport.send;
  const client = new Client(
    { name: "roots-client", version: "0.0.0" },
    { capabilities: handler ? { roots: { listChanged: true } } : {} },
  );
  if (handler) client.setRequestHandler(ListRootsRequestSchema, async () => handler());
  await Promise.all([mcp.connect(serverTransport), client.connect(clientTransport)]);
  return { server: mcp.server, sentMethods, close: () => client.close() };
}

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof ToolError) return err.code;
    throw err;
  }
  throw new Error("expected a ToolError, got success");
}

const uri = (p: string) => pathToFileURL(p).href;

let base: string;
let linked: Linked | undefined;

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "opm-roots-")));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await linked?.close();
  linked = undefined;
  fs.rmSync(base, { recursive: true, force: true });
});

describe("getWorkspaceRoots over MCP", () => {
  // 13
  it("returns both roots a roots-capable client lists, with real paths", async () => {
    const a = path.join(base, "a");
    const b = path.join(base, "b");
    fs.mkdirSync(a);
    fs.mkdirSync(b);
    const alias = path.join(base, "alias-b");
    if (process.platform !== "win32") fs.symlinkSync(b, alias);
    const bGiven = process.platform !== "win32" ? alias : b;
    linked = await link(() => ({ roots: [{ uri: uri(a), name: "A" }, { uri: uri(bGiven) }] }));
    expect(await getWorkspaceRoots(linked.server)).toEqual([
      { given: a, real: a },
      { given: bGiven, real: b },
    ]);
    expect(linked.sentMethods).toContain("roots/list");
  });

  // 14
  it("no roots capability → no_roots, and no roots/list request is sent", async () => {
    linked = await link();
    const listRoots = vi.spyOn(linked.server, "listRoots");
    expect(await codeOf(getWorkspaceRoots(linked.server))).toBe("no_roots");
    expect(listRoots).not.toHaveBeenCalled();
    expect(linked.sentMethods).not.toContain("roots/list");
  });

  // 15
  it("empty roots list → no_roots", async () => {
    linked = await link(() => ({ roots: [] }));
    expect(await codeOf(getWorkspaceRoots(linked.server))).toBe("no_roots");
  });

  it("only missing or unusable roots → no_roots", async () => {
    linked = await link(() => ({
      roots: [
        { uri: uri(path.join(base, "does-not-exist")) },
        { uri: "file://otherhost/work" },
        { uri: "file:///a%2Fb" },
      ],
    }));
    expect(await codeOf(getWorkspaceRoots(linked.server))).toBe("no_roots");
  });

  it("a non-file: URI makes the result invalid (SDK schema) → roots_unavailable", async () => {
    linked = await link(() => ({ roots: [{ uri: "https://example.com/work" }, { uri: uri(base) }] }));
    expect(await codeOf(getWorkspaceRoots(linked.server))).toBe("roots_unavailable");
  });

  it("drops unusable roots and duplicates but keeps the usable one", async () => {
    linked = await link(() => ({
      roots: [{ uri: "file://otherhost/work" }, { uri: uri(base) }, { uri: uri(base) }],
    }));
    expect(await getWorkspaceRoots(linked.server)).toEqual([{ given: base, real: base }]);
  });

  // 16
  it("a handler that never answers → roots_unavailable within the timeout", async () => {
    linked = await link(() => new Promise<Roots>(() => undefined));
    const started = Date.now();
    expect(await codeOf(getWorkspaceRoots(linked.server, { timeoutMs: 100 }))).toBe("roots_unavailable");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("a handler that throws → roots_unavailable", async () => {
    linked = await link(() => {
      throw new Error("client broke");
    });
    expect(await codeOf(getWorkspaceRoots(linked.server))).toBe("roots_unavailable");
  });

  // 17
  it("roots that change between calls are picked up (no cache)", async () => {
    const a = path.join(base, "a");
    const b = path.join(base, "b");
    fs.mkdirSync(a);
    fs.mkdirSync(b);
    let current = a;
    linked = await link(() => ({ roots: [{ uri: uri(current) }] }));
    expect(await getWorkspaceRoots(linked.server)).toEqual([{ given: a, real: a }]);
    current = b;
    expect(await getWorkspaceRoots(linked.server)).toEqual([{ given: b, real: b }]);
    expect(linked.sentMethods.filter((m) => m === "roots/list")).toHaveLength(2);
  });
});
