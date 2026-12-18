import {
  appendEvent,
  db,
  decideGrouping,
  env,
  maxSeverity,
  OPEN_STATUSES,
  recordAlertEvent,
  redis,
  INCIDENTS_CHANNEL,
  schema,
  setIncidentStatus,
  signalIncident,
  startIncidentWorkflow,
  WORKFLOW,
  type NewEvent,
  type NormalizedAlert,
} from "@pagerpilot/core";
import { and, desc, eq, inArray, sql } from "drizzle-orm";

export type IngestOutcome = { fingerprint: string; decision: "created" | "attached" | "duplicate" | "resolved" | "ignored"; incidentId: string | null };

/**
 * Turn one normalized alert into incident state. Per-service advisory locks make
 * concurrent webhooks for the same service group deterministically.
 * Side effects outside Postgres (timeline fan-out, Temporal) run after commit.
 */
export async function ingestAlert(alert: NormalizedAlert): Promise<IngestOutcome> {
  const after: NewEvent[] = [];
  let startWorkflowFor: string | null = null;
  let resolvedIncident: string | null = null;

  const outcome = await db.transaction(async (tx): Promise<IngestOutcome> => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${alert.service}))`);

    if (alert.status === "resolved") {
      const [row] = await tx
        .select()
        .from(schema.alerts)
        .where(and(eq(schema.alerts.fingerprint, alert.fingerprint), eq(schema.alerts.status, "firing")))
        .orderBy(desc(schema.alerts.lastSeenAt))
        .limit(1);
      if (!row) return { fingerprint: alert.fingerprint, decision: "ignored", incidentId: null };
      await tx.update(schema.alerts).set({ status: "resolved", endsAt: alert.endsAt ?? new Date(), lastSeenAt: new Date() }).where(eq(schema.alerts.id, row.id));
      if (row.incidentId) {
        after.push({ incidentId: row.incidentId, kind: "alert_resolved", actor: alert.source, title: `Resolved: ${row.title}`, data: { fingerprint: alert.fingerprint } });
        const [{ firing }] = (await tx
          .select({ firing: sql<number>`count(*)::int` })
          .from(schema.alerts)
          .where(and(eq(schema.alerts.incidentId, row.incidentId), eq(schema.alerts.status, "firing")))) as [{ firing: number }];
        if (firing === 0) resolvedIncident = row.incidentId;
      }
      return { fingerprint: alert.fingerprint, decision: "resolved", incidentId: row.incidentId };
    }

    const open = await tx
      .select({ id: schema.incidents.id, service: schema.incidents.service, createdAt: schema.incidents.createdAt })
      .from(schema.incidents)
      .where(inArray(schema.incidents.status, OPEN_STATUSES));
    const fps = open.length
      ? await tx
          .select({ incidentId: schema.alerts.incidentId, fingerprint: schema.alerts.fingerprint })
          .from(schema.alerts)
          .where(inArray(schema.alerts.incidentId, open.map((o) => o.id)))
      : [];
    const refs = open.map((o) => ({ ...o, fingerprints: fps.filter((f) => f.incidentId === o.id).map((f) => f.fingerprint) }));
    const decision = decideGrouping(alert, refs, new Date(), env.GROUP_WINDOW_MINUTES);

    const values = {
      source: alert.source,
      fingerprint: alert.fingerprint,
      status: alert.status,
      severity: alert.severity,
      title: alert.title,
      service: alert.service,
      labels: alert.labels,
      annotations: alert.annotations,
      startsAt: alert.startsAt,
      endsAt: alert.endsAt,
    };

    if (decision.type === "duplicate") {
      await tx
        .update(schema.alerts)
        .set({ occurrences: sql`${schema.alerts.occurrences} + 1`, lastSeenAt: new Date(), status: "firing" })
        .where(and(eq(schema.alerts.fingerprint, alert.fingerprint), eq(schema.alerts.incidentId, decision.incidentId)));
      return { fingerprint: alert.fingerprint, decision: "duplicate", incidentId: decision.incidentId };
    }

    if (decision.type === "attach") {
      const [incident] = await tx.select({ severity: schema.incidents.severity }).from(schema.incidents).where(eq(schema.incidents.id, decision.incidentId));
      await tx.insert(schema.alerts).values({ ...values, incidentId: decision.incidentId });
      await tx
        .update(schema.incidents)
        .set({ alertCount: sql`${schema.incidents.alertCount} + 1`, severity: maxSeverity(incident!.severity, alert.severity), updatedAt: new Date() })
        .where(eq(schema.incidents.id, decision.incidentId));
      after.push({ incidentId: decision.incidentId, kind: "alert", actor: alert.source, title: alert.title, data: { severity: alert.severity, labels: alert.labels } });
      return { fingerprint: alert.fingerprint, decision: "attached", incidentId: decision.incidentId };
    }

    await tx.insert(schema.services).values({ name: alert.service }).onConflictDoNothing();
    const [incident] = await tx.insert(schema.incidents).values({ title: alert.title, severity: alert.severity, service: alert.service }).returning();
    await tx.insert(schema.alerts).values({ ...values, incidentId: incident!.id });
    after.push({ incidentId: incident!.id, kind: "alert", actor: alert.source, title: alert.title, data: { severity: alert.severity, labels: alert.labels, annotations: alert.annotations } });
    startWorkflowFor = incident!.id;
    return { fingerprint: alert.fingerprint, decision: "created", incidentId: incident!.id };
  });

  for (const e of after) await appendEvent(e);
  if (outcome.incidentId) await redis().publish(INCIDENTS_CHANNEL, outcome.incidentId);

  if (startWorkflowFor) await startAgent(startWorkflowFor);
  if (resolvedIncident) await resolveIncident(resolvedIncident, alert.source);

  void recordAlertEvent({
    source: alert.source,
    service: alert.service,
    fingerprint: alert.fingerprint,
    status: alert.status,
    severity: alert.severity,
    decision: outcome.decision,
    incident_id: outcome.incidentId ?? "",
  });
  return outcome;
}

export async function startAgent(incidentId: string) {
  try {
    const workflowId = await startIncidentWorkflow(incidentId);
    await db.update(schema.incidents).set({ workflowId }).where(eq(schema.incidents.id, incidentId));
  } catch (err) {
    await appendEvent({
      incidentId,
      kind: "note",
      actor: "system",
      title: "Could not start the agent. A human needs to take this incident.",
      body: err instanceof Error ? err.message : String(err),
    });
    await setIncidentStatus(incidentId, "escalated", "system");
  }
}

/** Prefer telling the workflow (it writes the postmortem); fall back to updating the row directly. */
export async function resolveIncident(incidentId: string, by: string) {
  try {
    await signalIncident(incidentId, WORKFLOW.signals.resolved, { by });
  } catch {
    await setIncidentStatus(incidentId, "resolved", by);
  }
}
