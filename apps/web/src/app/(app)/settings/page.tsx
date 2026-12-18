"use client";

import { Power } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Badge, Card, PageHeader } from "@/components/ui/card";
import { Input, Label, Select } from "@/components/ui/input";
import { api, type Role } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";

type Autonomy = "observe" | "suggest" | "auto_low_risk";
interface SettingsResponse {
  settings: { killSwitch: boolean; autonomy: Autonomy; slackChannel: string | null; updatedBy: string | null; updatedAt: string };
  slackConfigured: boolean;
  runtimeBackend: string;
}
type Status = Record<string, { ok: boolean; detail: unknown }>;
interface UserRow {
  id: string;
  name: string;
  email: string;
  role: Role;
  slackUserId: string | null;
}

const AUTONOMY: { value: Autonomy; title: string; body: string }[] = [
  { value: "observe", title: "Observe", body: "Investigate and suggest fixes. Nothing is ever executed." },
  { value: "suggest", title: "Suggest and ask", body: "Every fix waits for a responder to approve it, in the app or in Slack." },
  { value: "auto_low_risk", title: "Auto-run low-risk fixes", body: "Restarts and scale-ups run without asking. Rollbacks and flag changes still need approval." },
];

export default function SettingsPage() {
  const { me, can, refresh } = useAuth();
  const [data, setData] = useState<SettingsResponse | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [channel, setChannel] = useState("");
  const [slackId, setSlackId] = useState("");
  const [users, setUsers] = useState<UserRow[]>([]);
  const [msg, setMsg] = useState<Record<string, { ok: boolean; text: string } | undefined>>({});

  const load = () =>
    api<SettingsResponse>("/settings").then((r) => {
      setData(r);
      setChannel(r.settings.slackChannel ?? "");
    });

  useEffect(() => {
    void load();
    api<Status>("/integrations/status").then(setStatus).catch(() => undefined);
    setSlackId(me?.slackUserId ?? "");
    if (me?.role === "admin") api<{ users: UserRow[] }>("/auth/users").then((r) => setUsers(r.users));
  }, [me?.role, me?.slackUserId]);

  async function run(key: string, fn: () => Promise<string>) {
    try {
      const text = await fn();
      setMsg((m) => ({ ...m, [key]: { ok: true, text } }));
    } catch (err) {
      setMsg((m) => ({ ...m, [key]: { ok: false, text: err instanceof Error ? err.message : "Failed" } }));
    }
  }

  const toggleKill = (on: boolean) =>
    run("kill", async () => {
      await api("/settings/kill-switch", { method: "POST", json: { on } });
      await load();
      return on ? "Kill switch on. Investigations stop at their next step and no action will run." : "Kill switch off.";
    });

  const savePolicy = (autonomy: Autonomy) =>
    run("policy", async () => {
      await api("/settings", { method: "PUT", json: { autonomy, slackChannel: channel.trim() || null } });
      await load();
      return "Saved";
    });

  const saveProfile = (e: FormEvent) => {
    e.preventDefault();
    void run("profile", async () => {
      await api("/auth/me", { method: "PUT", json: { slackUserId: slackId.trim() } });
      await refresh();
      return "Saved";
    });
  };

  if (!data) return <p className="text-sm text-ink-500">Loading…</p>;
  const s = data.settings;

  return (
    <>
      <PageHeader title="Settings" description="How much the agent may do on its own, and how it reaches you." />

      <Card className={cn("mb-6 flex flex-wrap items-center justify-between gap-4 p-5", s.killSwitch && "border-red-600 bg-red-950/30")}>
        <div className="flex items-start gap-4">
          <Power className={cn("mt-0.5 h-6 w-6", s.killSwitch ? "text-red-400" : "text-ink-500")} />
          <div>
            <h2 className="font-semibold text-ink-100">Kill switch {s.killSwitch ? "is ON" : "is off"}</h2>
            <p className="mt-1 max-w-xl text-sm text-ink-400">
              Stops every running investigation at its next step and blocks every remediation, including ones already approved. Any responder can turn it on; only an admin can
              turn it off.
            </p>
            {s.updatedBy && <p className="mt-1 text-xs text-ink-500">Last changed by {s.updatedBy}</p>}
          </div>
        </div>
        {s.killSwitch ? (
          <Button variant="outline" disabled={!can("admin")} onClick={() => void toggleKill(false)}>
            Turn off
          </Button>
        ) : (
          <Button variant="destructive" disabled={!can("responder")} onClick={() => confirm("Stop the agent everywhere?") && void toggleKill(true)}>
            Turn on kill switch
          </Button>
        )}
        {msg.kill && <p className={cn("w-full text-sm", msg.kill.ok ? "text-emerald-300" : "text-red-300")}>{msg.kill.text}</p>}
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="mb-1 text-sm font-semibold text-ink-100">Autonomy</h2>
          <p className="mb-4 text-xs text-ink-500">Executed through the {data.runtimeBackend} runtime backend.</p>
          <div className="space-y-2" role="radiogroup" aria-label="Autonomy">
            {AUTONOMY.map((a) => (
              <label
                key={a.value}
                className={cn(
                  "flex cursor-pointer gap-3 rounded-md border p-3",
                  s.autonomy === a.value ? "border-signal-500/60 bg-signal-500/5" : "border-ink-800 hover:border-ink-700",
                  !can("admin") && "cursor-not-allowed opacity-70",
                )}
              >
                <input type="radio" name="autonomy" className="mt-1 accent-signal-500" checked={s.autonomy === a.value} disabled={!can("admin")} onChange={() => void savePolicy(a.value)} />
                <span>
                  <span className="block text-sm font-medium text-ink-100">{a.title}</span>
                  <span className="block text-xs text-ink-400">{a.body}</span>
                </span>
              </label>
            ))}
          </div>
          <div className="mt-5">
            <Label htmlFor="channel" hint={data.slackConfigured ? "" : "(Slack app not configured on the server)"}>
              Slack channel for approvals
            </Label>
            <div className="flex gap-2">
              <Input id="channel" value={channel} onChange={(e) => setChannel(e.target.value)} placeholder="#incidents or C0123ABCD" disabled={!can("admin")} />
              <Button variant="secondary" disabled={!can("admin")} onClick={() => void savePolicy(s.autonomy)}>
                Save
              </Button>
            </div>
          </div>
          {msg.policy && <p className={cn("mt-2 text-sm", msg.policy.ok ? "text-emerald-300" : "text-red-300")}>{msg.policy.text}</p>}
          {!can("admin") && <p className="mt-3 text-xs text-ink-500">Only admins can change the policy.</p>}
        </Card>

        <div className="space-y-6">
          <Card className="p-5">
            <h2 className="mb-3 text-sm font-semibold text-ink-100">Your profile</h2>
            <form onSubmit={saveProfile}>
              <Label htmlFor="slack" hint="(so Slack approvals are attributed to you)">
                Slack member ID
              </Label>
              <div className="flex gap-2">
                <Input id="slack" value={slackId} onChange={(e) => setSlackId(e.target.value)} placeholder="U0123ABCD" />
                <Button type="submit" variant="secondary">
                  Save
                </Button>
              </div>
              {msg.profile && <p className={cn("mt-2 text-sm", msg.profile.ok ? "text-emerald-300" : "text-red-300")}>{msg.profile.text}</p>}
            </form>
          </Card>

          <Card className="p-5">
            <h2 className="mb-3 text-sm font-semibold text-ink-100">Integrations</h2>
            {status ? (
              <ul className="space-y-2 text-sm">
                {Object.entries(status).map(([name, v]) => (
                  <li key={name} className="flex items-start justify-between gap-3">
                    <span className="capitalize text-ink-200">{name === "mcp" ? "MCP gateway" : name}</span>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-mono text-[11px] text-ink-500">{Array.isArray(v.detail) ? v.detail.join(", ") : String(v.detail)}</span>
                      <Badge tone={v.ok ? "good" : "neutral"}>{v.ok ? "ok" : "off"}</Badge>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-ink-500">Checking…</p>
            )}
          </Card>
        </div>
      </div>

      {can("admin") && users.length > 0 && (
        <Card className="mt-6 p-5">
          <h2 className="mb-3 text-sm font-semibold text-ink-100">People</h2>
          <ul className="divide-y divide-ink-800">
            {users.map((u) => (
              <li key={u.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <span>
                  <span className="text-ink-100">{u.name}</span> <span className="text-ink-500">{u.email}</span>
                </span>
                <Select
                  aria-label={`Role for ${u.name}`}
                  className="w-36"
                  value={u.role}
                  disabled={u.id === me?.id}
                  onChange={async (e) => {
                    const role = e.target.value as Role;
                    await api(`/auth/users/${u.id}/role`, { method: "PUT", json: { role } });
                    setUsers((list) => list.map((x) => (x.id === u.id ? { ...x, role } : x)));
                  }}
                >
                  <option value="admin">Admin</option>
                  <option value="responder">Responder</option>
                  <option value="viewer">Viewer</option>
                </Select>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
