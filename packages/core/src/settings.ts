import { eq } from "drizzle-orm";
import { db, schema } from "./db/client";
import type { Settings } from "./db/schema";

export async function getSettings(): Promise<Settings> {
  const [row] = await db.select().from(schema.settings).where(eq(schema.settings.id, 1));
  if (row) return row;
  const [created] = await db.insert(schema.settings).values({ id: 1 }).onConflictDoNothing().returning();
  return created ?? (await getSettings());
}
