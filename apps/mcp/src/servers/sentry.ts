import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { env } from "@pagerpilot/core";
import { z } from "zod";
import { clip, fail, getJson, safe, text } from "../util";

const READ = { readOnlyHint: true, openWorldHint: true } as const;
const sentry = <T>(path: string) => getJson<T>(`${env.SENTRY_BASE_URL}/api/0${path}`, { headers: { Authorization: `Bearer ${env.SENTRY_TOKEN}` } });
const configured = () => Boolean(env.SENTRY_TOKEN && env.SENTRY_ORG);
const NOT_CONFIGURED = fail("Sentry is not configured (set SENTRY_TOKEN and SENTRY_ORG). Use other evidence.");

interface Issue {
  id: string;
  shortId: string;
  title: string;
  culprit: string;
  level: string;
  count: string;
  userCount: number;
  firstSeen: string;
  lastSeen: string;
  project: { slug: string };
}

export function createSentryServer() {
  const server = new McpServer({ name: "pagerpilot-sentry", version: "0.1.0" });

  server.registerTool(
    "sentry_issues",
    {
      title: "Sentry issues",
      description: "Top Sentry issues by frequency, optionally for one project. New issues whose firstSeen matches the incident start are strong leads.",
      inputSchema: {
        project: z.string().optional().describe("Project slug, usually the service name"),
        query: z.string().default("is:unresolved"),
        period: z.enum(["24h", "14d"]).default("24h"),
      },
      annotations: READ,
    },
    safe(async ({ project, query, period }) => {
      if (!configured()) return NOT_CONFIGURED;
      const q = new URLSearchParams({ query, statsPeriod: period, sort: "freq", limit: "15" });
      const issues = await sentry<Issue[]>(project ? `/projects/${env.SENTRY_ORG}/${project}/issues/?${q}` : `/organizations/${env.SENTRY_ORG}/issues/?${q}`);
      if (!issues.length) return text("No matching issues.");
      return text(issues.map((i) => `${i.id} ${i.shortId} [${i.level}] x${i.count} users=${i.userCount} first=${i.firstSeen} last=${i.lastSeen} ${i.title} @ ${i.culprit}`).join("\n"));
    }),
  );

  server.registerTool(
    "sentry_issue_details",
    {
      title: "Sentry issue details",
      description: "Latest event of an issue: exception, in-app stack frames, release and environment tags.",
      inputSchema: { issue_id: z.string().min(1) },
      annotations: READ,
    },
    safe(async ({ issue_id }) => {
      if (!configured()) return NOT_CONFIGURED;
      const ev = await sentry<{
        dateCreated: string;
        tags: { key: string; value: string }[];
        entries: { type: string; data: { values?: { type: string; value: string; stacktrace?: { frames: { filename: string; function: string; lineNo: number; inApp: boolean; context?: [number, string][] }[] } }[] } }[];
      }>(`/issues/${issue_id}/events/latest/`);
      const exc = ev.entries.find((e) => e.type === "exception")?.data.values ?? [];
      const parts = exc.map((x) => {
        const frames = (x.stacktrace?.frames ?? []).filter((f) => f.inApp).slice(-8).reverse();
        return `${x.type}: ${x.value}\n${frames.map((f) => `  at ${f.function} (${f.filename}:${f.lineNo})`).join("\n")}`;
      });
      const tags = ev.tags.filter((t) => ["release", "environment", "server_name", "transaction"].includes(t.key)).map((t) => `${t.key}=${t.value}`);
      return text(clip(`Latest event ${ev.dateCreated} ${tags.join(" ")}\n${parts.join("\n\n") || "No exception data."}`));
    }),
  );

  return server;
}
