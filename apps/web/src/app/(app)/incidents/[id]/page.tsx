"use client";

import { ArrowLeft, Check, Hand, OctagonX, X } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { InvestigationGraph } from "@/components/investigation-graph";
import { Markdown } from "@/components/markdown";
import { Timeline } from "@/components/timeline";
import { Button } from "@/components/ui/button";
import { Badge, Card, SeverityBadge, StatusText } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { API_URL, api, describeAction, getToken, type Action, type Alert, type Incident, type IncidentEvent, type Postmortem } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { ago, cn, duration } from "@/lib/utils";

type Detail = { incident: Incident; alerts: Alert[]; actions: Action[]; postmortem: Postmortem | null };
type Tab = "timeline" | "graph" | "postmortem";

const ACTION_TONE: Record<string, "neutral" | "good" | "warn" | "bad" | "info"> = {
  proposed: "warn",
  approved: "info",
  executing: "info",
  succeeded: "good",
  rejected: "neutral",
  expired: "neutral",
  failed: "bad",
  blocked: "bad",
};

/** Live timeline: replay + push over SSE, deduplicated by seq, reconnecting from the last seq seen. */
function useIncidentEvents(id: string, onEvent: (e: IncidentEvent) => void) {
  const [events, setEvents] = useState<IncidentEvent[]>([]);
  const [live, setLive] = useState(false);
  const lastSeq = useRef(0);
  const cb = useRef(onEvent);
  cb.current = onEvent;

  useEffect(() => {
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout>;
    let closed = false;
    const connect = () => {
      source = new EventSource(`${API_URL}/incidents/${id}/stream?token=${encodeURIComponent(getToken() ?? "")}&after=${lastSeq.current}`);
      source.onopen = () => setLive(true);
      source.onmessage = (msg) => {
        const e = JSON.parse(msg.data as string) as IncidentEvent;
        if (e.seq <= lastSeq.current) return;
        lastSeq.current = e.seq;
        setEvents((prev) => [...prev, e]);
        cb.current(e);
      };
      source.onerror = () => {
        setLive(false);
        source?.close();
        if (!closed) retry = setTimeout(connect, 3000);
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      source?.close();
    };
  }, [id]);

  return { events, live };
}

export default function IncidentPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useAuth();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [tab, setTab] = useState<Tab>("timeline");
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(() => api<Detail>(`/incidents/${id}`).then(setDetail).catch((e: Error) => setError(e.message)), [id]);
  useEffect(() => {
    void load();
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [load]);

  // Any timeline event may change incident fields, actions or the postmortem. Refetch, coalescing bursts of agent steps.
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const { events, live } = useIncidentEvents(id, () => {
    clearTimeout(reloadTimer.current);
    reloadTimer.current = setTimeout(() => void load(), 400);
  });

  if (error) return <p className="rounded-md bg-red-500/10 px-4 py-3 text-sm text-red-300">{error}</p>;
  if (!detail) return <p className="text-sm text-ink-500">Loading…</p>;
  const { incident, alerts, actions, postmortem } = detail;
  const open = incident.status !== "resolved";

  const post = async (path: string, json: unknown = {}) => {
    try {
      await api(path, { method: "POST", json });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed");
    }
  };

  return (
    <>
      <Link href="/incidents" className="mb-4 inline-flex items-center gap-1 text-sm text-ink-400 hover:text-ink-100">
        <ArrowLeft className="h-4 w-4" /> Incidents
      </Link>

      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            <span className="font-mono text-ink-500">#{incident.number}</span>
            <SeverityBadge severity={incident.severity} />
            <StatusText status={incident.status} />
            <span className={cn("flex items-center gap-1 text-[11px]", live ? "text-emerald-400" : "text-ink-500")}>
              <span className={cn("h-1.5 w-1.5 rounded-full", live ? "bg-emerald-400" : "bg-ink-600")} /> {live ? "live" : "reconnecting"}
            </span>
          </div>
          <h1 className="mt-2 text-xl font-semibold text-ink-100">{incident.title}</h1>
          <p className="mt-1 text-sm text-ink-400">
            <span className="font-mono">{incident.service}</span> · opened {ago(incident.createdAt, now)}
            {incident.resolvedAt && ` · resolved in ${duration(Math.round((Date.parse(incident.resolvedAt) - Date.parse(incident.createdAt)) / 1000))}`}
            {incident.acknowledgedBy && ` · acked by ${incident.acknowledgedBy}`}
          </p>
        </div>
        {open && can("responder") && (
          <div className="flex flex-wrap gap-2">
            {!incident.acknowledgedAt && (
              <Button variant="secondary" size="sm" onClick={() => void post(`/incidents/${id}/ack`)}>
                <Hand className="h-4 w-4" /> Acknowledge
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => confirm("Stop the agent on this incident? Engineers take over.") && void post(`/incidents/${id}/halt`)}>
              <OctagonX className="h-4 w-4" /> Halt agent
            </Button>
            <Button variant="approve" size="sm" onClick={() => void post(`/incidents/${id}/resolve`)}>
              <Check className="h-4 w-4" /> Resolve
            </Button>
          </div>
        )}
      </div>

      {incident.rootCause && (
        <Card className="mb-6 border-signal-500/30 p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-[11px] font-medium uppercase tracking-wide text-signal-400">Agent conclusion</p>
            {incident.confidence != null && <span className="font-mono text-xs text-ink-400">confidence {Math.round(incident.confidence * 100)}%</span>}
          </div>
          <p className="mt-1 font-medium text-ink-100">{incident.rootCause}</p>
          {incident.summary && <p className="mt-2 whitespace-pre-wrap text-sm text-ink-300">{incident.summary}</p>}
        </Card>
      )}

      <div className="grid gap-6 xl:grid-cols-[1fr_380px]">
        <div className="min-w-0">
          <div className="mb-4 flex gap-1 border-b border-ink-800" role="tablist">
            {(["timeline", "graph", "postmortem"] as Tab[]).map((t) => (
              <button
                key={t}
                role="tab"
                aria-selected={tab === t}
                onClick={() => setTab(t)}
                className={cn("-mb-px border-b-2 px-3 py-2 text-sm capitalize", tab === t ? "border-signal-500 text-ink-100" : "border-transparent text-ink-400 hover:text-ink-200")}
              >
                {t === "graph" ? "Investigation graph" : t}
              </button>
            ))}
          </div>
          {tab === "timeline" && (
            <>
              <Timeline events={events} />
              {can("responder") && <NoteForm incidentId={id} />}
            </>
          )}
          {tab === "graph" && <InvestigationGraph incident={incident} events={events} actions={actions} />}
          {tab === "postmortem" &&
            (postmortem ? (
              <Card className="p-6">
                <Markdown source={postmortem.markdown} />
              </Card>
            ) : (
              <p className="py-12 text-center text-sm text-ink-500">The agent drafts the postmortem once the incident resolves.</p>
            ))}
        </div>

        <div className="space-y-6">
          <Card className="p-4">
            <h2 className="mb-3 text-sm font-semibold text-ink-100">Proposed fixes</h2>
            {actions.length === 0 && <p className="text-sm text-ink-500">None yet.</p>}
            <ul className="space-y-3">
              {actions.map((a) => (
                <ActionCard key={a.id} action={a} canDecide={can("responder")} onDecided={load} />
              ))}
            </ul>
          </Card>

          <Card className="p-4">
            <h2 className="mb-3 text-sm font-semibold text-ink-100">Alerts ({alerts.length})</h2>
            <ul className="space-y-2.5">
              {alerts.map((a) => (
                <li key={a.id} className="text-sm">
                  <div className="flex items-center gap-2">
                    <SeverityBadge severity={a.severity} />
                    <Badge tone={a.status === "firing" ? "bad" : "good"}>{a.status}</Badge>
                    <span className="font-mono text-[11px] text-ink-500">{a.source}</span>
                    {a.occurrences > 1 && <span className="font-mono text-[11px] text-ink-500">x{a.occurrences}</span>}
                  </div>
                  <p className="mt-1 text-ink-200">{a.title}</p>
                  {a.annotations.description && <p className="text-xs text-ink-400">{a.annotations.description}</p>}
                </li>
              ))}
            </ul>
          </Card>

          <Card className="p-4 text-xs text-ink-400">
            <p>
              Model usage: <span className="font-mono text-ink-200">{(incident.llmInputTokens + incident.llmOutputTokens).toLocaleString()}</span> tokens
            </p>
          </Card>
        </div>
      </div>
    </>
  );
}

function ActionCard({ action, canDecide, onDecided }: { action: Action; canDecide: boolean; onDecided: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function decide(approved: boolean) {
    if (approved && !confirm(`Approve: ${describeAction(action)}?\nThis changes production.`)) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/actions/${action.id}/decision`, { method: "POST", json: { approved } });
      await onDecided();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="rounded-md border border-ink-800 bg-ink-950 p-3">
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm font-medium text-ink-100">{describeAction(action)}</p>
        <Badge tone={ACTION_TONE[action.status] ?? "neutral"}>{action.status}</Badge>
      </div>
      <p className="mt-1 font-mono text-[11px] text-ink-500">risk: {action.risk}</p>
      <p className="mt-2 text-xs leading-relaxed text-ink-400">{action.rationale}</p>
      {action.decidedBy && <p className="mt-2 text-[11px] text-ink-500">Decided by {action.decidedBy}</p>}
      {action.result && action.status !== "proposed" && <pre className="mt-2 max-h-32 overflow-auto rounded bg-ink-900 p-2 font-mono text-[10px] text-ink-400">{action.result}</pre>}
      {action.status === "proposed" && canDecide && (
        <div className="mt-3 flex gap-2">
          <Button size="sm" variant="approve" disabled={busy} onClick={() => void decide(true)}>
            <Check className="h-3.5 w-3.5" /> Approve
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void decide(false)}>
            <X className="h-3.5 w-3.5" /> Reject
          </Button>
        </div>
      )}
      {error && <p className="mt-2 text-xs text-red-300">{error}</p>}
    </li>
  );
}

function NoteForm({ incidentId }: { incidentId: string }) {
  const [text, setText] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    await api(`/incidents/${incidentId}/notes`, { method: "POST", json: { text } });
    setText("");
  }
  return (
    <form onSubmit={submit} className="mt-4 flex gap-2 pl-[42px]">
      <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a note to the timeline" aria-label="Note" />
      <Button type="submit" variant="secondary">
        Add
      </Button>
    </form>
  );
}
