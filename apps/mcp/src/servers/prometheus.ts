import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { env } from "@pagerpilot/core";
import { z } from "zod";
import { renderSeries, summarizeSeries } from "../summarize";
import { clip, fmt, getJson, safe, text } from "../util";

type PromResponse<T> = { status: string; data: T; error?: string };
type Vector = { resultType: "vector"; result: { metric: Record<string, string>; value: [number, string] }[] };
type Matrix = { resultType: "matrix"; result: { metric: Record<string, string>; values: [number, string][] }[] };

const api = (path: string, params: Record<string, string>) => `${env.PROMETHEUS_URL}/api/v1/${path}?${new URLSearchParams(params)}`;
const READ = { readOnlyHint: true, openWorldHint: true } as const;

export function createPrometheusServer() {
  const server = new McpServer({ name: "pagerpilot-prometheus", version: "0.1.0" });

  server.registerTool(
    "prom_query",
    {
      title: "Prometheus instant query",
      description: "Run a PromQL instant query and return the current value of each series (max 40). Use for 'what is X right now'.",
      inputSchema: { query: z.string().min(1).describe("PromQL expression") },
      annotations: READ,
    },
    safe(async ({ query }) => {
      const r = await getJson<PromResponse<Vector>>(api("query", { query }));
      if (!r.data.result.length) return text("Empty result: no series matched.");
      const rows = r.data.result.slice(0, 40).map((s) => `${JSON.stringify(s.metric)} = ${fmt(Number(s.value[1]))}`);
      return text(`${r.data.result.length} series\n${rows.join("\n")}`);
    }),
  );

  server.registerTool(
    "prom_query_range",
    {
      title: "Prometheus range query",
      description:
        "Run a PromQL range query over the last N minutes. Each series comes back summarized (last/min/max/avg, trend, a downsampled curve and when the biggest jump happened) instead of raw samples. Use to see when a problem started.",
      inputSchema: {
        query: z.string().min(1).describe("PromQL expression"),
        minutes: z.number().int().min(5).max(1440).default(60).describe("Look-back window"),
      },
      annotations: READ,
    },
    safe(async ({ query, minutes }) => {
      const end = Math.floor(Date.now() / 1000);
      const start = end - minutes * 60;
      const step = String(Math.max(15, Math.floor((minutes * 60) / 120)));
      const r = await getJson<PromResponse<Matrix>>(api("query_range", { query, start: String(start), end: String(end), step }));
      if (!r.data.result.length) return text("Empty result: no series matched.");
      const out = r.data.result.slice(0, 12).flatMap((s) => {
        const sum = summarizeSeries(s.values);
        return sum ? [renderSeries(s.metric, sum)] : [];
      });
      const more = r.data.result.length > 12 ? `\n(${r.data.result.length - 12} more series omitted; narrow the query)` : "";
      return text(clip(out.join("\n") + more));
    }),
  );

  server.registerTool(
    "prom_active_alerts",
    {
      title: "Active Prometheus alerts",
      description: "List alerts Prometheus currently considers pending or firing, with labels and annotations.",
      inputSchema: {},
      annotations: READ,
    },
    safe(async () => {
      const r = await getJson<PromResponse<{ alerts: { labels: Record<string, string>; annotations: Record<string, string>; state: string; activeAt: string }[] }>>(
        `${env.PROMETHEUS_URL}/api/v1/alerts`,
      );
      if (!r.data.alerts.length) return text("No pending or firing alerts.");
      return text(r.data.alerts.map((a) => `${a.state} since ${a.activeAt}: ${JSON.stringify(a.labels)} ${a.annotations.summary ?? ""}`).join("\n"));
    }),
  );

  server.registerTool(
    "prom_find_metrics",
    {
      title: "Find metric names",
      description: "Search metric names containing a substring, to discover what is instrumented before writing PromQL.",
      inputSchema: { match: z.string().min(2).describe("Substring, e.g. 'http_request' or 'memory'") },
      annotations: READ,
    },
    safe(async ({ match }) => {
      const r = await getJson<PromResponse<string[]>>(`${env.PROMETHEUS_URL}/api/v1/label/__name__/values`);
      const hits = r.data.filter((n) => n.toLowerCase().includes(match.toLowerCase())).slice(0, 60);
      return text(hits.length ? hits.join("\n") : `No metric names contain "${match}".`);
    }),
  );

  return server;
}
