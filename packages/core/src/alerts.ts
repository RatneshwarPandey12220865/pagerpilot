import { createHash } from "node:crypto";
import type { Severity } from "./db/schema";

/** One alert, whatever system sent it. */
export interface NormalizedAlert {
  source: "alertmanager" | "sentry" | "generic";
  fingerprint: string;
  status: "firing" | "resolved";
  severity: Severity;
  title: string;
  service: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  startsAt: Date;
  endsAt: Date | null;
}

const SEVERITY_ORDER: Severity[] = ["info", "warning", "high", "critical"];

export function toSeverity(raw: string | undefined | null): Severity {
  const s = (raw ?? "").toLowerCase();
  if (["critical", "page", "p1", "fatal", "sev1", "emergency"].includes(s)) return "critical";
  if (["high", "error", "p2", "major", "sev2"].includes(s)) return "high";
  if (["warning", "warn", "p3", "minor", "sev3"].includes(s)) return "warning";
  return "info";
}

export function maxSeverity(a: Severity, b: Severity): Severity {
  return SEVERITY_ORDER.indexOf(a) >= SEVERITY_ORDER.indexOf(b) ? a : b;
}

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 32);
const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const strRecord = (v: unknown): Record<string, string> =>
  v && typeof v === "object" ? Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, str(x)])) : {};

function parseDate(v: unknown): Date | null {
  if (typeof v !== "string" || v.startsWith("0001-")) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Prometheus Alertmanager webhook (version 4). One payload can carry many alerts. */
export function normalizeAlertmanager(payload: unknown): NormalizedAlert[] {
  const p = payload as { alerts?: unknown[]; commonLabels?: unknown };
  if (!Array.isArray(p?.alerts)) throw new Error("Not an Alertmanager payload: missing alerts[]");
  const common = strRecord(p.commonLabels);
  return p.alerts.map((raw) => {
    const a = raw as Record<string, unknown>;
    const labels = { ...common, ...strRecord(a.labels) };
    const annotations = strRecord(a.annotations);
    const service = labels.service ?? labels.job ?? labels.app ?? labels.namespace ?? "unknown";
    const name = labels.alertname ?? "Alert";
    return {
      source: "alertmanager" as const,
      fingerprint: str(a.fingerprint) || hash(JSON.stringify(Object.entries(labels).sort())),
      status: a.status === "resolved" ? "resolved" : "firing",
      severity: toSeverity(labels.severity),
      title: annotations.summary ? `${name}: ${annotations.summary}` : `${name} on ${service}`,
      service,
      labels,
      annotations,
      startsAt: parseDate(a.startsAt) ?? new Date(),
      endsAt: parseDate(a.endsAt),
    };
  });
}

/** Sentry: internal-integration `issue` webhooks and legacy alert-rule webhooks. */
export function normalizeSentry(payload: unknown): NormalizedAlert {
  const p = payload as Record<string, unknown>;
  const data = (p.data ?? {}) as Record<string, unknown>;
  const issue = (data.issue ?? data.event ?? p) as Record<string, unknown>;
  const project = issue.project as Record<string, unknown> | string | undefined;
  const service = str(typeof project === "object" ? project?.slug : project) || str(p.project_name) || str(p.project) || "unknown";
  const id = str(issue.id) || str(p.id);
  if (!id) throw new Error("Not a Sentry payload: missing issue id");
  const resolved = p.action === "resolved" || issue.status === "resolved";
  return {
    source: "sentry",
    fingerprint: `sentry:${id}`,
    status: resolved ? "resolved" : "firing",
    severity: toSeverity(str(issue.level) || str(p.level) || "error"),
    title: str(issue.title) || str(p.message) || "Sentry issue",
    service,
    labels: { project: service, culprit: str(issue.culprit) || str(p.culprit), issue_id: id },
    annotations: { url: str(issue.permalink) || str(issue.web_url) || str(p.url) },
    startsAt: parseDate(issue.firstSeen) ?? new Date(),
    endsAt: resolved ? new Date() : null,
  };
}

/** Anything else: `{ title, service, severity?, status?, fingerprint?, description?, labels? }`. */
export function normalizeGeneric(payload: unknown): NormalizedAlert {
  const p = payload as Record<string, unknown>;
  const title = str(p.title);
  const service = str(p.service);
  if (!title || !service) throw new Error("Generic alerts need `title` and `service`");
  return {
    source: "generic",
    fingerprint: str(p.fingerprint) || hash(`${service}|${title}`),
    status: p.status === "resolved" ? "resolved" : "firing",
    severity: toSeverity(str(p.severity) || "warning"),
    title,
    service,
    labels: strRecord(p.labels),
    annotations: p.description ? { description: str(p.description) } : {},
    startsAt: parseDate(p.startsAt) ?? new Date(),
    endsAt: null,
  };
}

export interface OpenIncidentRef {
  id: string;
  service: string;
  createdAt: Date;
  fingerprints: string[];
}

export type GroupingDecision = { type: "duplicate"; incidentId: string } | { type: "attach"; incidentId: string } | { type: "create" };

/**
 * Noise reduction:
 *  1. The same fingerprint on an open incident is a repeat notification, not news.
 *  2. A new alert on a service with an incident opened in the last `windowMinutes`
 *     is almost always the same fault showing up elsewhere, so it joins that incident.
 *  3. Otherwise it is a new incident.
 */
export function decideGrouping(alert: NormalizedAlert, open: OpenIncidentRef[], now: Date, windowMinutes: number): GroupingDecision {
  const dup = open.find((i) => i.fingerprints.includes(alert.fingerprint));
  if (dup) return { type: "duplicate", incidentId: dup.id };
  const recent = open
    .filter((i) => i.service === alert.service && now.getTime() - i.createdAt.getTime() <= windowMinutes * 60_000)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  if (recent) return { type: "attach", incidentId: recent.id };
  return { type: "create" };
}
