import { eq, sql } from "drizzle-orm";
import { db, schema } from "./db/client";
import type { EventKind, IncidentEvent, IncidentStatus } from "./db/schema";
import { INCIDENTS_CHANNEL, incidentChannel, redis } from "./redis";

export interface NewEvent {
  incidentId: string;
  kind: EventKind;
  actor: string;
  title: string;
  body?: string | null;
  data?: Record<string, unknown>;
  parentId?: string | null;
}

/** Append to the incident timeline and fan out to live viewers. */
export async function appendEvent(e: NewEvent): Promise<IncidentEvent> {
  const [row] = await db
    .insert(schema.incidentEvents)
    .values({ ...e, body: e.body ?? null, data: e.data ?? {}, parentId: e.parentId ?? null })
    .returning();
  await redis().publish(incidentChannel(e.incidentId), JSON.stringify(row));
  return row!;
}

const STATUS_TIMESTAMPS: Partial<Record<IncidentStatus, "mitigatedAt" | "resolvedAt">> = {
  monitoring: "mitigatedAt",
  resolved: "resolvedAt",
};

export async function setIncidentStatus(incidentId: string, status: IncidentStatus, actor: string, note?: string) {
  const [current] = await db.select({ status: schema.incidents.status }).from(schema.incidents).where(eq(schema.incidents.id, incidentId));
  if (!current || current.status === status) return;
  const stamp = STATUS_TIMESTAMPS[status];
  await db
    .update(schema.incidents)
    .set({ status, updatedAt: new Date(), ...(stamp ? { [stamp]: sql`coalesce(${schema.incidents[stamp]}, now())` } : {}) })
    .where(eq(schema.incidents.id, incidentId));
  await appendEvent({ incidentId, kind: "status", actor, title: `Status: ${status.replace("_", " ")}`, body: note, data: { from: current.status, to: status } });
  await redis().publish(INCIDENTS_CHANNEL, incidentId);
}
