import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createGithubServer } from "./github";
import { createLokiServer } from "./loki";
import { createPrometheusServer } from "./prometheus";
import { createRuntimeServer } from "./runtime";
import { createSentryServer } from "./sentry";

export const SERVERS: Record<string, () => McpServer> = {
  prometheus: createPrometheusServer,
  loki: createLokiServer,
  github: createGithubServer,
  sentry: createSentryServer,
  runtime: createRuntimeServer,
};
