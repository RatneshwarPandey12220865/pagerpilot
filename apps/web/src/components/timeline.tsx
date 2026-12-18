import {
  AlertTriangle,
  Bell,
  BellOff,
  CheckCircle2,
  CircleDot,
  FileText,
  Flag,
  Lightbulb,
  MessageSquare,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  Terminal,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { IncidentEvent } from "@/lib/api";
import { clock, cn } from "@/lib/utils";

const KIND: Record<string, { icon: LucideIcon; color: string; label: string }> = {
  alert: { icon: Bell, color: "text-red-300", label: "Alert" },
  alert_resolved: { icon: BellOff, color: "text-emerald-300", label: "Alert resolved" },
  status: { icon: CircleDot, color: "text-ink-400", label: "Status" },
  hypothesis: { icon: Lightbulb, color: "text-signal-300", label: "Hypothesis" },
  tool_call: { icon: Terminal, color: "text-sky-300", label: "Tool" },
  finding: { icon: Search, color: "text-violet-300", label: "Finding" },
  conclusion: { icon: Flag, color: "text-signal-400", label: "Conclusion" },
  action_proposed: { icon: Wrench, color: "text-signal-300", label: "Proposed fix" },
  action_approved: { icon: ShieldCheck, color: "text-emerald-300", label: "Approved" },
  action_rejected: { icon: ShieldX, color: "text-red-300", label: "Rejected" },
  action_executed: { icon: CheckCircle2, color: "text-emerald-300", label: "Executed" },
  action_failed: { icon: AlertTriangle, color: "text-red-300", label: "Failed" },
  action_blocked: { icon: ShieldAlert, color: "text-red-300", label: "Blocked" },
  note: { icon: MessageSquare, color: "text-ink-400", label: "Note" },
  postmortem: { icon: FileText, color: "text-signal-300", label: "Postmortem" },
};

const VERDICT: Record<string, string> = { supports: "text-emerald-300", refutes: "text-red-300", neutral: "text-ink-400" };

export function Timeline({ events }: { events: IncidentEvent[] }) {
  if (!events.length) return <p className="py-8 text-center text-sm text-ink-500">Waiting for the first event…</p>;
  return (
    <ol className="relative space-y-1 before:absolute before:bottom-2 before:left-[15px] before:top-2 before:w-px before:bg-ink-800">
      {events.map((e) => {
        const k = KIND[e.kind] ?? KIND.note!;
        const verdict = typeof e.data.verdict === "string" ? e.data.verdict : null;
        const output = typeof e.data.output === "string" ? e.data.output : null;
        return (
          <li key={e.id} className="relative flex gap-3 rounded-md py-1.5 pl-0 pr-2">
            <span className={cn("relative z-10 mt-0.5 flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full border border-ink-800 bg-ink-900", k.color)}>
              <k.icon className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
                <span className={cn("font-medium uppercase tracking-wide", k.color)}>{k.label}</span>
                {verdict && <span className={cn("font-mono", VERDICT[verdict])}>{verdict}</span>}
                <span className="font-mono text-ink-500">{clock(e.at)}</span>
                <span className="text-ink-500">{e.actor}</span>
              </div>
              {e.kind === "tool_call" ? (
                <details className="group mt-0.5">
                  <summary className="cursor-pointer list-none font-mono text-sm text-ink-200">
                    {e.title}
                    <span className="ml-2 text-ink-500">{(e.body ?? "").slice(0, 140)}</span>
                    {e.data.ok === false && <span className="ml-2 text-red-300">error</span>}
                  </summary>
                  {output && <pre className="mt-2 max-h-80 overflow-auto rounded-md bg-ink-950 p-3 font-mono text-[11px] leading-relaxed text-ink-300">{output}</pre>}
                </details>
              ) : (
                <>
                  <p className="mt-0.5 text-sm text-ink-100">{e.title}</p>
                  {e.body && <p className="mt-1 whitespace-pre-wrap text-sm text-ink-400">{e.body}</p>}
                </>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
