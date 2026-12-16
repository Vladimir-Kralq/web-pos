import "server-only";

import { randomInt } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { internalEan13 } from "@/lib/pos/ean";
import { Failure } from "./erp";

type Assignment = { itemCode: string; unit: string };

function registry() {
  const path = resolve(/* turbopackIgnore: true */ process.env.NOTA_BARCODE_DB || ".nota-data/barcodes.sqlite");
  const cache = globalThis as typeof globalThis & { notaBarcodeRegistry?: { path: string; db: DatabaseSync } };
  if (cache.notaBarcodeRegistry?.path === path) return cache.notaBarcodeRegistry.db;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS internal_barcodes (
        barcode TEXT PRIMARY KEY NOT NULL,
        origin TEXT NOT NULL,
        itemCode TEXT NOT NULL,
        unit TEXT NOT NULL,
        UNIQUE (origin, itemCode, unit)
      ) STRICT;
    `);
  } catch (error) {
    db.close();
    throw error;
  }
  cache.notaBarcodeRegistry?.db.close();
  cache.notaBarcodeRegistry = { path, db };
  return db;
}

export function findBarcodeAssignment(origin: string, barcode: string) {
  return registry().prepare("SELECT itemCode, unit FROM internal_barcodes WHERE origin = ? AND barcode = ?")
    .get(origin, barcode) as Assignment | undefined;
}

export async function assignBarcode(
  origin: string,
  { itemCode, unit }: Assignment,
  isReservedInErp: (barcode: string) => Promise<boolean>,
) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const db = registry();
    const assigned = db.prepare("SELECT barcode FROM internal_barcodes WHERE origin = ? AND itemCode = ? AND unit = ?")
      .get(origin, itemCode, unit) as { barcode: string } | undefined;
    if (assigned) return assigned.barcode;

    const candidate = internalEan13(randomInt(1_000_000_000));
    if (db.prepare("SELECT 1 FROM internal_barcodes WHERE barcode = ?").get(candidate)) continue;
    if (await isReservedInErp(candidate)) continue;
    const inserted = registry().prepare(`
      INSERT INTO internal_barcodes (barcode, origin, itemCode, unit)
      VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING
    `).run(candidate, origin, itemCode, unit);
    if (inserted.changes) return candidate;
  }
  throw new Failure(503, "В момента не може да се присвои свободен вътрешен баркод.");
}
