"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, PageHeader } from "@/components/ui/card";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";

interface Entry {
  id: number;
  at: string;
  actor: string;
  action: string;
  target: string | null;
  details: Record<string, unknown>;
  ip: string | null;
}

export default function AuditPage() {
  const { can, me } = useAuth();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [more, setMore] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = (before?: number) =>
    api<{ entries: Entry[] }>(`/audit${before ? `?before=${before}` : ""}`)
      .then((r) => {
        setEntries((prev) => (before ? [...prev, ...r.entries] : r.entries));
        setMore(r.entries.length === 100);
      })
      .catch((e: Error) => setError(e.message));

  useEffect(() => {
    if (me && me.role !== "viewer") void load();
  }, [me]);

  if (!can("responder")) return <p className="text-sm text-ink-400">The audit log is visible to responders and admins.</p>;

  return (
    <>
      <PageHeader title="Audit log" description="Every approval, rejection, executed action and policy change, by person or agent." />
      {error && <p className="mb-4 text-sm text-red-300">{error}</p>}
      <Card className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-ink-800 text-[11px] uppercase tracking-wide text-ink-500">
            <tr>
              <th className="px-4 py-2.5 font-medium">When</th>
              <th className="px-4 py-2.5 font-medium">Actor</th>
              <th className="px-4 py-2.5 font-medium">Action</th>
              <th className="px-4 py-2.5 font-medium">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-ink-800">
            {entries.map((e) => (
              <tr key={e.id} className="align-top">
                <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs text-ink-400">{new Date(e.at).toLocaleString()}</td>
                <td className="px-4 py-2.5 text-ink-200">{e.actor}</td>
                <td className="px-4 py-2.5 font-mono text-xs text-signal-300">{e.action}</td>
                <td className="max-w-lg px-4 py-2.5 font-mono text-[11px] text-ink-400">
                  {e.target && <span className="text-ink-500">{e.target} </span>}
                  {Object.keys(e.details).length > 0 && JSON.stringify(e.details)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!entries.length && <p className="p-6 text-center text-sm text-ink-500">Nothing recorded yet.</p>}
      </Card>
      {more && entries.length > 0 && (
        <Button variant="outline" size="sm" className="mt-4" onClick={() => void load(entries[entries.length - 1]!.id)}>
          Load older
        </Button>
      )}
    </>
  );
}
