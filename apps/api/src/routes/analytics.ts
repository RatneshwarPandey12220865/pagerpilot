import { db, noisyServices, schema, toolStats } from "@pagerpilot/core";
import { and, count, gte, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

export async function analyticsRoutes(app: FastifyInstance) {
  app.get("/analytics", { preHandler: app.authenticate }, async (req) => {
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).parse(req.query);
    const since = new Date(Date.now() - days * 86_400_000);
    const inRange = gte(schema.incidents.createdAt, since);

    const [perDay, byService, totals, actionStats, tools, noisy] = await Promise.all([
      db
        .select({ day: sql<string>`to_char(date_trunc('day', ${schema.incidents.createdAt}), 'YYYY-MM-DD')`, incidents: count() })
        .from(schema.incidents)
        .where(inRange)
        .groupBy(sql`1`)
        .orderBy(sql`1`),
      db.select({ service: schema.incidents.service, incidents: count() }).from(schema.incidents).where(inRange).groupBy(schema.incidents.service).orderBy(sql`2 desc`).limit(10),
      db
        .select({
          incidents: count(),
          resolved: sql<number>`count(*) filter (where ${schema.incidents.status} = 'resolved')::int`,
          mttaSec: sql<number | null>`extract(epoch from avg(${schema.incidents.acknowledgedAt} - ${schema.incidents.createdAt}))::int`,
          mttmSec: sql<number | null>`extract(epoch from avg(${schema.incidents.mitigatedAt} - ${schema.incidents.createdAt}))::int`,
          mttrSec: sql<number | null>`extract(epoch from avg(${schema.incidents.resolvedAt} - ${schema.incidents.createdAt}))::int`,
          avgConfidence: sql<number | null>`avg(${schema.incidents.confidence})::real`,
          tokens: sql<number>`coalesce(sum(${schema.incidents.llmInputTokens} + ${schema.incidents.llmOutputTokens}), 0)::bigint`,
        })
        .from(schema.incidents)
        .where(inRange),
      db
        .select({ status: schema.actions.status, n: count() })
        .from(schema.actions)
        .where(and(gte(schema.actions.createdAt, since)))
        .groupBy(schema.actions.status),
      toolStats(days).catch(() => null),
      noisyServices(days).catch(() => null),
    ]);
    return { days, totals: totals[0], perDay, byService, actions: actionStats, tools, noisyServices: noisy };
  });
}
