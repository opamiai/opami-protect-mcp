import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { OpamiProtect } from "opami-protect";
import { MapStore } from "./map-store.js";
import { lazyClient } from "./sdk-client.js";
import { registerDetectPii } from "./tools/detect-pii.js";
import { registerProtectFile } from "./tools/protect-file.js";
import { registerProtectText } from "./tools/protect-text.js";
import { registerRestoreText } from "./tools/restore-text.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  version: string;
};

export interface ServerDeps {
  getClient?: () => OpamiProtect;
  store?: MapStore;
}

export function createServer(deps: ServerDeps = {}): McpServer {
  // Neither builds anything at start-up.
  const getClient = deps.getClient ?? lazyClient();
  const store = deps.store ?? new MapStore();
  const server = new McpServer({ name: "opami-protect-mcp", version: pkg.version });
  // McpServer only advertises tools once one is registered; answer tools/list with an
  // empty list until then. McpServer.registerTool() throws while a tools/list handler is
  // set, so the first registerTool() call removes this placeholder before registering.
  server.server.registerCapabilities({ tools: {} });
  server.server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [] }));
  const register = server.registerTool.bind(server) as (...a: unknown[]) => unknown;
  let placeholder = true;
  server.registerTool = ((...args: unknown[]) => {
    if (placeholder) {
      server.server.removeRequestHandler("tools/list");
      placeholder = false;
    }
    return register(...args);
  }) as typeof server.registerTool;
  registerProtectText(server, store, getClient);
  registerProtectFile(server, store, getClient);
  registerRestoreText(server, store);
  registerDetectPii(server, getClient);
  return server;
}
