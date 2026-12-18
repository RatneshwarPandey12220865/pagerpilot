import { audit, db, schema } from "@pagerpilot/core";
import bcrypt from "bcryptjs";
import { count, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { HttpError, requireRole } from "../lib";

export async function authRoutes(app: FastifyInstance) {
  const sign = (u: typeof schema.users.$inferSelect) => app.jwt.sign({ sub: u.id, email: u.email, name: u.name, role: u.role }, { expiresIn: "12h" });

  /** The first account becomes admin; later sign-ups are viewers until an admin promotes them. */
  app.post("/register", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const body = z.object({ name: z.string().min(1).max(80), email: z.string().email(), password: z.string().min(8).max(200) }).parse(req.body);
    const email = body.email.toLowerCase();
    const [existing] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email));
    if (existing) throw new HttpError(409, "An account with this email already exists", "email_taken");
    const [{ n }] = (await db.select({ n: count() }).from(schema.users)) as [{ n: number }];
    const [user] = await db
      .insert(schema.users)
      .values({ email, name: body.name, passwordHash: await bcrypt.hash(body.password, 11), role: n === 0 ? "admin" : "viewer" })
      .returning();
    await audit(email, "user.register", user!.id, { role: user!.role }, req.ip);
    return { token: sign(user!), user: { id: user!.id, name: user!.name, email: user!.email, role: user!.role } };
  });

  app.post("/login", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const body = z.object({ email: z.string().email(), password: z.string() }).parse(req.body);
    const [user] = await db.select().from(schema.users).where(eq(schema.users.email, body.email.toLowerCase()));
    if (!user || !(await bcrypt.compare(body.password, user.passwordHash))) throw new HttpError(401, "Invalid email or password", "invalid_credentials");
    return { token: sign(user), user: { id: user.id, name: user.name, email: user.email, role: user.role } };
  });

  app.get("/me", { preHandler: app.authenticate }, async (req) => {
    const [user] = await db.select().from(schema.users).where(eq(schema.users.id, req.user.sub));
    if (!user) throw new HttpError(401, "Account not found");
    return { user: { id: user.id, name: user.name, email: user.email, role: user.role, slackUserId: user.slackUserId } };
  });

  /** Link a Slack member ID so Slack button clicks are attributed to this account. */
  app.put("/me", { preHandler: app.authenticate }, async (req) => {
    const body = z.object({ slackUserId: z.string().regex(/^[UW][A-Z0-9]{6,}$/, "Slack member IDs look like U0123ABCD").or(z.literal("")) }).parse(req.body);
    await db.update(schema.users).set({ slackUserId: body.slackUserId || null }).where(eq(schema.users.id, req.user.sub));
    return { ok: true };
  });

  app.get("/users", { preHandler: [app.authenticate, requireRole("admin")] }, async () => ({
    users: await db
      .select({ id: schema.users.id, name: schema.users.name, email: schema.users.email, role: schema.users.role, slackUserId: schema.users.slackUserId })
      .from(schema.users)
      .orderBy(schema.users.createdAt),
  }));

  app.put<{ Params: { id: string } }>("/users/:id/role", { preHandler: [app.authenticate, requireRole("admin")] }, async (req) => {
    const { role } = z.object({ role: z.enum(["admin", "responder", "viewer"]) }).parse(req.body);
    if (req.params.id === req.user.sub) throw new HttpError(400, "You cannot change your own role");
    await db.update(schema.users).set({ role }).where(eq(schema.users.id, req.params.id));
    await audit(req.user.email, "user.role", req.params.id, { role }, req.ip);
    return { ok: true };
  });
}
