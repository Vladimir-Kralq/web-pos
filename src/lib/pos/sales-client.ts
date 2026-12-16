import type { CartLine } from "./model";
import { isSalePriceUpdate, parseSaleRequest, type SaleQuote, type SaleRecovery, type SaleRequest, type SaleResult } from "./sales";

export type SaleAttempt = { request: SaleRequest; cart: CartLine[] };

export function restoreLegacySale(profile: string, shift: string): SaleAttempt | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(JSON.stringify(["nota-live-sale", profile, shift])) || "null");
    const request = parseSaleRequest(saved?.request);
    return request?.profile === profile && request.shift === shift && Array.isArray(saved.cart)
      ? { request, cart: saved.cart } : null;
  } catch {
    return null;
  }
}

export function forgetLegacySale(request: SaleRequest) {
  try {
    sessionStorage.removeItem(JSON.stringify(["nota-live-sale", request.profile, request.shift]));
  } catch { /* The server still recognizes the original attempt. */ }
}

function saleKey() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

export function createQuoteRequest(cart: CartLine[], profile: string, shift: string, currency: string, totalCents: number): SaleRequest {
  const request = parseSaleRequest({
    key: saleKey(), profile, shift, currency, totalCents, payment: { method: "cash", receivedCents: totalCents },
    lines: cart.map(({ product, quantity }) => ({
      code: product.code, unit: product.unit, quantityMilli: Math.round(quantity * 1000), priceCents: product.priceCents,
      barcode: product.barcode || undefined,
    })),
  });
  if (!request) throw new Error("Проверете артикулите, цените и количествата.");
  return request;
}

async function send(action: string, request?: SaleRequest | { key: string }) {
  const response = await fetch("/api/pos/sales", {
    method: "POST", credentials: "same-origin", cache: "no-store",
    headers: {
      "Content-Type": "application/json", "X-Nota-Request": "1",
      "X-Nota-Sale-Mode": "live", "X-Nota-Sale-Action": action,
    },
    body: JSON.stringify(request ?? {}),
    signal: AbortSignal.timeout(90000),
  });
  return response.json();
}

export async function recoverSale(): Promise<SaleRecovery> {
  try {
    const result = await send("recover");
    if (typeof result?.error === "string") return { pending: null, blocked: result.error };
    return { pending: parseSaleRequest(result.pending, true), quote: result.quote,
      awaitingPayment: result.awaitingPayment === true, review: result.review === true, blocked: result.blocked, completed: result.completed };
  } catch {
    return { pending: null, blocked: "Възстановяването на продажбата е временно недостъпно." };
  }
}

export async function sendSale(action: "quote" | "submit" | "status" | "abandon", request: SaleRequest): Promise<SaleResult | SaleQuote> {
  try {
    const result = await send(action, request);
    if (typeof result?.document === "string") return { document: result.document };
    if (result?.key === request.key && Number.isSafeInteger(result.totalCents) && Array.isArray(result.lines)) return result;
    if (typeof result?.error === "string" &&
        ["not_sent", "rejected", "unknown", "review"].includes(result.state))
      return { error: result.error, state: result.state,
        ...(Array.isArray(result.priceUpdates) && result.priceUpdates.every(isSalePriceUpdate) && { priceUpdates: result.priceUpdates }) };
  } catch { /* A lost response leaves the ERP result unresolved. */ }
  return { error: "Връзката прекъсна. Проверете състоянието на продажбата.", state: "unknown" };
}

export function rememberTender(request: SaleRequest) {
  try {
    localStorage.setItem("nota-tender:" + request.key, JSON.stringify(request));
  } catch { /* The server stores the payment when the request arrives. */ }
}

export function restoreTender(draft: SaleRequest, quote: SaleQuote) {
  const request = restoreCompletedTender(draft.key, draft.profile, draft.shift);
  return request && request.currency === draft.currency &&
    request.totalCents === quote.totalCents && JSON.stringify(request.lines) === JSON.stringify(quote.lines) ? request : null;
}

// A completed checkout can outlive its browser response. Keep enough context to
// discard only its matching saved cart before acknowledging the server result.
export function restoreCompletedTender(key: string, profile: string, shift: string) {
  try {
    const request = parseSaleRequest(JSON.parse(localStorage.getItem("nota-tender:" + key) || "null"), true);
    return request && request.key === key && request.profile === profile && request.shift === shift ? request : null;
  } catch {
    return null;
  }
}

export function forgetTender(key: string) {
  try {
    localStorage.removeItem("nota-tender:" + key);
  } catch { /* The original key still identifies the sale. */ }
}

export async function acknowledgeCheckout(key: string) {
  try {
    await send("acknowledge", { key });
  } catch { /* The completed invoice remains available for the next recovery. */ }
}
