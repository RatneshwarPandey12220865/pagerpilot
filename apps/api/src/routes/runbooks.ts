import { audit, db, embedRunbook, schema } from "@pagerpilot/core";
import { desc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { notFound, requireRole } from "../lib";

const Body = z.object({ title: z.string().min(3).max(200), service: z.string().max(80).nullish(), content: z.string().min(20).max(100_000) });

export async function runbookRoutes(app: FastifyInstance) {
  const write = { preHandler: [app.authenticate, requireRole("responder")] };

  app.get("/", { preHandler: app.authenticate }, async () => ({
    runbooks: await db
      .select({ id: schema.runbooks.id, title: schema.runbooks.title, service: schema.runbooks.service, content: schema.runbooks.content, updatedAt: schema.runbooks.updatedAt })
      .from(schema.runbooks)
      .orderBy(desc(schema.runbooks.updatedAt)),
  }));

  app.post("/", write, async (req) => {
    const body = Body.parse(req.body);
    const [rb] = await db.insert(schema.runbooks).values({ ...body, service: body.service || null }).returning({ id: schema.runbooks.id });
    await embedRunbook(rb!.id).catch((err) => req.log.warn({ err }, "runbook embedding failed"));
    await audit(req.user.email, "runbook.create", rb!.id, { title: body.title }, req.ip);
    return { id: rb!.id };
  });

  app.put<{ Params: { id: string } }>("/:id", write, async (req) => {
    const body = Body.parse(req.body);
    const [rb] = await db
      .update(schema.runbooks)
      .set({ ...body, service: body.service || null, updatedAt: new Date() })
      .where(eq(schema.runbooks.id, req.params.id))
      .returning({ id: schema.runbooks.id });
    if (!rb) throw notFound("Runbook");
    await embedRunbook(rb.id).catch((err) => req.log.warn({ err }, "runbook embedding failed"));
    await audit(req.user.email, "runbook.update", rb.id, { title: body.title }, req.ip);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>("/:id", write, async (req) => {
    await db.delete(schema.runbooks).where(eq(schema.runbooks.id, req.params.id));
    await audit(req.user.email, "runbook.delete", req.params.id, {}, req.ip);
    return { ok: true };
  });
}
