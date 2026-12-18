import { appendEvent, audit, db, env, schema, signalIncident, slack, WORKFLOW } from "@pagerpilot/core";
import { and, eq } from "drizzle-orm";
import { HttpError, notFound } from "./lib";

export function describe(kind: string, params: Record<string, unknown>): string {
  const s = String(params.service ?? "");
  if (kind === "restart_service") return `Restart ${s}`;
  if (kind === "rollback_deploy") return `Roll back ${s} to the previous version`;
  if (kind === "scale_service") return `Scale ${s} to ${String(params.replicas)} replicas`;
  return `Turn ${params.enabled ? "on" : "off"} flag "${String(params.flag)}" on ${s}`;
}

/**
 * Approve or reject a proposed remediation (web UI or Slack button).
 * The row update is conditional on status = 'proposed', so double clicks and
 * races between Slack and the web UI resolve to exactly one decision.
 */
export async function decideAction(actionId: string, approved: boolean, by: string, via: "web" | "slack", reason?: string, ip?: string) {
  const [action] = await db
    .update(schema.actions)
    .set({ status: approved ? "approved" : "rejected", decidedBy: by, decidedAt: new Date(), result: reason ?? null })
    .where(and(eq(schema.actions.id, actionId), eq(schema.actions.status, "proposed")))
    .returning();
  if (!action) {
    const [existing] = await db.select({ status: schema.actions.status }).from(schema.actions).where(eq(schema.actions.id, actionId));
    if (!existing) throw notFound("Action");
    throw new HttpError(409, `This proposal is already ${existing.status}`, "already_decided");
  }

  const summary = describe(action.kind, action.params);
  await appendEvent({
    incidentId: action.incidentId,
    kind: approved ? "action_approved" : "action_rejected",
    actor: by,
    title: `${approved ? "Approved" : "Rejected"}: ${summary}`,
    body: reason ?? null,
    data: { actionId, via },
  });
  await audit(by, approved ? "action.approve" : "action.reject", actionId, { incidentId: action.incidentId, kind: action.kind, params: action.params, via, reason }, ip);

  try {
    await signalIncident(action.incidentId, WORKFLOW.signals.decision, { actionId, approved, by });
  } catch (err) {
    await appendEvent({
      incidentId: action.incidentId,
      kind: "note",
      actor: "system",
      title: "The agent workflow is not running, so this decision will not be executed automatically.",
      body: err instanceof Error ? err.message : String(err),
    });
  }

  if (slack.slackEnabled()) {
    const [msg] = await db.select().from(schema.slackMessages).where(eq(schema.slackMessages.actionId, actionId));
    const [incident] = await db.select().from(schema.incidents).where(eq(schema.incidents.id, action.incidentId));
    if (msg && incident) {
      await slack
        .updateMessage(
          msg.channel,
          msg.ts,
          `${approved ? "Approved" : "Rejected"}: ${summary}`,
          slack.decidedBlocks({
            incidentUrl: `${env.WEB_ORIGIN}/incidents/${incident.id}`,
            incidentTitle: `#${incident.number} ${incident.title}`,
            summary,
            decision: approved ? ":white_check_mark: Approved" : ":x: Rejected",
            by,
          }),
        )
        .catch(() => undefined);
    }
  }
  return action;
}
