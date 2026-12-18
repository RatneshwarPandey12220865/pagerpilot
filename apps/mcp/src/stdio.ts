import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { SERVERS } from "./servers";

/**
 * Run one server over stdio, e.g. to use the Prometheus or Loki tools from
 * Claude Code or Claude Desktop:  node dist/stdio.js prometheus
 */
const name = process.argv[2] ?? "";
const factory = SERVERS[name];
if (!factory) {
  console.error(`usage: stdio.js <${Object.keys(SERVERS).join("|")}>`);
  process.exit(1);
}
await factory().connect(new StdioServerTransport());
