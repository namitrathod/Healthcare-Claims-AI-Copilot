import { config } from "../config.js";
import { listChunks, saveEmbedding, chunksMissingEmbeddings } from "../db/queries.js";
import { embedText } from "../ollama/client.js";
import { cosine, parseJson } from "../util.js";

export type RetrievedChunk = {
  id: string;
  documentId: string;
  heading: string;
  content: string;
  score: number;
};

export async function ensureEmbeddings() {
  const missing = chunksMissingEmbeddings();
  for (const chunk of missing) {
    const vector = await embedText(`${chunk.heading}\n${chunk.content}`);
    saveEmbedding(chunk.id, vector);
  }
  return missing.length;
}

export async function retrievePolicy(
  tenantId: string,
  query: string,
  topK = config.ragTopK,
  minScore = config.ragMinScore,
): Promise<RetrievedChunk[]> {
  const ranked = await rankPolicy(tenantId, query);
  return ranked.filter((chunk) => chunk.score >= minScore).slice(0, topK);
}

export async function rankPolicy(tenantId: string, query: string): Promise<RetrievedChunk[]> {
  const queryVector = await embedText(query);
  const chunks = listChunks(tenantId);
  return chunks
    .map((chunk) => ({
      id: chunk.id,
      documentId: chunk.documentId,
      heading: chunk.heading,
      content: chunk.content,
      score: chunk.embedding ? cosine(queryVector, parseJson<number[]>(chunk.embedding, [])) : 0,
    }))
    .sort((a, b) => b.score - a.score);
}
