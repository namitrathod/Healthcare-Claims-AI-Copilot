import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { POLICY_DIR } from "../config.js";
import { getDb } from "../db/connection.js";
import { chunkMarkdown } from "./chunk.js";
import { ensureEmbeddings } from "./retriever.js";

const FINGERPRINT_KEY = "policy_index";

export function policyFingerprint(): string {
  const hash = createHash("sha256");
  hash.update("chunk-v2-max-280");
  const files = fs.readdirSync(POLICY_DIR).filter((file) => file.endsWith(".md")).sort();
  for (const file of files) {
    hash.update(file);
    hash.update(fs.readFileSync(path.join(POLICY_DIR, file)));
  }
  return hash.digest("hex");
}

export function replacePolicyDocuments(): number {
  const db = getDb();
  db.exec("DELETE FROM policy_chunks");
  db.exec("DELETE FROM policy_documents");
  const insertDoc = db.prepare("INSERT INTO policy_documents (id, tenant_id, title, source_path, body) VALUES (?, ?, ?, ?, ?)");
  const insertChunk = db.prepare(
    "INSERT INTO policy_chunks (id, tenant_id, document_id, heading, content, embedding) VALUES (?, ?, ?, ?, ?, NULL)",
  );
  let count = 0;
  for (const file of fs.readdirSync(POLICY_DIR).filter((item) => item.endsWith(".md"))) {
    const tenantId = file.startsWith("northstar") ? "northstar" : "lakeside";
    const id = file.replace(/\.md$/, "");
    const body = fs.readFileSync(path.join(POLICY_DIR, file), "utf8");
    const title = body.split("\n")[0].replace(/^#\s*/, "").trim();
    insertDoc.run(id, tenantId, title, file, body);
    chunkMarkdown(body).forEach((chunk, index) => {
      insertChunk.run(`${id}-${index}`, tenantId, id, chunk.heading, chunk.content);
      count += 1;
    });
  }
  return count;
}

export async function syncPolicyIndex(options: { embed?: boolean } = {}): Promise<{ reindexed: boolean; passages: number; embedded: number }> {
  const db = getDb();
  const next = policyFingerprint();
  const stored = db.prepare("SELECT value FROM app_meta WHERE key = ?").get(FINGERPRINT_KEY) as { value: string } | undefined;
  let reindexed = false;
  let passages = 0;
  if (stored?.value !== next) {
    passages = replacePolicyDocuments();
    db.prepare(
      "INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(FINGERPRINT_KEY, next);
    console.log(`Reindexed ${passages} policy passages`);
    reindexed = true;
  }
  const embedded = options.embed === false ? 0 : await ensureEmbeddings();
  if (embedded > 0) console.log(`Embedded ${embedded} policy passages`);
  return { reindexed, passages, embedded };
}
