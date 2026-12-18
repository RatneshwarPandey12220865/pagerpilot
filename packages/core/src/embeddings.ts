import { env } from "./config";
import { EMBEDDING_DIMENSIONS } from "./db/schema";

export const embeddingsEnabled = () => Boolean(env.VOYAGE_API_KEY);

/** Voyage AI embeddings. Documents and queries use different `input_type`s. */
export async function embed(texts: string[], inputType: "document" | "query"): Promise<number[][]> {
  if (!env.VOYAGE_API_KEY) throw new Error("VOYAGE_API_KEY is not configured");
  const res = await fetch("https://api.voyageai.com/v1/embeddings", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.VOYAGE_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ input: texts, model: env.EMBEDDING_MODEL, input_type: inputType, output_dimension: EMBEDDING_DIMENSIONS }),
  });
  if (!res.ok) throw new Error(`Embedding request failed (${res.status}): ${await res.text()}`);
  const json = (await res.json()) as { data: { embedding: number[]; index: number }[] };
  return json.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
}
