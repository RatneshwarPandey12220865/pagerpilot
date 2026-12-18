import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { env, safeEqual } from "@pagerpilot/core";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { SERVERS } from "./servers";

/**
 * MCP gateway: every server is reachable at /<name>/mcp over Streamable HTTP,
 * stateless (a fresh server + transport per request), behind a bearer token.
 */
function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 1_000_000) throw new Error("body too large");
    chunks.push(chunk as Buffer);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/health") return json(res, 200, { ok: true, servers: Object.keys(SERVERS) });

  const name = /^\/([a-z]+)\/mcp$/.exec(url.pathname)?.[1];
  const factory = name ? SERVERS[name] : undefined;
  if (!factory) return json(res, 404, { error: "unknown MCP server" });

  if (!safeEqual(req.headers.authorization ?? "", `Bearer ${env.MCP_TOKEN}`)) return json(res, 401, { error: "unauthorized" });
  if (req.method !== "POST") {
    // Stateless mode: no server-initiated streams or sessions to resume/delete.
    return json(res, 405, { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
  }

  try {
    const body = await readBody(req);
    const mcp = factory();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void mcp.close();
    });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (err) {
    if (!res.headersSent) json(res, 500, { jsonrpc: "2.0", error: { code: -32603, message: err instanceof Error ? err.message : "Internal error" }, id: null });
  }
});

// No host: Node binds dual-stack (::), so both localhost/::1 and 127.0.0.1 reach it.
server.listen(env.MCP_PORT, () => {
  console.log(`MCP gateway on :${env.MCP_PORT} -> ${Object.keys(SERVERS).map((n) => `/${n}/mcp`).join(", ")}`);
});

for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => server.close(() => process.exit(0)));
