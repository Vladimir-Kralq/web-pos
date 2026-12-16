import { MAX_BARCODE_LENGTH, MAX_QUANTITY } from "./model";

export const MAX_SALE_LINES = 100;
export const MAX_SALE_CENTS = 999_999_999_999;
export const SALE_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const CARD_REFERENCE = /^(?!\d{12,19}$)[A-Za-z0-9][A-Za-z0-9./_-]{0,39}$/;

export const CARD_TRANSACTION = /^(\d{4}-\d{2}-\d{2})\/(\d{12})$/;

export type SalePayment =
  | { method: "cash"; receivedCents: number }
  | { method: "card" | "mixed"; receivedCents: number; cardReference: string };

export type SaleLine = {
  code: string;
  unit: string;
  quantityMilli: number;
  priceCents: number;
  barcode?: string;
};

export type SalePriceUpdate = Pick<SaleLine, "code" | "unit" | "priceCents">;
export type SaleRequest = {
  key: string;
  profile: string;
  shift: string;
  currency: string;
  totalCents: number;
  lines: SaleLine[];
  payment: SalePayment;
};

export type SaleResult =
  | { document: string }
  | { error: string; state: "not_sent" | "rejected" | "unknown" | "review"; priceUpdates?: SalePriceUpdate[] };

export function isSalePriceUpdate(value: unknown): value is SalePriceUpdate {
  return record(value) && text(value.code) && text(value.unit) && integer(value.priceCents, 0, MAX_SALE_CENTS);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, max = 140): value is string {
  return typeof value === "string" && value.length <= max && Boolean(value.trim());
}

function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

export type SaleQuote = { key: string; totalCents: number; lines: SaleLine[]; cardAvailable: boolean; cashAvailable: boolean };
export type SaleRecovery = { pending: SaleRequest | null; quote?: SaleQuote; awaitingPayment?: boolean; review?: boolean; blocked?: string; completed?: { key: string; document: string } };

export function parseSaleRequest(data: unknown, quoted = false): SaleRequest | null {
  if (!record(data)) return null;
  const { key, profile, shift, currency, totalCents, lines, payment } = data;
  if (
    typeof key !== "string" || !SALE_KEY.test(key) ||
    !text(profile) || !text(shift) || typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency) ||
    !integer(totalCents, 1, MAX_SALE_CENTS) || !Array.isArray(lines) || !lines.length || lines.length > MAX_SALE_LINES ||
    !record(payment) || !integer(payment.receivedCents, 0, MAX_SALE_CENTS)
  ) return null;

  const parsedLines: SaleLine[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const line of lines as unknown[]) {
    if (!record(line)) return null;
    const { code, unit, quantityMilli, priceCents, barcode } = line;
    if (!text(code) || !text(unit) || !integer(quantityMilli, 1, MAX_QUANTITY * 1000) ||
        !integer(priceCents, 0, MAX_SALE_CENTS) ||
        (barcode !== undefined && !text(barcode, MAX_BARCODE_LENGTH))) return null;
    const key = JSON.stringify([code, unit]);
    if (seen.has(key)) return null;
    seen.add(key);
    const product = BigInt(quantityMilli) * BigInt(priceCents);
    total += Number((product + BigInt(500)) / BigInt(1000));
    if (!quoted && total > totalCents) return null;
    parsedLines.push({ code, unit, quantityMilli, priceCents, ...(barcode ? { barcode } : {}) });
  }
  if (!quoted && total !== totalCents) return null;

  const { method, receivedCents, cardReference } = payment;
  let parsedPayment: SalePayment;
  if (method === "cash" && receivedCents >= totalCents) {
    parsedPayment = { method, receivedCents };
  } else if (
    ((method === "card" && receivedCents === 0) ||
     (method === "mixed" && receivedCents > 0 && receivedCents < totalCents)) &&
    typeof cardReference === "string" && CARD_REFERENCE.test(cardReference)
  ) {
    parsedPayment = { method, receivedCents, cardReference };
  } else {
    return null;
  }

  return { key, profile, shift, currency, totalCents, lines: parsedLines, payment: parsedPayment };
}
