import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { env } from "@pagerpilot/core";

export interface ToolRef {
  server: string;
  tool: Tool;
}

/** Connections to the MCP gateway's servers for one investigation or remediation. */
export class McpHub {
  private clients = new Map<string, Client>();
  readonly tools = new Map<string, ToolRef>();
  readonly unavailable: { server: string; error: string }[] = [];

  static async connect(servers: string[]): Promise<McpHub> {
    const hub = new McpHub();
    await Promise.all(
      servers.map(async (server) => {
        const client = new Client({ name: "pagerpilot-worker", version: "0.1.0" });
        try {
          const transport = new StreamableHTTPClientTransport(new URL(`${env.MCP_URL}/${server}/mcp`), {
            requestInit: { headers: { Authorization: `Bearer ${env.MCP_TOKEN}` } },
          });
          await client.connect(transport);
          const { tools } = await client.listTools();
          hub.clients.set(server, client);
          for (const tool of tools) hub.tools.set(tool.name, { server, tool });
        } catch (err) {
          hub.unavailable.push({ server, error: err instanceof Error ? err.message : String(err) });
        }
      }),
    );
    return hub;
  }

  /** Only tools that declare themselves read-only are offered to the investigating agent. */
  readOnlyTools(): ToolRef[] {
    return [...this.tools.values()].filter((t) => t.tool.annotations?.readOnlyHint === true);
  }

  async call(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    const ref = this.tools.get(name);
    const client = ref && this.clients.get(ref.server);
    if (!ref || !client) return { text: `Unknown tool ${name}`, isError: true };
    const res = await client.callTool({ name, arguments: args });
    const parts = (Array.isArray(res.content) ? res.content : []) as { type: string; text?: string }[];
    return { text: parts.map((p) => (p.type === "text" ? (p.text ?? "") : `[${p.type} content]`)).join("\n"), isError: Boolean(res.isError) };
  }

  async close() {
    await Promise.allSettled([...this.clients.values()].map((c) => c.close()));
  }
}
