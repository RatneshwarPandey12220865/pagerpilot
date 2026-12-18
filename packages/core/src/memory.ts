import { and, cosineDistance, desc, eq, ilike, isNotNull, or, sql } from "drizzle-orm";
import { db, schema } from "./db/client";
import { embed, embeddingsEnabled } from "./embeddings";

export interface PastIncident {
  incidentId: string;
  number: number;
  title: string;
  service: string;
  rootCause: string | null;
  summary: string | null;
  similarity: number | null;
}

/** Recall resolved incidents that look like this one (vector search, or keywords without embeddings). */
export async function searchPastIncidents(query: string, limit = 3): Promise<PastIncident[]> {
  const cols = {
    incidentId: schema.incidents.id,
    number: schema.incidents.number,
    title: schema.incidents.title,
    service: schema.incidents.service,
    rootCause: schema.incidents.rootCause,
    summary: schema.incidents.summary,
  };
  if (embeddingsEnabled()) {
    const [vec] = await embed([query], "query");
    const similarity = sql<number>`1 - (${cosineDistance(schema.incidentMemories.embedding, vec!)})`;
    return db
      .select({ ...cols, similarity })
      .from(schema.incidentMemories)
      .innerJoin(schema.incidents, eq(schema.incidents.id, schema.incidentMemories.incidentId))
      .orderBy(desc(similarity))
      .limit(limit);
  }
  const term = `%${query.split(/\s+/).filter((w) => w.length > 3).slice(0, 3).join("%")}%`;
  const rows = await db
    .select(cols)
    .from(schema.incidents)
    .where(and(eq(schema.incidents.status, "resolved"), isNotNull(schema.incidents.rootCause), or(ilike(schema.incidents.title, term), ilike(schema.incidents.rootCause, term))))
    .orderBy(desc(schema.incidents.createdAt))
    .limit(limit);
  return rows.map((r) => ({ ...r, similarity: null }));
}

export async function searchRunbooks(query: string, limit = 3) {
  const cols = { id: schema.runbooks.id, title: schema.runbooks.title, service: schema.runbooks.service, content: schema.runbooks.content };
  if (embeddingsEnabled()) {
    const [vec] = await embed([query], "query");
    const similarity = sql<number>`1 - (${cosineDistance(schema.runbooks.embedding, vec!)})`;
    return db.select({ ...cols, similarity }).from(schema.runbooks).where(isNotNull(schema.runbooks.embedding)).orderBy(desc(similarity)).limit(limit);
  }
  const words = query.split(/\s+/).filter((w) => w.length > 3).slice(0, 4);
  const rows = await db
    .select(cols)
    .from(schema.runbooks)
    .where(or(...words.flatMap((w) => [ilike(schema.runbooks.title, `%${w}%`), ilike(schema.runbooks.content, `%${w}%`)])))
    .limit(limit);
  return rows.map((r) => ({ ...r, similarity: null }));
}

export async function rememberIncident(incidentId: string, content: string) {
  if (!embeddingsEnabled()) return false;
  const [vec] = await embed([content], "document");
  await db
    .insert(schema.incidentMemories)
    .values({ incidentId, content, embedding: vec! })
    .onConflictDoUpdate({ target: schema.incidentMemories.incidentId, set: { content, embedding: vec! } });
  return true;
}

export async function embedRunbook(id: string) {
  if (!embeddingsEnabled()) return;
  const [rb] = await db.select().from(schema.runbooks).where(eq(schema.runbooks.id, id));
  if (!rb) return;
  const [vec] = await embed([`${rb.title}\n${rb.service ?? ""}\n${rb.content}`], "document");
  await db.update(schema.runbooks).set({ embedding: vec! }).where(eq(schema.runbooks.id, id));
}
