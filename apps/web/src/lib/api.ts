export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4300";

export type Role = "admin" | "responder" | "viewer";
export type Severity = "critical" | "high" | "warning" | "info";

export interface Incident {
  id: string;
  number: number;
  title: string;
  status: string;
  severity: Severity;
  service: string;
  summary: string | null;
  rootCause: string | null;
  confidence: number | null;
  alertCount: number;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  mitigatedAt: string | null;
  resolvedAt: string | null;
  llmInputTokens: number;
  llmOutputTokens: number;
  createdAt: string;
  pendingApprovals?: number;
}

export interface Alert {
  id: string;
  source: string;
  status: "firing" | "resolved";
  severity: Severity;
  title: string;
  service: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  startsAt: string;
  endsAt: string | null;
  occurrences: number;
}

export interface Action {
  id: string;
  kind: "restart_service" | "rollback_deploy" | "scale_service" | "toggle_feature_flag";
  params: Record<string, unknown>;
  rationale: string;
  risk: "low" | "medium" | "high";
  status: string;
  decidedBy: string | null;
  decidedAt: string | null;
  executedAt: string | null;
  result: string | null;
  hypothesisEventId: string | null;
  createdAt: string;
}

export interface IncidentEvent {
  id: string;
  seq: number;
  incidentId: string;
  kind: string;
  actor: string;
  title: string;
  body: string | null;
  data: Record<string, unknown>;
  parentId: string | null;
  at: string;
}

export interface Postmortem {
  markdown: string;
  createdAt: string;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const TOKEN_KEY = "pagerpilot.token";
export const getToken = () => (typeof window === "undefined" ? null : localStorage.getItem(TOKEN_KEY));
export const setToken = (t: string | null) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(init.json);
  }
  const res = await fetch(`${API_URL}${path}`, { ...init, headers, body });
  const data = (await res.json().catch(() => ({}))) as { message?: string };
  if (!res.ok) throw new ApiError(res.status, data.message ?? res.statusText);
  return data as T;
}

export function describeAction(a: Pick<Action, "kind" | "params">): string {
  const s = String(a.params.service ?? "");
  if (a.kind === "restart_service") return `Restart ${s}`;
  if (a.kind === "rollback_deploy") return `Roll back ${s} to the previous version`;
  if (a.kind === "scale_service") return `Scale ${s} to ${String(a.params.replicas)} replicas`;
  return `Turn ${a.params.enabled ? "on" : "off"} flag "${String(a.params.flag)}" on ${s}`;
}
