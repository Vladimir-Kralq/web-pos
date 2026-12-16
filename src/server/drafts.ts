import "server-only";
import { MAX_QUANTITY, type CartLine } from "@/lib/pos/model";
import { Failure } from "./erp";
import type { Session } from "./session";
import { workflow } from "./terminal";
type Draft = {
    lines: CartLine[];
    expires: number;
    revision: number;
};
const state = globalThis as typeof globalThis & {
    notaDrafts?: Map<string, Draft>;
};
const drafts = state.notaDrafts ??= new Map<string, Draft>();
async function scope(session: Session, register: string, shift: string) {
    const flow = await workflow(session);
    if (!shift || flow.till?.name !== register || flow.till?.shift?.id !== shift || flow.till.blocked)
        throw new Failure(409, "Смяната е променена.");
    for (const [key, draft] of drafts)
        if (draft.expires < Date.now())
            drafts.delete(key);
    return JSON.stringify([session.user, register, shift]);
}
export async function readDraft(session: Session, register: string, shift: string) {
    const key = await scope(session, register, shift);
    return { lines: drafts.get(key)?.lines ?? [] };
}
export async function saveDraft(session: Session, register: string, shift: string, raw: string, revision?: string) {
    const key = await scope(session, register, shift);
    const version=revision===undefined?Date.now():Number(revision);
    if(!Number.isSafeInteger(version)||version<0)throw new Failure(400,'Невалидни данни.');
    let lines: CartLine[];
    try {
        lines = JSON.parse(raw);
    }
    catch {
        throw new Failure(400, "Невалидни данни.");
    }
    if (!Array.isArray(lines) || lines.length > 1000 || lines.some(line => {
        const p = line?.product;
        return !p || typeof p !== "object" ||
            ![p.code, p.name, p.unit, p.barcode].every(v => typeof v === "string" && v.length <= 1024) ||
            typeof p.fractional !== "boolean" || !Number.isSafeInteger(p.priceCents) || p.priceCents < 0 ||
            typeof line.quantity !== "number" || !Number.isFinite(line.quantity) || line.quantity <= 0 || line.quantity > MAX_QUANTITY ||
            (line.scannedBarcode !== undefined && (typeof line.scannedBarcode !== "string" || line.scannedBarcode.length > 1024));
    }))
        throw new Failure(400, "Невалидни данни.");
    if ((drafts.get(key)?.revision ?? -1) > version) return { saved: true };
    {
        if (!drafts.has(key) && drafts.size >= 1000)
            throw new Failure(503, "Запазването временно е недостъпно.");
        // Drafts are recovery data only. They never create or update financial documents.
        drafts.set(key, { lines: lines.map(line => ({ product: {
                    code: line.product.code, name: line.product.name, unit: line.product.unit,
                    barcode: line.product.barcode, fractional: line.product.fractional, priceCents: line.product.priceCents,
                }, quantity: line.quantity, ...(line.scannedBarcode && { scannedBarcode: line.scannedBarcode }) })), revision:version, expires: Date.now() + 8 * 3600000 });
    }
    return { saved: true };
}
