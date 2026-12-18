"use client";

import { useEffect, useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipProps } from "recharts";
import { Card, PageHeader, Stat } from "@/components/ui/card";
import { api } from "@/lib/api";
import { cn, duration } from "@/lib/utils";

interface Analytics {
  days: number;
  totals: { incidents: number; resolved: number; mttaSec: number | null; mttmSec: number | null; mttrSec: number | null; avgConfidence: number | null; tokens: number | string };
  perDay: { day: string; incidents: number }[];
  byService: { service: string; incidents: number }[];
  actions: { status: string; n: number }[];
  tools: { tool: string; calls: string; errors: string; p50_ms: number; p95_ms: number }[] | null;
  noisyServices: { service: string; notifications: string; deduplicated: string }[] | null;
}

// One series per chart, so one hue (validated dark-mode slot 1). Text stays in ink tokens.
const SERIES = "#338ced";
const GRID = "#1b2129";
const AXIS = "#8794a3";
const axis = { stroke: AXIS, fontSize: 11, tickLine: false, axisLine: false } as const;

function Tip({ active, payload, label }: TooltipProps<number, string>) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md border border-ink-700 bg-ink-900 px-3 py-2 text-xs shadow-lg">
      <p className="text-ink-400">{label}</p>
      <p className="font-mono font-medium text-ink-100">{payload[0]!.value} incidents</p>
    </div>
  );
}

function fillDays(rows: Analytics["perDay"], days: number) {
  const m = new Map(rows.map((r) => [r.day, r.incidents]));
  return Array.from({ length: days }, (_, k) => {
    const d = new Date(Date.now() - (days - 1 - k) * 86_400_000);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    return { day: key.slice(5), incidents: m.get(key) ?? 0 };
  });
}

export default function DashboardPage() {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<Analytics | null>(null);

  useEffect(() => {
    api<Analytics>(`/analytics?days=${days}`).then(setData).catch(() => undefined);
  }, [days]);

  const series = useMemo(() => (data ? fillDays(data.perDay, data.days) : []), [data]);
  const actionCount = (s: string) => data?.actions.find((a) => a.status === s)?.n ?? 0;
  const proposed = data?.actions.reduce((s, a) => s + a.n, 0) ?? 0;

  return (
    <>
      <PageHeader
        title="Dashboard"
        description="Response times and what the agent is doing."
        action={
          <div className="flex rounded-md border border-ink-800 p-0.5 text-sm" role="group" aria-label="Date range">
            {[7, 30, 90].map((d) => (
              <button key={d} onClick={() => setDays(d)} className={cn("rounded px-3 py-1", days === d ? "bg-ink-800 text-ink-100" : "text-ink-400 hover:text-ink-200")}>
                {d}d
              </button>
            ))}
          </div>
        }
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Incidents" value={data?.totals.incidents ?? "–"} sub={data ? `${data.totals.resolved} resolved` : undefined} />
        <Stat label="MTTA" value={duration(data?.totals.mttaSec)} sub="Time to acknowledge" />
        <Stat label="MTTM" value={duration(data?.totals.mttmSec)} sub="Time to mitigate" />
        <Stat label="MTTR" value={duration(data?.totals.mttrSec)} sub="Time to resolve" />
        <Stat
          label="Agent confidence"
          value={data?.totals.avgConfidence != null ? `${Math.round(data.totals.avgConfidence * 100)}%` : "–"}
          sub={data ? `${Number(data.totals.tokens).toLocaleString()} tokens used` : undefined}
        />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <Card className="p-4 lg:col-span-2">
          <h2 className="mb-3 text-sm font-semibold text-ink-100">Incidents per day</h2>
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={series} margin={{ top: 4, right: 4, bottom: 0, left: -20 }} barCategoryGap={2}>
              <CartesianGrid vertical={false} stroke={GRID} />
              <XAxis dataKey="day" {...axis} minTickGap={20} />
              <YAxis {...axis} allowDecimals={false} />
              <Tooltip cursor={{ fill: "#151a20" }} content={<Tip />} />
              <Bar dataKey="incidents" fill={SERIES} radius={[4, 4, 0, 0]} maxBarSize={24} />
            </BarChart>
          </ResponsiveContainer>
        </Card>
        <Card className="p-4">
          <h2 className="mb-3 text-sm font-semibold text-ink-100">Agent proposals</h2>
          <dl className="grid grid-cols-2 gap-y-3 text-sm">
            {[
              ["Proposed", proposed],
              ["Succeeded", actionCount("succeeded")],
              ["Rejected", actionCount("rejected")],
              ["Failed", actionCount("failed")],
              ["Expired", actionCount("expired")],
              ["Blocked", actionCount("blocked")],
            ].map(([k, v]) => (
              <div key={k as string}>
                <dt className="text-xs text-ink-400">{k}</dt>
                <dd className="font-mono text-lg text-ink-100">{v}</dd>
              </div>
            ))}
          </dl>
          {proposed > 0 && (
            <p className="mt-4 text-xs text-ink-400">
              {Math.round((actionCount("rejected") / proposed) * 100)}% of proposals were rejected by a human.
            </p>
          )}
        </Card>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card className="p-4">
          <h2 className="mb-3 text-sm font-semibold text-ink-100">Incidents by service</h2>
          {data?.byService.length ? (
            <ResponsiveContainer width="100%" height={Math.max(140, data.byService.length * 30)}>
              <BarChart data={data.byService} layout="vertical" margin={{ top: 0, right: 16, bottom: 0, left: 8 }} barCategoryGap={4}>
                <CartesianGrid horizontal={false} stroke={GRID} />
                <XAxis type="number" {...axis} allowDecimals={false} />
                <YAxis type="category" dataKey="service" {...axis} width={90} />
                <Tooltip cursor={{ fill: "#151a20" }} content={<Tip />} />
                <Bar dataKey="incidents" fill={SERIES} radius={[0, 4, 4, 0]} maxBarSize={16} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <p className="text-sm text-ink-500">No incidents in this range.</p>
          )}
        </Card>

        <Card className="p-4">
          <h2 className="mb-1 text-sm font-semibold text-ink-100">Agent tool calls</h2>
          <p className="mb-3 text-xs text-ink-500">From ClickHouse telemetry.</p>
          {data?.tools === null ? (
            <p className="text-sm text-ink-500">Set CLICKHOUSE_URL to record tool-call telemetry.</p>
          ) : data?.tools?.length ? (
            <table className="w-full text-left text-sm">
              <thead className="text-[11px] uppercase text-ink-500">
                <tr>
                  <th className="pb-2 font-medium">Tool</th>
                  <th className="pb-2 text-right font-medium">Calls</th>
                  <th className="pb-2 text-right font-medium">Errors</th>
                  <th className="pb-2 text-right font-medium">p50</th>
                  <th className="pb-2 text-right font-medium">p95</th>
                </tr>
              </thead>
              <tbody className="font-mono text-xs text-ink-300">
                {data.tools.map((t) => (
                  <tr key={t.tool} className="border-t border-ink-800">
                    <td className="py-1.5">{t.tool}</td>
                    <td className="py-1.5 text-right">{t.calls}</td>
                    <td className={cn("py-1.5 text-right", Number(t.errors) > 0 && "text-red-300")}>{t.errors}</td>
                    <td className="py-1.5 text-right">{Math.round(t.p50_ms)}ms</td>
                    <td className="py-1.5 text-right">{Math.round(t.p95_ms)}ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-sm text-ink-500">No tool calls in this range.</p>
          )}
          {data?.noisyServices?.length ? (
            <>
              <h3 className="mb-2 mt-6 text-xs font-semibold uppercase tracking-wide text-ink-400">Noisiest alert sources</h3>
              <ul className="space-y-1 font-mono text-xs text-ink-300">
                {data.noisyServices.slice(0, 5).map((s) => (
                  <li key={s.service} className="flex justify-between">
                    <span>{s.service}</span>
                    <span>
                      {s.notifications} notifications, {s.deduplicated} deduplicated
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </Card>
      </div>
    </>
  );
}
