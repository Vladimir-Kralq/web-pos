import "server-only";

import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const LEGACY_SALE = "legacy";

export type SaleRecord = {
  fingerprint: string;
  doctype: string;
  document: string | null;
  state: "pending" | "submitted" | "rejected";
  holds_register: number;
};

export function salesRegistry() {
  const path = resolve(/* turbopackIgnore: true */ process.env.NOTA_SALES_DB || ".nota-data/sales.sqlite");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS sale_attempts (
        origin TEXT NOT NULL, operator TEXT NOT NULL, key TEXT NOT NULL, profile TEXT NOT NULL,
        fingerprint TEXT NOT NULL, doctype TEXT NOT NULL, document TEXT,
        state TEXT NOT NULL CHECK (state IN ('pending','submitted','rejected')),
        PRIMARY KEY (origin, operator, key)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS sale_opening_entries (
        origin TEXT NOT NULL, operator TEXT NOT NULL, key TEXT NOT NULL, opening_entry TEXT NOT NULL,
        PRIMARY KEY (origin, operator, key)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS sale_posting (
        origin TEXT NOT NULL, operator TEXT NOT NULL, key TEXT NOT NULL, plan TEXT NOT NULL,
        PRIMARY KEY (origin, operator, key)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS sale_posting_steps (
        origin TEXT NOT NULL, operator TEXT NOT NULL, key TEXT NOT NULL, step TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('ready','creating','draft','submitting','submitted')),
        document TEXT,
        PRIMARY KEY (origin, operator, key, step)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS sale_card_claims (
        origin TEXT NOT NULL, terminal TEXT NOT NULL, business_date TEXT NOT NULL, rrn TEXT NOT NULL,
        operator TEXT NOT NULL, key TEXT NOT NULL,
        PRIMARY KEY (origin, terminal, business_date, rrn)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS sale_resolution_audit (
        id INTEGER PRIMARY KEY, origin TEXT NOT NULL, operator TEXT NOT NULL,
        key TEXT NOT NULL, profile TEXT NOT NULL, actor TEXT NOT NULL, reason TEXT NOT NULL,
        action TEXT NOT NULL, recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) STRICT;
    `);
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!db.prepare("SELECT 1 FROM pragma_table_info('sale_attempts') WHERE name = 'holds_register'").get()) {
        db.exec(`ALTER TABLE sale_attempts ADD COLUMN holds_register INTEGER NOT NULL DEFAULT 1 CHECK (holds_register IN (0, 1));
          DROP INDEX IF EXISTS one_pending_sale_per_register;
          CREATE UNIQUE INDEX one_pending_sale_per_register
            ON sale_attempts(origin, profile) WHERE state = 'pending' AND holds_register = 1;`);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}
