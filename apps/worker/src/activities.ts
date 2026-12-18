import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { Context } from "@temporalio/activity";
import {
  appendEvent,
  audit,
  db,
  env,
  getSettings,
  rememberIncident,
  schema,
  setIncidentStatus,
  slack,
  type ActionKind,
  type Autonomy,
  type IncidentStatus,
  type PostmortemData,
} from "@pagerpilot/core";
import { and, asc, eq } from "drizzle-orm";
import * as z from "zod/v4";
import { investigate as runInvestigation, type InvestigationResult } from "./agent/investigate";
import { describeAction } from "./agent/tools";
import { McpHub } from "./mcp";

/**
 * Temporal activities: everything with side effects. Workflows only orchestrate.
 */
const anthropic = new Anthropic();
const incidentUrl = (id: string) => `${env.WEB_ORIGIN}/incidents/${id}`;

export async function setStatus(incidentId: string, status: IncidentStatus, actor: string): Promise<void> {
  await setIncidentStatus(incidentId, status, actor);
}

export async function note(incidentId: string, title: string, body?: string): Promise<void> {
  await appendEvent({ incidentId, kind: "note", actor: "system", title, body: body ?? null });
}

export async function getPolicy(): Promise<{ killSwitch: boolean; autonomy: Autonomy }> {
  const s = await getSettings();
  return { killSwitch: s.killSwitch, autonomy: s.autonomy };
}

export async function investigate(incidentId: string): Promise<InvestigationResult> {
  const ctx = Context.current();
  // Heartbeat on a timer too: a single model turn can take a while.
  const timer = setInterval(() => ctx.heartbeat(), 20_000);
  try {
    return await runInvestigation(incidentId, { heartbeat: (d) => ctx.heartbeat(d) });
  } finally {
    clearInterval(timer);
  }
}

async function loadAction(actionId: string) {
  const [row] = await db
    .select({ action: schema.actions, incident: schema.incidents })
    .from(schema.actions)
    .innerJoin(schema.incidents, eq(schema.incidents.id, schema.actions.incidentId))
    .where(eq(schema.actions.id, actionId));
  if (!row) throw new Error(`Action ${actionId} not found`);
  return row;
}

async function updateSlack(actionId: string, decision: string, by: string) {
  if (!slack.slackEnabled()) return;
  const [msg] = await db.select().from(schema.slackMessages).where(eq(schema.slackMessages.actionId, actionId));
  if (!msg) return;
  const { action, incident } = await loadAction(actionId);
  const summary = describeAction(action.kind, action.params);
  await slack
    .updateMessage(msg.channel, msg.ts, `${decision}: ${summary}`, slack.decidedBlocks({ incidentUrl: incidentUrl(incident.id), incidentTitle: `#${incident.number} ${incident.title}`, summary, decision, by }))
    .catch(() => undefined);
}

/** Ask a human. The decision comes back as a workflow signal from the API (web UI or Slack button). */
export async function requestApproval(incidentId: string, actionId: string): Promise<void> {
  const settings = await getSettings();
  if (!slack.slackEnabled() || !settings.slackChannel) return;
  const [existing] = await db.select().from(schema.slackMessages).where(eq(schema.slackMessages.actionId, actionId));
  if (existing) return; // activity retry
  const { action, incident } = await loadAction(actionId);
  const summary = describeAction(action.kind, action.params);
  const res = await slack.postMessage(
    settings.slackChannel,
    `Approval needed: ${summary}`,
    slack.approvalBlocks({ incidentUrl: incidentUrl(incidentId), incidentTitle: `#${incident.number} ${incident.title}`, actionId, summary, rationale: action.rationale, risk: action.risk }),
  );
  await db.insert(schema.slackMessages).values({ actionId, incidentId, channel: res.channel, ts: res.ts }).onConflictDoNothing();
}

export async function autoApprove(actionId: string): Promise<void> {
  const by = "policy:auto_low_risk";
  const [updated] = await db
    .update(schema.actions)
    .set({ status: "approved", decidedBy: by, decidedAt: new Date() })
    .where(and(eq(schema.actions.id, actionId), eq(schema.actions.status, "proposed")))
    .returning();
  if (!updated) return;
  await appendEvent({ incidentId: updated.incidentId, kind: "action_approved", actor: by, title: `Auto-approved: ${describeAction(updated.kind, updated.params)}`, parentId: null, data: { actionId } });
  await audit(by, "action.approve", actionId, { incidentId: updated.incidentId, risk: updated.risk });
}

export async function expireAction(actionId: string): Promise<void> {
  const [updated] = await db
    .update(schema.actions)
    .set({ status: "expired" })
    .where(and(eq(schema.actions.id, actionId), eq(schema.actions.status, "proposed")))
    .returning();
  if (!updated) return;
  await appendEvent({ incidentId: updated.incidentId, kind: "note", actor: "system", title: `Proposal expired without a decision: ${describeAction(updated.kind, updated.params)}` });
  await updateSlack(actionId, "Expired", "timeout");
}

export async function markActionBlocked(actionId: string, reason: string): Promise<void> {
  const [updated] = await db
    .update(schema.actions)
    .set({ status: "blocked", result: reason })
    .where(and(eq(schema.actions.id, actionId), eq(schema.actions.status, "proposed")))
    .returning();
  if (!updated) return;
  await appendEvent({ incidentId: updated.incidentId, kind: "action_blocked", actor: "system", title: `Blocked: ${describeAction(updated.kind, updated.params)}`, body: reason, data: { actionId } });
}

const TOOL_FOR: Record<ActionKind, string> = {
  restart_service: "restart_service",
  rollback_deploy: "rollback_deploy",
  scale_service: "scale_service",
  toggle_feature_flag: "toggle_feature_flag",
};

/**
 * Run an approved action through the runtime MCP server. Never retried by Temporal:
 * a production change must not run twice by accident.
 */
export async function executeAction(actionId: string): Promise<boolean> {
  const { action } = await loadAction(actionId);
  const summary = describeAction(action.kind, action.params);
  if (action.status !== "approved") return false;

  // The kill switch wins even after approval.
  if ((await getSettings()).killSwitch) {
    await db.update(schema.actions).set({ status: "blocked", result: "Kill switch is on" }).where(eq(schema.actions.id, actionId));
    await appendEvent({ incidentId: action.incidentId, kind: "action_blocked", actor: "system", title: `Blocked by kill switch: ${summary}`, data: { actionId } });
    await audit("system", "action.blocked", actionId, { reason: "kill_switch" });
    return false;
  }

  await db.update(schema.actions).set({ status: "executing" }).where(eq(schema.actions.id, actionId));
  const hub = await McpHub.connect(["runtime"]);
  try {
    const r = hub.unavailable.length ? { text: `Runtime MCP server unavailable: ${hub.unavailable[0]!.error}`, isError: true } : await hub.call(TOOL_FOR[action.kind], action.params);
    const ok = !r.isError;
    await db
      .update(schema.actions)
      .set({ status: ok ? "succeeded" : "failed", executedAt: new Date(), result: r.text.slice(0, 4000) })
      .where(eq(schema.actions.id, actionId));
    await appendEvent({
      incidentId: action.incidentId,
      kind: ok ? "action_executed" : "action_failed",
      actor: "agent",
      title: `${ok ? "Executed" : "Failed"}: ${summary}`,
      body: r.text.slice(0, 2000),
      parentId: null,
      data: { actionId },
    });
    await audit("agent", ok ? "action.execute" : "action.execute_failed", actionId, { incidentId: action.incidentId, kind: action.kind, params: action.params, decidedBy: action.decidedBy });
    return ok;
  } finally {
    await hub.close();
  }
}

/** Wait (up to 10 minutes) for every alert on the incident to resolve. */
export async function verifyRecovery(incidentId: string): Promise<boolean> {
  const ctx = Context.current();
  const deadline = Date.now() + 10 * 60_000;
  while (Date.now() < deadline) {
    const rows = await db.select({ status: schema.alerts.status }).from(schema.alerts).where(eq(schema.alerts.incidentId, incidentId));
    if (rows.length && rows.every((r) => r.status === "resolved")) {
      await appendEvent({ incidentId, kind: "note", actor: "agent", title: "All alerts resolved after the fix." });
      return true;
    }
    ctx.heartbeat();
    await new Promise((r) => setTimeout(r, 15_000));
  }
  await appendEvent({ incidentId, kind: "note", actor: "agent", title: "Alerts still firing 10 minutes after the fix." });
  return false;
}

// ---------- postmortem ----------

const Postmortem = z.object({
  summary: z.string().describe("Two or three sentences a non-engineer can follow"),
  impact: z.string().describe("Who and what was affected, for how long, with numbers where known"),
  rootCause: z.string(),
  detection: z.string().describe("How the problem was detected and how quickly"),
  resolution: z.string().describe("What fixed it and who approved it"),
  timeline: z.array(z.object({ at: z.string().describe("ISO timestamp"), event: z.string() })).describe("Key moments only, 5-12 entries"),
  whatWentWell: z.array(z.string()),
  whatWentWrong: z.array(z.string()),
  actionItems: z.array(z.object({ title: z.string(), owner: z.string().describe("A team or role, never a person's name"), priority: z.enum(["P1", "P2", "P3"]) })),
});

function toMarkdown(incident: { number: number; title: string }, p: PostmortemData): string {
  const list = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x}`).join("\n") : "- None noted");
  return `# Postmortem: #${incident.number} ${incident.title}

## Summary
${p.summary}

## Impact
${p.impact}

## Root cause
${p.rootCause}

## Detection
${p.detection}

## Resolution
${p.resolution}

## Timeline (UTC)
${p.timeline.map((t) => `- **${t.at}** ${t.event}`).join("\n")}

## What went well
${list(p.whatWentWell)}

## What went wrong
${list(p.whatWentWrong)}

## Action items
| Priority | Item | Owner |
| --- | --- | --- |
${p.actionItems.map((a) => `| ${a.priority} | ${a.title} | ${a.owner} |`).join("\n")}
`;
}

export async function writePostmortem(incidentId: string): Promise<void> {
  const [incident] = await db.select().from(schema.incidents).where(eq(schema.incidents.id, incidentId));
  if (!incident) return;
  const [events, actions, alerts] = await Promise.all([
    db.select().from(schema.incidentEvents).where(eq(schema.incidentEvents.incidentId, incidentId)).orderBy(asc(schema.incidentEvents.seq)),
    db.select().from(schema.actions).where(eq(schema.actions.incidentId, incidentId)),
    db.select().from(schema.alerts).where(eq(schema.alerts.incidentId, incidentId)),
  ]);
  const timeline = events
    .filter((e) => e.kind !== "tool_call")
    .map((e) => `${e.at.toISOString()} [${e.kind}] (${e.actor}) ${e.title}${e.body ? ` :: ${e.body.slice(0, 400)}` : ""}`)
    .join("\n");

  const response = await anthropic.beta.messages.parse({
    model: env.AGENT_MODEL,
    max_tokens: 16000,
    system: "You write blameless incident postmortems for engineering teams. Be factual and specific, use only the record provided, and never blame individuals.",
    messages: [
      {
        role: "user",
        content: `Incident #${incident.number}: ${incident.title}
Service: ${incident.service}, severity ${incident.severity}
Opened ${incident.createdAt.toISOString()}, mitigated ${incident.mitigatedAt?.toISOString() ?? "n/a"}, resolved ${incident.resolvedAt?.toISOString() ?? "n/a"}
Root cause (agent, confidence ${incident.confidence ?? "n/a"}): ${incident.rootCause ?? "not determined"}

Alerts:
${alerts.map((a) => `- ${a.title} [${a.status}] ${a.startsAt.toISOString()} -> ${a.endsAt?.toISOString() ?? "open"}`).join("\n")}

Remediation actions:
${actions.map((a) => `- ${describeAction(a.kind, a.params)}: ${a.status}, decided by ${a.decidedBy ?? "nobody"}; result: ${a.result?.slice(0, 200) ?? "-"}`).join("\n") || "- none"}

Timeline record:
${timeline}`,
      },
    ],
    thinking: { type: "adaptive" },
    output_config: { effort: "medium", format: betaZodOutputFormat(Postmortem) },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
  });
  if (response.stop_reason === "refusal" || !response.parsed_output) {
    await note(incidentId, "Postmortem could not be generated.");
    return;
  }
  const data = response.parsed_output as PostmortemData;
  const markdown = toMarkdown(incident, data);
  await db.insert(schema.postmortems).values({ incidentId, markdown, data }).onConflictDoUpdate({ target: schema.postmortems.incidentId, set: { markdown, data } });
  await appendEvent({ incidentId, kind: "postmortem", actor: "agent", title: "Postmortem drafted", body: data.summary });

  const settings = await getSettings();
  if (slack.slackEnabled() && settings.slackChannel) {
    await slack.postMessage(settings.slackChannel, `Postmortem for #${incident.number} ${incident.title}: ${data.summary}\n${incidentUrl(incidentId)}`).catch(() => undefined);
  }
}

/** Embed the resolved incident so future investigations can recall it. */
export async function rememberResolvedIncident(incidentId: string): Promise<void> {
  const [incident] = await db.select().from(schema.incidents).where(eq(schema.incidents.id, incidentId));
  if (!incident?.rootCause) return;
  const fixes = await db
    .select()
    .from(schema.actions)
    .where(and(eq(schema.actions.incidentId, incidentId), eq(schema.actions.status, "succeeded")));
  const content = `${incident.title}\nService: ${incident.service}\nRoot cause: ${incident.rootCause}\nSummary: ${incident.summary ?? ""}\nFix: ${
    fixes.map((f) => describeAction(f.kind, f.params)).join("; ") || "none recorded"
  }`;
  await rememberIncident(incidentId, content);
}
