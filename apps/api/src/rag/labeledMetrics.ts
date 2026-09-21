import fs from "node:fs";
import path from "node:path";
import { config, DATA_DIR } from "../config.js";
import { countChunks, listChunks } from "../db/queries.js";
import { rankPolicy } from "./retriever.js";

type RagCase = { id: string; query: string; document: string };

export type LabeledRetrieval = {
  k: number;
  queries: number;
  precisionAtK: number;
  recallAtK: number;
  f1AtK: number;
  hitAtK: number;
  hits: number;
  mrr: number;
  map: number;
  ndcgAtK: number;
};

const cache = new Map<string, LabeledRetrieval>();

export async function labeledRetrieval(tenantId: string, k = config.ragTopK): Promise<LabeledRetrieval> {
  const key = `${tenantId}:${countChunks(tenantId)}:${k}:${config.ragMinScore}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const value = await scoreLabeled(tenantId, k);
  cache.set(key, value);
  return value;
}

async function scoreLabeled(tenantId: string, k: number): Promise<LabeledRetrieval> {
  const golden = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "evals", "golden.json"), "utf8")) as { rag: RagCase[] };
  const totals = new Map<string, number>();
  for (const chunk of listChunks(tenantId)) {
    totals.set(chunk.documentId, (totals.get(chunk.documentId) ?? 0) + 1);
  }
  let precision = 0;
  let recall = 0;
  let hits = 0;
  let reciprocal = 0;
  let averagePrecision = 0;
  let ndcg = 0;
  for (const item of golden.rag) {
    const expected = `${tenantId}-${item.document}`;
    const relevantTotal = totals.get(expected) ?? 0;
    const ranked = await rankPolicy(tenantId, item.query);
    const top = ranked.slice(0, k);
    const relevantInTop = top.filter((chunk) => chunk.documentId === expected).length;
    const first = ranked.findIndex((chunk) => chunk.documentId === expected) + 1;
    precision += relevantInTop / k;
    recall += relevantTotal > 0 ? relevantInTop / relevantTotal : 0;
    if (relevantInTop > 0) hits += 1;
    if (first > 0) reciprocal += 1 / first;
    averagePrecision += averagePrecisionOf(ranked.map((chunk) => chunk.documentId === expected), relevantTotal);
    ndcg += ndcgAt(ranked.map((chunk) => chunk.documentId === expected), relevantTotal, k);
  }
  const queries = golden.rag.length;
  const precisionAtK = precision / queries;
  const recallAtK = recall / queries;
  const f1AtK = precisionAtK + recallAtK === 0 ? 0 : (2 * precisionAtK * recallAtK) / (precisionAtK + recallAtK);
  return {
    k,
    queries,
    precisionAtK,
    recallAtK,
    f1AtK,
    hitAtK: hits / queries,
    hits,
    mrr: reciprocal / queries,
    map: averagePrecision / queries,
    ndcgAtK: ndcg / queries,
  };
}

function averagePrecisionOf(relevant: boolean[], relevantTotal: number): number {
  if (relevantTotal === 0) return 0;
  let found = 0;
  let sum = 0;
  relevant.forEach((isRelevant, index) => {
    if (!isRelevant) return;
    found += 1;
    sum += found / (index + 1);
  });
  return sum / relevantTotal;
}

function ndcgAt(relevant: boolean[], relevantTotal: number, k: number): number {
  const ideal = Math.min(k, relevantTotal);
  if (ideal === 0) return 0;
  let dcg = 0;
  let idcg = 0;
  for (let index = 0; index < k; index += 1) {
    const discount = 1 / Math.log2(index + 2);
    if (relevant[index]) dcg += discount;
    if (index < ideal) idcg += discount;
  }
  return idcg === 0 ? 0 : dcg / idcg;
}
