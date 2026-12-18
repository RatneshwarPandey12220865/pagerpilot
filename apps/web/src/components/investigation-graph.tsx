"use client";

import { Background, Controls, Handle, MarkerType, Position, ReactFlow, type Edge, type Node, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useMemo } from "react";
import { describeAction, type Action, type Incident, type IncidentEvent } from "@/lib/api";
import { cn } from "@/lib/utils";

type StepData = { label: string; title: string; sub?: string; tone: "root" | "hypothesis" | "tool" | "finding" | "conclusion" | "action" | "group" };
type StepNode = Node<StepData, "step">;

const TONE: Record<StepData["tone"], string> = {
  root: "border-red-500/50",
  hypothesis: "border-signal-500/60",
  tool: "border-sky-500/30",
  finding: "border-violet-500/40",
  conclusion: "border-signal-400 ring-1 ring-signal-400/40",
  action: "border-emerald-500/50",
  group: "border-dashed border-ink-600",
};

function Step({ data }: NodeProps<StepNode>) {
  return (
    <div className={cn("w-[250px] rounded-md border bg-ink-900 px-3 py-2 shadow-lg shadow-black/30", TONE[data.tone])}>
      <Handle type="target" position={Position.Top} className="!h-1.5 !w-1.5 !border-0 !bg-ink-600" />
      <p className="text-[10px] font-medium uppercase tracking-wide text-ink-400">{data.label}</p>
      <p className={cn("line-clamp-3 text-xs text-ink-100", data.tone === "tool" && "font-mono")}>{data.title}</p>
      {data.sub && <p className="mt-1 font-mono text-[10px] text-ink-400">{data.sub}</p>}
      <Handle type="source" position={Position.Bottom} className="!h-1.5 !w-1.5 !border-0 !bg-ink-600" />
    </div>
  );
}

const nodeTypes = { step: Step };
const COL = 290;
const ROW = 96;

const EDGE_COLOR = { supports: "#34d399", refutes: "#f87171", neutral: "#5b6876" } as const;

/**
 * Lay the investigation out as columns: one per hypothesis (plus "exploration" for
 * tool calls made before any hypothesis), each column a chain of steps in the order
 * they happened. Findings label their edge "supports" / "refutes", so evidence
 * reads without relying on color.
 */
export function buildGraph(incident: Incident, events: IncidentEvent[], actions: Action[]): { nodes: StepNode[]; edges: Edge[] } {
  const hypotheses = events.filter((e) => e.kind === "hypothesis");
  const actionById = new Map(actions.map((a) => [a.id, a]));
  const relevant = events.filter((e) => ["tool_call", "finding", "conclusion", "action_proposed"].includes(e.kind));
  const unparented = relevant.filter((e) => !e.parentId || !hypotheses.some((h) => h.id === e.parentId));

  const columns: { head: { id: string; data: StepData }; items: IncidentEvent[] }[] = [];
  if (unparented.length) {
    columns.push({ head: { id: "exploration", data: { label: "Exploration", title: "Steps outside any hypothesis", tone: "group" } }, items: unparented });
  }
  for (const h of hypotheses) {
    columns.push({
      head: { id: h.id, data: { label: "Hypothesis", title: h.title, sub: `likelihood: ${String(h.data.likelihood ?? "?")}`, tone: "hypothesis" } },
      items: relevant.filter((e) => e.parentId === h.id),
    });
  }

  const width = Math.max(1, columns.length);
  const nodes: StepNode[] = [
    {
      id: "root",
      type: "step",
      position: { x: ((width - 1) * COL) / 2, y: 0 },
      data: { label: `Incident #${incident.number}`, title: incident.title, sub: `${incident.service} · ${incident.alertCount} alert(s)`, tone: "root" },
    },
  ];
  const edges: Edge[] = [];
  const arrow = { type: MarkerType.ArrowClosed, width: 14, height: 14, color: "#5b6876" };

  columns.forEach((col, c) => {
    const x = c * COL;
    nodes.push({ id: col.head.id, type: "step", position: { x, y: ROW * 1.4 }, data: col.head.data });
    edges.push({ id: `root-${col.head.id}`, source: "root", target: col.head.id, type: "smoothstep", markerEnd: arrow, style: { stroke: "#5b6876" } });

    let prev = col.head.id;
    col.items.forEach((e, i) => {
      const data = stepFor(e, actionById);
      nodes.push({ id: e.id, type: "step", position: { x, y: ROW * (2.6 + i) }, data });
      const verdict = e.kind === "finding" ? (String(e.data.verdict) as keyof typeof EDGE_COLOR) : null;
      const color = verdict ? EDGE_COLOR[verdict] ?? EDGE_COLOR.neutral : "#3a4552";
      edges.push({
        id: `${prev}-${e.id}`,
        source: prev,
        target: e.id,
        type: "smoothstep",
        markerEnd: { ...arrow, color },
        style: { stroke: color, strokeWidth: verdict && verdict !== "neutral" ? 2 : 1 },
        label: verdict && verdict !== "neutral" ? verdict : undefined,
        labelStyle: { fill: "#d7dee6", fontSize: 10 },
        labelBgStyle: { fill: "#101318" },
      });
      prev = e.id;
    });
  });

  return { nodes, edges };
}

function stepFor(e: IncidentEvent, actions: Map<string, Action>): StepData {
  switch (e.kind) {
    case "tool_call":
      return { label: e.data.ok === false ? "Tool (error)" : "Tool", title: `${e.title} ${(e.body ?? "").slice(0, 80)}`, tone: "tool" };
    case "finding":
      return { label: `Finding · ${String(e.data.verdict ?? "")}`, title: e.title, tone: "finding" };
    case "conclusion":
      return { label: "Conclusion", title: e.title, sub: typeof e.data.confidence === "number" ? `confidence ${Math.round(e.data.confidence * 100)}%` : undefined, tone: "conclusion" };
    default: {
      const action = actions.get(String(e.data.actionId));
      return { label: `Proposed fix · ${action?.risk ?? "?"} risk`, title: action ? describeAction(action) : e.title, sub: action ? `status: ${action.status}` : undefined, tone: "action" };
    }
  }
}

export function InvestigationGraph({ incident, events, actions }: { incident: Incident; events: IncidentEvent[]; actions: Action[] }) {
  const { nodes, edges } = useMemo(() => buildGraph(incident, events, actions), [incident, events, actions]);
  if (nodes.length === 1) return <p className="py-12 text-center text-sm text-ink-500">The graph fills in as the agent records hypotheses and evidence.</p>;
  return (
    <div className="h-[620px] rounded-md border border-ink-800 bg-ink-950">
      <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView minZoom={0.2} nodesDraggable nodesConnectable={false} colorMode="dark" proOptions={{ hideAttribution: true }}>
        <Background color="#27303b" gap={20} />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
