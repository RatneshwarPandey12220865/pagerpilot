"use client";

import { Plus, Trash2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card, PageHeader } from "@/components/ui/card";
import { Input, Label, Textarea } from "@/components/ui/input";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";

interface Runbook {
  id: string;
  title: string;
  service: string | null;
  content: string;
  updatedAt: string;
}

const EMPTY = { title: "", service: "", content: "" };

export default function RunbooksPage() {
  const { can } = useAuth();
  const [items, setItems] = useState<Runbook[]>([]);
  const [selected, setSelected] = useState<string | "new" | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = () => api<{ runbooks: Runbook[] }>("/runbooks").then((r) => setItems(r.runbooks));
  useEffect(() => {
    void load();
  }, []);

  function open(id: string | "new") {
    setSelected(id);
    setMsg(null);
    const rb = items.find((r) => r.id === id);
    setForm(rb ? { title: rb.title, service: rb.service ?? "", content: rb.content } : EMPTY);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      if (selected === "new") {
        const r = await api<{ id: string }>("/runbooks", { method: "POST", json: form });
        setSelected(r.id);
      } else {
        await api(`/runbooks/${selected}`, { method: "PUT", json: form });
      }
      await load();
      setMsg({ ok: true, text: "Saved. The agent can find it from the next investigation." });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Save failed" });
    }
  }

  async function remove() {
    if (!selected || selected === "new" || !confirm("Delete this runbook?")) return;
    await api(`/runbooks/${selected}`, { method: "DELETE" });
    setSelected(null);
    await load();
  }

  return (
    <>
      <PageHeader
        title="Runbooks"
        description="Procedures the agent searches during investigations. Write them for a new teammate."
        action={
          can("responder") && (
            <Button variant="secondary" onClick={() => open("new")}>
              <Plus className="h-4 w-4" /> New runbook
            </Button>
          )
        }
      />
      <div className="grid gap-6 lg:grid-cols-[300px_1fr]">
        <Card className="h-fit p-1.5">
          {items.length === 0 && <p className="p-4 text-sm text-ink-500">No runbooks yet.</p>}
          {items.map((r) => (
            <button key={r.id} onClick={() => open(r.id)} className={cn("w-full rounded-md px-3 py-2 text-left", selected === r.id ? "bg-ink-800" : "hover:bg-ink-850")}>
              <span className="block truncate text-sm text-ink-100">{r.title}</span>
              <span className="font-mono text-[11px] text-ink-500">{r.service ?? "any service"}</span>
            </button>
          ))}
        </Card>
        {selected ? (
          <Card className="p-5">
            <form onSubmit={save} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-[1fr_200px]">
                <div>
                  <Label htmlFor="rb-title">Title</Label>
                  <Input id="rb-title" required minLength={3} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} disabled={!can("responder")} />
                </div>
                <div>
                  <Label htmlFor="rb-service" hint="(optional)">
                    Service
                  </Label>
                  <Input id="rb-service" value={form.service} onChange={(e) => setForm({ ...form, service: e.target.value })} disabled={!can("responder")} />
                </div>
              </div>
              <div>
                <Label htmlFor="rb-content">Procedure</Label>
                <Textarea
                  id="rb-content"
                  required
                  minLength={20}
                  rows={18}
                  className="font-mono text-xs"
                  value={form.content}
                  onChange={(e) => setForm({ ...form, content: e.target.value })}
                  disabled={!can("responder")}
                  placeholder={"Symptoms: ...\nCheck: ...\nFix: ..."}
                />
              </div>
              {can("responder") && (
                <div className="flex items-center gap-3">
                  <Button type="submit">Save</Button>
                  {selected !== "new" && (
                    <Button type="button" variant="ghost" onClick={() => void remove()} className="text-red-300">
                      <Trash2 className="h-4 w-4" /> Delete
                    </Button>
                  )}
                  {msg && <span className={msg.ok ? "text-sm text-emerald-300" : "text-sm text-red-300"}>{msg.text}</span>}
                </div>
              )}
            </form>
          </Card>
        ) : (
          <Card className="flex items-center justify-center p-12 text-sm text-ink-500">Pick a runbook, or write a new one.</Card>
        )}
      </div>
    </>
  );
}
