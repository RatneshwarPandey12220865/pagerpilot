import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { env } from "@pagerpilot/core";
import { z } from "zod";
import { renderLogSummary, summarizeLogs, type LogEntry } from "../summarize";
import { clip, getJson, safe, text } from "../util";

type LokiStreams = { data: { resultType: string; result: { stream: Record<string, string>; values: [string, string][] }[] } };
const READ = { readOnlyHint: true, openWorldHint: true } as const;

export function createLokiServer() {
  const server = new McpServer({ name: "pagerpilot-loki", version: "0.1.0" });

  server.registerTool(
    "loki_query",
    {
      title: "Search logs (summarized)",
      description:
        'Run a LogQL query over the last N minutes, e.g. {service="payments"} |= "error". Results are summarized: lines are grouped into patterns with counts, first/last seen and one sample each, errors first. Ask for narrower queries rather than more lines.',
      inputSchema: {
        query: z.string().min(3).describe("LogQL log query (stream selector plus optional filters)"),
        minutes: z.number().int().min(1).max(1440).default(30),
        limit: z.number().int().min(10).max(5000).default(2000).describe("Max raw lines to fetch before summarizing"),
      },
      annotations: READ,
    },
    safe(async ({ query, minutes, limit }) => {
      const endNs = BigInt(Date.now()) * 1_000_000n;
      const startNs = endNs - BigInt(minutes * 60) * 1_000_000_000n;
      const params = new URLSearchParams({ query, start: String(startNs), end: String(endNs), limit: String(limit), direction: "backward" });
      const r = await getJson<LokiStreams>(`${env.LOKI_URL}/loki/api/v1/query_range?${params}`, {}, 30_000);
      const entries: LogEntry[] = r.data.result.flatMap((s) => s.values.map(([ns, line]) => ({ ts: Number(BigInt(ns) / 1_000_000n), line })));
      const streams = [...new Set(r.data.result.map((s) => JSON.stringify(s.stream)))].slice(0, 5);
      return text(clip(`Streams: ${streams.join(" ") || "none"}\n${renderLogSummary(summarizeLogs(entries))}`));
    }),
  );

  server.registerTool(
    "loki_labels",
    {
      title: "Log labels",
      description: "List log label names, or the values of one label (e.g. which services ship logs).",
      inputSchema: { label: z.string().optional().describe("Label name; omit to list label names") },
      annotations: READ,
    },
    safe(async ({ label }) => {
      const path = label ? `label/${encodeURIComponent(label)}/values` : "labels";
      const r = await getJson<{ data: string[] }>(`${env.LOKI_URL}/loki/api/v1/${path}`);
      return text(r.data.join("\n") || "none");
    }),
  );

  return server;
}
