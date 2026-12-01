#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.js";

// Stdout carries MCP only: nothing here writes to it.
async function main(): Promise<void> {
  const server = createServer();
  await server.connect(new StdioServerTransport());
}

main().catch(() => {
  // One line, no text, no key, no error details.
  process.stderr.write("opami-protect-mcp: fatal error during start-up\n");
  process.exit(1);
});
