import { audit, db, env, getSettings, schema, slack, temporal } from "@pagerpilot/core";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { HttpError, requireRole } from "../lib";

export async function settingsRoutes(app: FastifyInstance) {
  app.get("/settings", { preHandler: app.authenticate }, async () => {
    const s = await getSettings();
    return { settings: s, slackConfigured: slack.slackEnabled() && Boolean(env.SLACK_SIGNING_SECRET), runtimeBackend: env.RUNTIME_BACKEND };
  });

  app.put("/settings", { preHandler: [app.authenticate, requireRole("admin")] }, async (req) => {
    const body = z.object({ autonomy: z.enum(["observe", "suggest", "auto_low_risk"]), slackChannel: z.string().max(80).nullish() }).parse(req.body);
    await db
      .update(schema.settings)
      .set({ autonomy: body.autonomy, slackChannel: body.slackChannel || null, updatedBy: req.user.email, updatedAt: new Date() })
      .where(eq(schema.settings.id, 1));
    await audit(req.user.email, "settings.update", "settings", body, req.ip);
    return { settings: await getSettings() };
  });

  /**
   * The kill switch. Any responder can turn it ON (stopping every investigation at its
   * next step and blocking all remediation, even approved ones); only an admin can turn it off.
   */
  app.post("/settings/kill-switch", { preHandler: [app.authenticate, requireRole("responder")] }, async (req) => {
    const { on } = z.object({ on: z.boolean() }).parse(req.body);
    if (!on && req.user.role !== "admin") throw new HttpError(403, "Only an admin can turn the kill switch off", "forbidden");
    await getSettings();
    await db.update(schema.settings).set({ killSwitch: on, updatedBy: req.user.email, updatedAt: new Date() }).where(eq(schema.settings.id, 1));
    await audit(req.user.email, on ? "kill_switch.on" : "kill_switch.off", "settings", {}, req.ip);
    return { settings: await getSettings() };
  });

  /** Reachability of the moving parts, for the settings page. */
  app.get("/integrations/status", { preHandler: app.authenticate }, async () => {
    const check = async (fn: () => Promise<unknown>) => {
      try {
        return { ok: true, detail: await fn() };
      } catch (err) {
        return { ok: false, detail: err instanceof Error ? err.message : String(err) };
      }
    };
    const [mcp, temporalStatus] = await Promise.all([
      check(async () => {
        const res = await fetch(`${env.MCP_URL}/health`, { signal: AbortSignal.timeout(3000) });
        return ((await res.json()) as { servers: string[] }).servers;
      }),
      check(async () => {
        const c = await temporal();
        await c.workflowService.getSystemInfo({});
        return env.TEMPORAL_ADDRESS;
      }),
    ]);
    return {
      mcp,
      temporal: temporalStatus,
      github: { ok: Boolean(env.GITHUB_TOKEN && env.GITHUB_REPO), detail: env.GITHUB_REPO ?? "not configured" },
      sentry: { ok: Boolean(env.SENTRY_TOKEN && env.SENTRY_ORG), detail: env.SENTRY_ORG ?? "not configured" },
      embeddings: { ok: Boolean(env.VOYAGE_API_KEY), detail: env.VOYAGE_API_KEY ? env.EMBEDDING_MODEL : "keyword search fallback" },
      clickhouse: { ok: Boolean(env.CLICKHOUSE_URL), detail: env.CLICKHOUSE_URL ? "connected" : "not configured" },
    };
  });
}
