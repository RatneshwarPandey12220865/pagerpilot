"use client";

import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Badge, Card, PageHeader, SeverityBadge, StatusText } from "@/components/ui/card";
import { Input, Label, Select } from "@/components/ui/input";
import { api, type Incident } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { ago, cn } from "@/lib/utils";

type Tab = "open" | "resolved" | "all";

export default function IncidentsPage() {
  const router = useRouter();
  const { can } = useAuth();
  const [tab, setTab] = useState<Tab>("open");
  const [incidents, setIncidents] = useState<Incident[] | null>(null);
  const [declaring, setDeclaring] = useState(false);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    setIncidents(null);
    const load = () => api<{ incidents: Incident[] }>(`/incidents?status=${tab}`).then((r) => setIncidents(r.incidents)).catch(() => undefined);
    void load();
    const t = setInterval(() => {
      void load();
      setNow(Date.now());
    }, 5000);
    return () => clearInterval(t);
  }, [tab]);

  return (
    <>
      <PageHeader
        title="Incidents"
        description="Alerts grouped into incidents. The agent starts investigating as soon as one opens."
        action={
          can("responder") && (
            <Button variant="secondary" onClick={() => setDeclaring((d) => !d)}>
              <Plus className="h-4 w-4" /> Declare incident
            </Button>
          )
        }
      />
      {declaring && <DeclareForm onDone={(id) => router.push(`/incidents/${id}`)} />}

      <div className="mb-4 flex gap-1 border-b border-ink-800" role="tablist">
        {(["open", "resolved", "all"] as Tab[]).map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={cn("-mb-px border-b-2 px-3 py-2 text-sm capitalize", tab === t ? "border-signal-500 text-ink-100" : "border-transparent text-ink-400 hover:text-ink-200")}
          >
            {t}
          </button>
        ))}
      </div>

      <Card className="overflow-hidden">
        {incidents === null && <p className="p-6 text-sm text-ink-500">Loading…</p>}
        {incidents?.length === 0 && (
          <p className="p-10 text-center text-sm text-ink-500">{tab === "open" ? "All quiet. No open incidents." : "Nothing here yet."}</p>
        )}
        <ul className="divide-y divide-ink-800">
          {incidents?.map((i) => (
            <li key={i.id}>
              <button onClick={() => router.push(`/incidents/${i.id}`)} className="grid w-full grid-cols-[64px_1fr_auto] items-center gap-4 px-4 py-3 text-left hover:bg-ink-850">
                <span className="font-mono text-sm text-ink-500">#{i.number}</span>
                <span className="min-w-0">
                  <span className="flex items-center gap-2">
                    <SeverityBadge severity={i.severity} />
                    <span className="truncate font-medium text-ink-100">{i.title}</span>
                  </span>
                  <span className="mt-1 flex flex-wrap items-center gap-3 text-xs text-ink-400">
                    <span className="font-mono">{i.service}</span>
                    <StatusText status={i.status} />
                    <span>
                      {i.alertCount} alert{i.alertCount === 1 ? "" : "s"}
                    </span>
                    {i.rootCause && <span className="truncate text-ink-500">Root cause: {i.rootCause}</span>}
                  </span>
                </span>
                <span className="flex flex-col items-end gap-1">
                  {(i.pendingApprovals ?? 0) > 0 && <Badge tone="warn">{i.pendingApprovals} awaiting approval</Badge>}
                  <span className="text-xs text-ink-500">{ago(i.createdAt, now)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}

function DeclareForm({ onDone }: { onDone: (id: string) => void }) {
  const [form, setForm] = useState({ title: "", service: "", severity: "high" });
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      const r = await api<{ incident: { id: string } }>("/incidents", { method: "POST", json: form });
      onDone(r.incident.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed");
    }
  }

  return (
    <Card className="mb-6 p-4">
      <form onSubmit={submit} className="grid gap-3 md:grid-cols-[2fr_1fr_140px_auto] md:items-end">
        <div>
          <Label htmlFor="d-title">What is wrong</Label>
          <Input id="d-title" required minLength={3} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Checkout is timing out for some users" />
        </div>
        <div>
          <Label htmlFor="d-service">Service</Label>
          <Input id="d-service" required value={form.service} onChange={(e) => setForm({ ...form, service: e.target.value })} placeholder="checkout" />
        </div>
        <div>
          <Label htmlFor="d-sev">Severity</Label>
          <Select id="d-sev" value={form.severity} onChange={(e) => setForm({ ...form, severity: e.target.value })}>
            <option value="critical">Critical</option>
            <option value="high">High</option>
            <option value="warning">Warning</option>
            <option value="info">Info</option>
          </Select>
        </div>
        <Button type="submit">Declare and investigate</Button>
      </form>
      {error && <p className="mt-2 text-sm text-red-300">{error}</p>}
    </Card>
  );
}
