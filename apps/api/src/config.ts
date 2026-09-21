import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export const ROOT = path.resolve(here, "../../..");
export const DATA_DIR = path.join(ROOT, "data");
export const POLICY_DIR = path.join(DATA_DIR, "policies");
export const DB_PATH = path.join(DATA_DIR, "claims.db");

export const config = {
  port: Number(process.env.PORT ?? 8787),
  ollamaBaseUrl: process.env.OLLAMA_BASE_URL ?? "http://127.0.0.1:11434",
  chatModel: process.env.OLLAMA_CHAT_MODEL ?? "qwen2.5:7b",
  embedModel: process.env.OLLAMA_EMBED_MODEL ?? "nomic-embed-text",
  maxAgentSteps: Number(process.env.MAX_AGENT_STEPS ?? 6),
  ragTopK: Number(process.env.RAG_TOP_K ?? 4),
  ragMinScore: Number(process.env.RAG_MIN_SCORE ?? 0.6),
  otlpEndpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? "",
};
