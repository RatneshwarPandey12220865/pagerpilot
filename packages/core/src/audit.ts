import { db, schema } from "./db/client";

/** Append-only record of every human and agent decision that changes something. */
export async function audit(actor: string, action: string, target: string | null, details: Record<string, unknown> = {}, ip?: string) {
  await db.insert(schema.auditLog).values({ actor, action, target, details, ip: ip ?? null });
}
