import OpenAI from "openai";
import { config } from "../config.js";

export const chatClient = new OpenAI({
  baseURL: `${config.ollamaBaseUrl}/v1`,
  apiKey: "ollama",
});

export async function embedText(text: string): Promise<number[]> {
  const response = await fetch(`${config.ollamaBaseUrl}/api/embeddings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: config.embedModel, prompt: text.slice(0, 4000) }),
  });
  if (!response.ok) {
    throw new Error(`Ollama embeddings failed (${response.status}). Is ${config.embedModel} pulled?`);
  }
  const body = (await response.json()) as { embedding?: number[] };
  if (!body.embedding?.length) throw new Error("Ollama returned an empty embedding.");
  return body.embedding;
}

export async function ollamaHealth(): Promise<{ ok: boolean; models: string[]; error?: string }> {
  try {
    const response = await fetch(`${config.ollamaBaseUrl}/api/tags`);
    if (!response.ok) return { ok: false, models: [], error: `Ollama returned ${response.status}` };
    const body = (await response.json()) as { models?: Array<{ name: string }> };
    const models = (body.models ?? []).map((model) => model.name);
    const hasChat = models.some((name) => name.startsWith(config.chatModel));
    const hasEmbed = models.some((name) => name.startsWith(config.embedModel));
    return {
      ok: hasChat && hasEmbed,
      models,
      error: hasChat && hasEmbed ? undefined : `Missing model. Need ${config.chatModel} and ${config.embedModel}.`,
    };
  } catch (error) {
    return { ok: false, models: [], error: error instanceof Error ? error.message : "Ollama is not reachable" };
  }
}
