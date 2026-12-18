import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { env } from "./config";

/**
 * Optional analytics store for high-volume telemetry: every alert notification
 * and every agent tool call. Postgres keeps the incident record; ClickHouse
 * answers "which tools are slow / failing" and "which services are noisy".
 * Everything here is best effort: no CLICKHOUSE_URL, no-op.
 */
let ch: ClickHouseClient | null = null;
let ready: Promise<void> | null = null;

function client(): ClickHouseClient | null {
  if (!env.CLICKHOUSE_URL) return null;
  ch ??= createClient({ url: env.CLICKHOUSE_URL, username: env.CLICKHOUSE_USER, password: env.CLICKHOUSE_PASSWORD });
  ready ??= (async () => {
    await ch!.command({
      query: `CREATE TABLE IF NOT EXISTS tool_calls (
        at DateTime64(3) DEFAULT now64(3), incident_id String, tool String, ok UInt8, duration_ms UInt32, input_bytes UInt32, output_bytes UInt32
      ) ENGINE = MergeTree ORDER BY (tool, at) TTL toDateTime(at) + INTERVAL 90 DAY`,
    });
    await ch!.command({
      query: `CREATE TABLE IF NOT EXISTS alert_events (
        at DateTime64(3) DEFAULT now64(3), source LowCardinality(String), service LowCardinality(String), fingerprint String, status LowCardinality(String), severity LowCardinality(String), decision LowCardinality(String), incident_id String
      ) ENGINE = MergeTree ORDER BY (service, at) TTL toDateTime(at) + INTERVAL 90 DAY`,
    });
  })();
  return ch;
}

async function insert(table: string, row: Record<string, unknown>) {
  const c = client();
  if (!c) return;
  try {
    await ready;
    await c.insert({ table, values: [row], format: "JSONEachRow" });
  } catch (err) {
    console.warn(`clickhouse insert into ${table} failed:`, err instanceof Error ? err.message : err);
  }
}

export const recordToolCall = (row: { incident_id: string; tool: string; ok: 0 | 1; duration_ms: number; input_bytes: number; output_bytes: number }) => insert("tool_calls", row);

export const recordAlertEvent = (row: { source: string; service: string; fingerprint: string; status: string; severity: string; decision: string; incident_id: string }) =>
  insert("alert_events", row);

export interface ToolStat {
  tool: string;
  calls: string;
  errors: string;
  p50_ms: number;
  p95_ms: number;
}

export async function toolStats(days: number): Promise<ToolStat[] | null> {
  const c = client();
  if (!c) return null;
  await ready;
  const rs = await c.query({
    query: `SELECT tool, count() AS calls, countIf(ok = 0) AS errors, quantile(0.5)(duration_ms) AS p50_ms, quantile(0.95)(duration_ms) AS p95_ms
            FROM tool_calls WHERE at > now() - INTERVAL {days:UInt32} DAY GROUP BY tool ORDER BY calls DESC LIMIT 50`,
    query_params: { days },
    format: "JSONEachRow",
  });
  return rs.json<ToolStat>();
}

export async function noisyServices(days: number): Promise<{ service: string; notifications: string; deduplicated: string }[] | null> {
  const c = client();
  if (!c) return null;
  await ready;
  const rs = await c.query({
    query: `SELECT service, count() AS notifications, countIf(decision = 'duplicate') AS deduplicated
            FROM alert_events WHERE at > now() - INTERVAL {days:UInt32} DAY GROUP BY service ORDER BY notifications DESC LIMIT 20`,
    query_params: { days },
    format: "JSONEachRow",
  });
  return rs.json<{ service: string; notifications: string; deduplicated: string }>();
}
