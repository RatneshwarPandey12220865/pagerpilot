import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function duration(sec: number | null | undefined): string {
  if (sec == null) return "–";
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.round(sec / 60)}m`;
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  return m ? `${h}h ${m}m` : `${h}h`;
}

export function ago(iso: string | Date, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  return `${duration(s)} ago`;
}

export const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

export const SEVERITY_STYLE: Record<string, string> = {
  critical: "bg-red-500/15 text-red-300 ring-1 ring-red-500/40",
  high: "bg-orange-500/15 text-orange-300 ring-1 ring-orange-500/40",
  warning: "bg-yellow-500/10 text-yellow-200 ring-1 ring-yellow-500/30",
  info: "bg-sky-500/10 text-sky-300 ring-1 ring-sky-500/30",
};

export const STATUS_STYLE: Record<string, string> = {
  open: "text-ink-300",
  investigating: "text-sky-300",
  awaiting_approval: "text-signal-400",
  mitigating: "text-violet-300",
  monitoring: "text-teal-300",
  resolved: "text-emerald-400",
  escalated: "text-red-300",
};

export const statusLabel = (s: string) => s.replace(/_/g, " ");
