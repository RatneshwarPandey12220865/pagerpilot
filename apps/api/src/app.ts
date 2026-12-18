import cors from "@fastify/cors";
import formbody from "@fastify/formbody";
import jwt from "@fastify/jwt";
import rateLimit from "@fastify/rate-limit";
import { env, isProd } from "@pagerpilot/core";
import { Redis } from "ioredis";
import Fastify, { type FastifyRequest } from "fastify";
import rawBody from "fastify-raw-body";
import { ZodError } from "zod";
import { HttpError, type Role } from "./lib";
import { analyticsRoutes } from "./routes/analytics";
import { authRoutes } from "./routes/auth";
import { incidentRoutes } from "./routes/incidents";
import { runbookRoutes } from "./routes/runbooks";
import { settingsRoutes } from "./routes/settings";
import { slackRoutes } from "./routes/slack";
import { webhookRoutes } from "./routes/webhooks";

declare module "@fastify/jwt" {
  interface FastifyJWT {
    payload: { sub: string; email: string; name: string; role: Role };
    user: { sub: string; email: string; name: string; role: Role };
  }
}
declare module "fastify" {
  interface FastifyInstance {
    authenticate: (req: FastifyRequest) => Promise<void>;
  }
}

export async function buildApp() {
  const app = Fastify({ logger: { level: isProd ? "info" : "debug" }, trustProxy: true, bodyLimit: 2 * 1024 * 1024 });
  await app.register(cors, { origin: [env.WEB_ORIGIN], credentials: true });
  await app.register(jwt, { secret: env.JWT_SECRET });
  await app.register(formbody);
  await app.register(rawBody, { global: false, runFirst: true });
  // Own connection that fails fast: if Redis is down, requests skip the limit instead of hanging.
  const limiterRedis = new Redis(env.REDIS_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 1, connectTimeout: 2000 });
  limiterRedis.on("error", () => undefined); // logged by the shared connection; avoid duplicate noise
  await app.register(rateLimit, { max: 600, timeWindow: "1 minute", redis: limiterRedis, skipOnError: true, allowList: (req) => req.url === "/health" });
  app.addHook("onClose", async () => {
    limiterRedis.disconnect();
  });

  app.decorate("authenticate", async (req: FastifyRequest) => {
    try {
      await req.jwtVerify();
    } catch {
      throw new HttpError(401, "Authentication required", "unauthorized");
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) return reply.status(400).send({ error: "validation_error", message: err.issues[0]?.message ?? "Invalid request", issues: err.issues });
    if (err instanceof HttpError) return reply.status(err.statusCode).send({ error: err.code, message: err.message });
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    const message = err instanceof Error ? err.message : "Request failed";
    return reply.status(status).send({ error: "error", message: status >= 500 ? "Internal server error" : message });
  });

  app.get("/health", async () => ({ ok: true }));
  await app.register(authRoutes, { prefix: "/auth" });
  await app.register(webhookRoutes, { prefix: "/webhooks" });
  await app.register(slackRoutes, { prefix: "/slack" });
  await app.register(incidentRoutes);
  await app.register(runbookRoutes, { prefix: "/runbooks" });
  await app.register(settingsRoutes);
  await app.register(analyticsRoutes);
  return app;
}
