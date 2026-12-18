import type { HTMLAttributes } from "react";
import { cn, SEVERITY_STYLE, STATUS_STYLE, statusLabel } from "@/lib/utils";

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("rounded-lg border border-ink-800 bg-ink-900", className)} {...props} />;
}

export function PageHeader({ title, description, action }: { title: string; description?: string; action?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-xl font-semibold text-ink-100">{title}</h1>
        {description && <p className="mt-1 text-sm text-ink-400">{description}</p>}
      </div>
      {action}
    </div>
  );
}

export function SeverityBadge({ severity }: { severity: string }) {
  return <span className={cn("inline-flex rounded px-1.5 py-0.5 font-mono text-[11px] font-medium uppercase", SEVERITY_STYLE[severity] ?? SEVERITY_STYLE.info)}>{severity}</span>;
}

export function StatusText({ status }: { status: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs font-medium capitalize", STATUS_STYLE[status] ?? "text-ink-300")}>
      <span className={cn("h-1.5 w-1.5 rounded-full bg-current", status !== "resolved" && "animate-pulse")} />
      {statusLabel(status)}
    </span>
  );
}

const tones = {
  neutral: "bg-ink-800 text-ink-300",
  good: "bg-emerald-500/15 text-emerald-300",
  warn: "bg-signal-500/15 text-signal-300",
  bad: "bg-red-500/15 text-red-300",
  info: "bg-sky-500/15 text-sky-300",
};

export function Badge({ className, tone = "neutral", ...props }: HTMLAttributes<HTMLSpanElement> & { tone?: keyof typeof tones }) {
  return <span className={cn("inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium", tones[tone], className)} {...props} />;
}

export function Stat({ label, value, sub }: { label: string; value: React.ReactNode; sub?: string }) {
  return (
    <Card className="p-4">
      <p className="text-[11px] font-medium uppercase tracking-wide text-ink-400">{label}</p>
      <p className="mt-1.5 font-mono text-2xl font-semibold text-ink-100">{value}</p>
      {sub && <p className="mt-1 text-xs text-ink-500">{sub}</p>}
    </Card>
  );
}
