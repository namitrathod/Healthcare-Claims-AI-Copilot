import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { DATA_DIR, DB_PATH } from "../config.js";
import { assignedClaimNumber, seededClaimNumber } from "../domain/claimNumber.js";
import { SCHEMA_SQL } from "./schema.js";

let db: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (db) return db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  db = new DatabaseSync(DB_PATH);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(SCHEMA_SQL);
  ensureClaimNumbers(db);
  return db;
}

function ensureClaimNumbers(database: DatabaseSync) {
  const columns = database.prepare("PRAGMA table_info(claims)").all() as Array<{ name: string }>;
  if (!columns.some((column) => column.name === "claim_number")) {
    database.exec("ALTER TABLE claims ADD COLUMN claim_number TEXT");
  }
  const missing = database
    .prepare("SELECT id, tenant_id, service_date, scenario FROM claims WHERE claim_number IS NULL OR claim_number = ''")
    .all() as Array<{ id: string; tenant_id: string; service_date: string; scenario: string }>;
  const update = database.prepare("UPDATE claims SET claim_number = ? WHERE id = ?");
  for (const row of missing) {
    const claimNumber =
      seededClaimNumber(row.tenant_id, row.service_date, row.scenario) ??
      assignedClaimNumber(row.tenant_id, row.service_date, row.id);
    update.run(claimNumber, row.id);
  }
}

export function resetDb(): DatabaseSync {
  if (db) {
    db.close();
    db = null;
  }
  for (const suffix of ["", "-wal", "-shm"]) {
    const file = DB_PATH + suffix;
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
  return getDb();
}
