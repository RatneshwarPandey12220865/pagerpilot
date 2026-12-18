import { env, normalizeAlertmanager, normalizeGeneric, normalizeSentry, safeEqual, type NormalizedAlert } from "@pagerpilot/core";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { ingestAlert } from "../ingest";
import { badRequest, HttpError } from "../lib";

/** Alert sources authenticate with a shared token in `?token=` or the X-PagerPilot-Token header. */
function checkToken(req: FastifyRequest<{ Querystring: { token?: string } }>) {
  const header = req.headers["x-pagerpilot-token"];
  const token = req.query.token ?? (typeof header === "string" ? header : "");
  if (!safeEqual(token, env.INGEST_TOKEN)) throw new HttpError(401, "Invalid ingest token", "unauthorized");
}

export async function webhookRoutes(app: FastifyInstance) {
  const handle = (normalize: (body: unknown) => NormalizedAlert[]) => async (req: FastifyRequest<{ Querystring: { token?: string } }>) => {
    checkToken(req);
    let alerts: NormalizedAlert[];
    try {
      alerts = normalize(req.body);
    } catch (err) {
      throw badRequest(err instanceof Error ? err.message : "Unrecognized payload");
    }
    const results = [];
    for (const a of alerts) results.push(await ingestAlert(a));
    return { results };
  };

  const opts = { config: { rateLimit: { max: 1200, timeWindow: "1 minute" } } };
  app.post("/alertmanager", opts, handle(normalizeAlertmanager));
  app.post("/sentry", opts, handle((b) => [normalizeSentry(b)]));
  app.post("/generic", opts, handle((b) => (Array.isArray(b) ? b.map(normalizeGeneric) : [normalizeGeneric(b)])));
}
