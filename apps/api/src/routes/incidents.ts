import {
  appendEvent,
  audit,
  createRedisConnection,
  db,
  incidentChannel,
  schema,
  setIncidentStatus,
  signalIncident,
  temporal,
  incidentWorkflowId,
  WORKFLOW,
  redis,
} from "@pagerpilot/core";
import { and, asc, desc, eq, gt, inArray, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { decideAction } from "../decisions";
import { resolveIncident, startAgent } from "../ingest";
import { HttpError, notFound, requireRole, type Role } from "../lib";

const haltKey = (incidentId: string) => `incident:${incidentId}:halt`;

async function getIncident(id: string) {
  const [incident] = await db.select().from(schema.incidents).where(eq(schema.incidents.id, id));
  if (!incident) throw notFound("Incident");
  return incident;
}

export async function incidentRoutes(app: FastifyInstance) {
  const auth = { preHandler: app.authenticate };
  const responder = { preHandler: [app.authenticate, requireRole("responder")] };

  app.get("/incidents", auth, async (req) => {
    const q = z
      .object({
        status: z.enum(["open", "resolved", "all"]).default("open"),
        service: z.string().optional(),
        page: z.coerce.number().int().min(1).default(1),
      })
      .parse(req.query);
    const where: SQL[] = [];
    if (q.status === "open") where.push(sql`${schema.incidents.status} <> 'resolved'`);
    if (q.status === "resolved") where.push(eq(schema.incidents.status, "resolved"));
    if (q.service) where.push(eq(schema.incidents.service, q.service));
    const rows = await db
      .select()
      .from(schema.incidents)
      .where(where.length ? and(...where) : undefined)
      .orderBy(desc(schema.incidents.createdAt))
      .limit(50)
      .offset((q.page - 1) * 50);
    const pending = rows.length
      ? await db
          .select({ incidentId: schema.actions.incidentId, n: sql<number>`count(*)::int` })
          .from(schema.actions)
          .where(and(inArray(schema.actions.incidentId, rows.map((r) => r.id)), eq(schema.actions.status, "proposed")))
          .groupBy(schema.actions.incidentId)
      : [];
    return { incidents: rows.map((r) => ({ ...r, pendingApprovals: pending.find((p) => p.incidentId === r.id)?.n ?? 0 })) };
  });

  app.get<{ Params: { id: string } }>("/incidents/:id", auth, async (req) => {
    const incident = await getIncident(req.params.id);
    const [alerts, actions, [postmortem]] = await Promise.all([
      db.select().from(schema.alerts).where(eq(schema.alerts.incidentId, incident.id)).orderBy(asc(schema.alerts.startsAt)),
      db.select().from(schema.actions).where(eq(schema.actions.incidentId, incident.id)).orderBy(asc(schema.actions.createdAt)),
      db.select().from(schema.postmortems).where(eq(schema.postmortems.incidentId, incident.id)),
    ]);
    return { incident, alerts, actions, postmortem: postmortem ?? null };
  });

  app.get<{ Params: { id: string } }>("/incidents/:id/events", auth, async (req) => ({
    events: await db.select().from(schema.incidentEvents).where(eq(schema.incidentEvents.incidentId, req.params.id)).orderBy(asc(schema.incidentEvents.seq)),
  }));

  /**
   * Live timeline over SSE. Replays everything after `after` (a seq), then streams new
   * events from Redis pub/sub. EventSource cannot send headers, so the JWT comes in `?token=`.
   */
  app.get<{ Params: { id: string }; Querystring: { token?: string; after?: string } }>("/incidents/:id/stream", async (req, reply) => {
    try {
      app.jwt.verify<{ sub: string; role: Role }>(req.query.token ?? "");
    } catch {
      throw new HttpError(401, "Invalid token");
    }
    await getIncident(req.params.id);
    const after = Number(req.query.after ?? 0) || 0;

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "Access-Control-Allow-Origin": req.headers.origin ?? "*",
    });
    const send = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);

    // Subscribe first, then replay, so nothing falls between the two; the client dedupes by seq.
    const sub = createRedisConnection();
    await sub.subscribe(incidentChannel(req.params.id));
    sub.on("message", (_ch, msg) => res.write(`data: ${msg}\n\n`));
    const backlog = await db
      .select()
      .from(schema.incidentEvents)
      .where(and(eq(schema.incidentEvents.incidentId, req.params.id), gt(schema.incidentEvents.seq, after)))
      .orderBy(asc(schema.incidentEvents.seq));
    for (const e of backlog) send(e);

    const ping = setInterval(() => res.write(": ping\n\n"), 15_000);
    req.raw.on("close", () => {
      clearInterval(ping);
      void sub.quit();
    });
  });

  /** Declare an incident by hand (no alert). */
  app.post("/incidents", responder, async (req) => {
    const body = z.object({ title: z.string().min(3).max(200), service: z.string().min(1).max(80), severity: z.enum(["critical", "high", "warning", "info"]) }).parse(req.body);
    await db.insert(schema.services).values({ name: body.service }).onConflictDoNothing();
    const [incident] = await db.insert(schema.incidents).values(body).returning();
    await appendEvent({ incidentId: incident!.id, kind: "note", actor: req.user.email, title: "Incident declared manually" });
    await audit(req.user.email, "incident.declare", incident!.id, body, req.ip);
    await startAgent(incident!.id);
    return { incident };
  });

  app.post<{ Params: { id: string } }>("/incidents/:id/ack", responder, async (req) => {
    const incident = await getIncident(req.params.id);
    if (!incident.acknowledgedAt) {
      await db.update(schema.incidents).set({ acknowledgedAt: new Date(), acknowledgedBy: req.user.email }).where(eq(schema.incidents.id, incident.id));
      await appendEvent({ incidentId: incident.id, kind: "note", actor: req.user.email, title: `Acknowledged by ${req.user.name}` });
      await audit(req.user.email, "incident.ack", incident.id, {}, req.ip);
    }
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>("/incidents/:id/resolve", responder, async (req) => {
    const incident = await getIncident(req.params.id);
    if (incident.status === "resolved") return { ok: true };
    const { note } = z.object({ note: z.string().max(2000).optional() }).parse(req.body ?? {});
    await appendEvent({ incidentId: incident.id, kind: "note", actor: req.user.email, title: `Marked resolved by ${req.user.name}`, body: note ?? null });
    await audit(req.user.email, "incident.resolve", incident.id, { note }, req.ip);
    await resolveIncident(incident.id, req.user.email);
    return { ok: true };
  });

  /** Stop the agent on this incident: the running investigation exits at its next step, the workflow stands down. */
  app.post<{ Params: { id: string } }>("/incidents/:id/halt", responder, async (req) => {
    const incident = await getIncident(req.params.id);
    await redis().set(haltKey(incident.id), req.user.email, "EX", 7 * 86_400);
    await appendEvent({ incidentId: incident.id, kind: "note", actor: req.user.email, title: `Agent halted by ${req.user.name}` });
    await audit(req.user.email, "incident.halt", incident.id, {}, req.ip);
    try {
      await signalIncident(incident.id, WORKFLOW.signals.halt, { by: req.user.email });
    } catch {
      await setIncidentStatus(incident.id, "escalated", req.user.email);
    }
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>("/incidents/:id/notes", responder, async (req) => {
    const incident = await getIncident(req.params.id);
    const { text } = z.object({ text: z.string().min(1).max(4000) }).parse(req.body);
    const event = await appendEvent({ incidentId: incident.id, kind: "note", actor: req.user.email, title: text.slice(0, 200), body: text.length > 200 ? text : null });
    return { event };
  });

  /** Ask Temporal what the workflow is doing right now (phase, pending decisions). */
  app.get<{ Params: { id: string } }>("/incidents/:id/workflow", auth, async (req) => {
    try {
      const handle = (await temporal()).workflow.getHandle(incidentWorkflowId(req.params.id));
      const [description, state] = await Promise.all([handle.describe(), handle.query(WORKFLOW.queries.state).catch(() => null)]);
      return { status: description.status.name, state };
    } catch (err) {
      return { status: "UNKNOWN", state: null, error: err instanceof Error ? err.message : String(err) };
    }
  });

  app.post<{ Params: { id: string } }>("/actions/:id/decision", responder, async (req) => {
    const body = z.object({ approved: z.boolean(), reason: z.string().max(1000).optional() }).parse(req.body);
    const action = await decideAction(req.params.id, body.approved, req.user.email, "web", body.reason, req.ip);
    return { action };
  });

  app.get("/audit", { preHandler: [app.authenticate, requireRole("responder")] }, async (req) => {
    const { before } = z.object({ before: z.coerce.number().int().optional() }).parse(req.query);
    const rows = await db
      .select()
      .from(schema.auditLog)
      .where(before ? sql`${schema.auditLog.id} < ${before}` : undefined)
      .orderBy(desc(schema.auditLog.id))
      .limit(100);
    return { entries: rows };
  });
}
