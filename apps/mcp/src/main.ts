#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadMcpConfig } from "./client";
import { createMcpServer } from "./server";

async function main(): Promise<void> {
  const config = loadMcpConfig();
  const server = createMcpServer(config);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`aidversary-mcp: ${message}\n`);
  process.exit(1);
});
