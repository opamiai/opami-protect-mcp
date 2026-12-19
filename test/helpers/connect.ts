import { pathToFileURL } from "node:url";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { OpamiProtect } from "opami-protect";
import { createLabelClient } from "../../src/labels-transport.js";
import { createServer, type ServerDeps } from "../../src/server.js";

/** Links an MCP Client to createServer(deps) over an in-memory pair. */
export async function connect(
  deps: ServerDeps = {},
  opts: { client?: "injected" | "env"; roots?: string[] } = {},
): Promise<{ client: Client; close: () => Promise<void> }> {
  // client: "env" builds the server without an injected client, so it uses the real lazyClient.
  const server =
    opts.client === "env"
      ? createServer(deps)
      : createServer({ getClient: ((sdk) => () => sdk)(new OpamiProtect({ apiKey: "opk_test" })),
        getLabelClient: (channel) => createLabelClient(channel, "opk_test"),
        ...deps });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const roots = opts.roots;
  const client = new Client(
    { name: "test-client", version: "0.0.0" },
    roots ? { capabilities: { roots: { listChanged: true } } } : undefined,
  );
  if (roots) {
    client.setRequestHandler(ListRootsRequestSchema, () => ({
      roots: roots.map((dir) => ({ uri: pathToFileURL(dir).href })),
    }));
  }
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  // Real clients list tools first; this caches output schemas so callTool validates structuredContent.
  await client.listTools();
  return { client, close: () => client.close() };
}
