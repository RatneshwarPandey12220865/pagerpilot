import { fmt } from "./util";

/**
 * Log summarization. Thousands of raw lines would blow the model's context and
 * bury the signal, so lines are reduced to templates (variable parts masked),
 * grouped, counted and ranked with errors first. The model gets one sample per
 * template plus counts and first/last-seen times.
 */
export interface LogEntry {
  ts: number; // ms
  line: string;
}

export interface LogTemplate {
  template: string;
  level: string;
  count: number;
  firstSeen: number;
  lastSeen: number;
  sample: string;
}

const LEVEL_RANK: Record<string, number> = { fatal: 0, error: 1, warn: 2, info: 3, debug: 4, unknown: 5 };

export function maskVariables(s: string): string {
  return s
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>")
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?Z?/g, "<ts>")
    .replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, "<ip>")
    .replace(/\b0x[0-9a-f]+\b/gi, "<hex>")
    .replace(/\b[0-9a-f]{12,}\b/gi, "<hex>")
    .replace(/\b\d+(\.\d+)?(ms|s|kb|mb|gb|%)?\b/gi, "<n>")
    .replace(/\s+/g, " ")
    .trim();
}

function levelOf(raw: unknown, line: string): string {
  if (typeof raw === "number") return raw >= 60 ? "fatal" : raw >= 50 ? "error" : raw >= 40 ? "warn" : raw >= 30 ? "info" : "debug"; // pino numeric levels
  const s = String(raw ?? "").toLowerCase();
  if (s) return s.startsWith("warn") ? "warn" : s.startsWith("err") ? "error" : s.startsWith("crit") || s === "fatal" ? "fatal" : s in LEVEL_RANK ? s : "info";
  const m = /\b(FATAL|ERROR|WARN(?:ING)?|INFO|DEBUG)\b/i.exec(line);
  return m ? levelOf(m[1], "") : "unknown";
}

/** JSON logs: template from level + message + error, ignoring volatile fields like ids and durations. */
export function templateOf(line: string): { template: string; level: string } {
  const trimmed = line.trim();
  if (trimmed.startsWith("{")) {
    try {
      const j = JSON.parse(trimmed) as Record<string, unknown>;
      const level = levelOf(j.level ?? j.severity ?? j.lvl, "");
      const msg = String(j.msg ?? j.message ?? "");
      const err = j.err as { type?: string; message?: string } | string | undefined;
      const errText = typeof err === "string" ? err : err ? `${err.type ?? "Error"}: ${err.message ?? ""}` : "";
      const route = j.route ?? j.path ?? j.url;
      return { level, template: maskVariables([msg, errText, route ? `route=${String(route)}` : ""].filter(Boolean).join(" | ")) };
    } catch {
      /* not JSON after all */
    }
  }
  return { level: levelOf(undefined, trimmed), template: maskVariables(trimmed).slice(0, 300) };
}

export function summarizeLogs(entries: LogEntry[], maxTemplates = 15) {
  const groups = new Map<string, LogTemplate>();
  const byLevel: Record<string, number> = {};
  for (const e of entries) {
    const { template, level } = templateOf(e.line);
    byLevel[level] = (byLevel[level] ?? 0) + 1;
    const key = `${level}|${template}`;
    const g = groups.get(key);
    if (g) {
      g.count++;
      g.firstSeen = Math.min(g.firstSeen, e.ts);
      g.lastSeen = Math.max(g.lastSeen, e.ts);
    } else {
      groups.set(key, { template, level, count: 1, firstSeen: e.ts, lastSeen: e.ts, sample: e.line.slice(0, 500) });
    }
  }
  const templates = [...groups.values()]
    .sort((a, b) => (LEVEL_RANK[a.level] ?? 9) - (LEVEL_RANK[b.level] ?? 9) || b.count - a.count)
    .slice(0, maxTemplates);
  return { total: entries.length, distinctTemplates: groups.size, byLevel, templates };
}

export function renderLogSummary(s: ReturnType<typeof summarizeLogs>): string {
  if (!s.total) return "No log lines matched.";
  const t = (ms: number) => new Date(ms).toISOString().slice(11, 19);
  const lines = [
    `${s.total} lines, ${s.distinctTemplates} distinct patterns. By level: ${Object.entries(s.byLevel)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ")}`,
    "",
    ...s.templates.map((g) => `[${g.level}] x${g.count} (${t(g.firstSeen)}–${t(g.lastSeen)} UTC) ${g.template}\n    e.g. ${g.sample}`),
  ];
  return lines.join("\n");
}

/** Prometheus range results: describe each series instead of dumping every sample. */
export function summarizeSeries(values: [number, string][], points = 12) {
  const nums = values.map(([t, v]) => [t, Number(v)] as const).filter(([, v]) => Number.isFinite(v));
  if (!nums.length) return null;
  const vs = nums.map(([, v]) => v);
  const min = Math.min(...vs);
  const max = Math.max(...vs);
  const avg = vs.reduce((a, b) => a + b, 0) / vs.length;
  const first = vs[0]!;
  const last = vs[vs.length - 1]!;
  const span = max - min || Math.abs(avg) || 1;
  const change = (last - first) / span;
  const trend = change > 0.25 ? "rising" : change < -0.25 ? "falling" : "flat";
  const stride = Math.max(1, Math.ceil(nums.length / points));
  const spark = nums.filter((_, i) => i % stride === 0).map(([, v]) => v);
  // When did it change most? Useful for lining a spike up with a deploy.
  let jumpAt = nums[0]![0];
  let jump = 0;
  for (let i = 1; i < nums.length; i++) {
    const d = Math.abs(nums[i]![1] - nums[i - 1]![1]);
    if (d > jump) {
      jump = d;
      jumpAt = nums[i]![0];
    }
  }
  return { min, max, avg, first, last, trend, spark, biggestChangeAt: jumpAt };
}

export function renderSeries(labels: Record<string, string>, s: NonNullable<ReturnType<typeof summarizeSeries>>): string {
  const name = Object.entries(labels)
    .map(([k, v]) => `${k}="${v}"`)
    .join(", ");
  return `{${name}} last=${fmt(s.last)} min=${fmt(s.min)} max=${fmt(s.max)} avg=${fmt(s.avg)} trend=${s.trend} biggest_change_at=${new Date(
    s.biggestChangeAt * 1000,
  ).toISOString()}\n    samples: ${s.spark.map(fmt).join(" ")}`;
}
