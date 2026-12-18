import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  API_PORT: z.coerce.number().default(4300),
  MCP_PORT: z.coerce.number().default(4400),
  WEB_ORIGIN: z.string().default("http://localhost:3300"),
  API_PUBLIC_URL: z.string().default("http://localhost:4300"),
  JWT_SECRET: z.string().min(16).default("dev-only-secret-change-me"),
  /** Shared secret alert sources send as `?token=` or `X-PagerPilot-Token`. */
  INGEST_TOKEN: z.string().min(8).default("dev-ingest-token"),

  DATABASE_URL: z.string().default("postgres://pagerpilot:pagerpilot@127.0.0.1:5434/pagerpilot"),
  REDIS_URL: z.string().default("redis://127.0.0.1:6381"),

  TEMPORAL_ADDRESS: z.string().default("127.0.0.1:7233"),
  TEMPORAL_NAMESPACE: z.string().default("default"),
  TEMPORAL_TASK_QUEUE: z.string().default("pagerpilot"),

  AGENT_MODEL: z.string().default("claude-opus-5-5"),
  AGENT_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).default("high"),
  MAX_AGENT_TURNS: z.coerce.number().int().min(3).max(100).default(30),

  /** MCP gateway (apps/mcp). Servers live at `${MCP_URL}/<name>/mcp`. */
  MCP_URL: z.string().default("http://127.0.0.1:4400"),
  MCP_TOKEN: z.string().min(8).default("dev-mcp-token"),

  PROMETHEUS_URL: z.string().default("http://127.0.0.1:9090"),
  LOKI_URL: z.string().default("http://127.0.0.1:3101"),
  GITHUB_TOKEN: z.string().optional(),
  GITHUB_REPO: z.string().optional(),
  SENTRY_TOKEN: z.string().optional(),
  SENTRY_ORG: z.string().optional(),
  SENTRY_BASE_URL: z.string().default("https://sentry.io"),

  /** Where remediation actions go: the demo services' admin APIs, or a signed webhook to your own automation. */
  RUNTIME_BACKEND: z.enum(["demo", "webhook"]).default("demo"),
  /** JSON map of service name -> base URL, for the demo backend. */
  DEMO_SERVICES: z.string().default('{"checkout":"http://127.0.0.1:5001","payments":"http://127.0.0.1:5002","inventory":"http://127.0.0.1:5003"}'),
  RUNTIME_WEBHOOK_URL: z.string().optional(),
  RUNTIME_WEBHOOK_SECRET: z.string().optional(),

  VOYAGE_API_KEY: z.string().optional(),
  EMBEDDING_MODEL: z.string().default("voyage-3"),

  CLICKHOUSE_URL: z.string().optional(),
  CLICKHOUSE_USER: z.string().default("default"),
  CLICKHOUSE_PASSWORD: z.string().default(""),

  SLACK_BOT_TOKEN: z.string().optional(),
  SLACK_SIGNING_SECRET: z.string().optional(),

  GROUP_WINDOW_MINUTES: z.coerce.number().default(30),
  APPROVAL_TIMEOUT_MINUTES: z.coerce.number().default(30),
  RESOLUTION_TIMEOUT_MINUTES: z.coerce.number().default(120),
});

export type Env = z.infer<typeof EnvSchema>;
export const env: Env = EnvSchema.parse(process.env);
export const isProd = env.NODE_ENV === "production";

export function demoServices(): Record<string, string> {
  try {
    return JSON.parse(env.DEMO_SERVICES) as Record<string, string>;
  } catch {
    return {};
  }
}
