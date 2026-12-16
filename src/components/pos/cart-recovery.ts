"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MAX_BARCODE_LENGTH, MAX_QUANTITY, type CartLine } from "@/lib/pos/model";
import { t, type MessageKey } from "@/lib/i18n";
// Bounded recovery payload; session credentials are never persisted.
export function normalizeDraft(raw: unknown): CartLine[] | null {
    if (!Array.isArray(raw) || raw.length > 500)
        return null;
    const result: CartLine[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
        if (!item || typeof item !== "object" || !item.product || typeof item.product !== "object")
            return null;
        const p = item.product;
        if (![p.code, p.name, p.unit, p.barcode].every((v) => typeof v === "string" && v.length <= MAX_BARCODE_LENGTH) || !p.code || !p.name || !p.unit || typeof p.fractional !== "boolean" || !Number.isSafeInteger(p.priceCents) || p.priceCents < 0 || typeof item.quantity !== "number" || !Number.isFinite(item.quantity) || item.quantity <= 0 || item.quantity > MAX_QUANTITY || (!p.fractional && !Number.isInteger(item.quantity)) || Math.abs(item.quantity * 1000 - Math.round(item.quantity * 1000)) > 0.000001)
            return null;
        const key = JSON.stringify([p.code, p.unit]);
        if (seen.has(key))
            return null;
        seen.add(key);
        if (item.scannedBarcode !== undefined && (typeof item.scannedBarcode !== "string" || item.scannedBarcode.length > MAX_BARCODE_LENGTH))
            return null;
        result.push({ product: { code: p.code, name: p.name, unit: p.unit, barcode: p.barcode, fractional: p.fractional, priceCents: p.priceCents }, quantity: item.quantity, ...(item.scannedBarcode === undefined ? {} : { scannedBarcode: item.scannedBarcode }) });
    }
    return result;
}
// At most one request and one replaceable background snapshot are retained.
// A final save drops pending background work and waits only for the active
// request (bounded by the transport timeout) before writing its own snapshot.
export function createDraftSaver(write: (lines: CartLine[], revision:string) => Promise<void>) {
    let version = 0;
    const nextVersion = () => String(version = Math.max(Date.now(),version+1));
    let pending: CartLine[] | null = null;
    let active: Promise<void> | null = null;
    let protecting = false;
    function start() {
        if (active || protecting || !pending) return;
        const current = pending;
        pending = null;
        active = Promise.resolve().then(() => write(current,nextVersion())).catch(() => { /* Background failures do not reject an unattended promise. */ }).then(() => {
            active = null;
            start();
        });
    }
    return {
        enqueue(current: CartLine[]) {
            if (protecting) return;
            pending = current;
            start();
        },
        clearPending() { pending = null; },
        async protect(current: CartLine[]) {
            protecting = true;
            pending = null;
            try {
                await active;
                await write(current,nextVersion());
            }
            finally { protecting = false; }
        },
    };
}
export function saveBrowserDraft(key: string, lines: CartLine[], stores: (() => Storage)[] = [() => localStorage, () => sessionStorage]) {
    const payload = JSON.stringify({ expires: Date.now() + 8 * 60 * 60000, lines });
    let saved = false, stale = false;
    for (const storage of stores) {
        try {
            storage().setItem(key, payload);
            saved = true;
        } catch {
            // A failed write can leave a readable older cart ahead of the
            // fallback store. Do not forget checkout recovery until it is gone.
            try {
                storage().removeItem(key);
                if (storage().getItem(key) !== null) stale = true;
            } catch { stale = true; }
        }
    }
    return { saved, stale };
}
export function useCartRecovery(user: string, profile: string, shift: string, lines: CartLine[], restore: (lines: CartLine[]) => void) {
    const key = "nota:draft:" + JSON.stringify([user, profile, shift]);
    const [readyKey, setReadyKey] = useState("");
    const [notice, setNotice] = useState<MessageKey | "">("");
    const latest = useRef(lines);
    useEffect(() => { latest.current = lines; }, [lines]);
    useEffect(() => {
        let cancelled = false;
        async function load() {
            let saved: CartLine[] | null = null;
            for (const storage of [() => localStorage, () => sessionStorage]) {
                try {
                    const raw = JSON.parse(storage().getItem(key) || "null");
                    if (raw?.expires > Date.now())
                        saved = normalizeDraft(raw.lines);
                    if (saved)
                        break;
                }
                catch { /* Try the next store. */ }
            }
            if (!saved) {
                try {
                    const response = await fetch("/api/terminal?" + new URLSearchParams({ view: "draft", register: profile, shift }), { cache: "no-store", signal: AbortSignal.timeout(5000) });
                    if (response.ok)
                        saved = normalizeDraft((await response.json()).lines);
                }
                catch { /* Browser persistence remains available. */ }
            }
            if (cancelled)
                return;
            restore(saved ?? []);
            if (saved?.length)
                setNotice("cart.recovered");
            setReadyKey(key);
        }
        void load();
        return () => { cancelled = true; };
    }, [key, profile, shift, restore]);
    const saveBrowser = useCallback((current: CartLine[]) => saveBrowserDraft(key, current), [key]);
    const writeServer = useCallback(async (current:CartLine[],revision:string) => {
            const response = await fetch("/api/terminal", { method: "POST", headers: { "Content-Type": "application/json", "X-Nota-Request": "1" }, body: JSON.stringify({ action: "draft", register: profile, shift, lines: JSON.stringify(current), revision }), signal: AbortSignal.timeout(5000) });
            if (!response.ok)
                throw new Error(t("cart.saveUnavailable"));
    }, [profile, shift]);
    const serverSaver = useMemo(() => createDraftSaver(writeServer), [writeServer]);
    useEffect(() => () => serverSaver.clearPending(), [serverSaver, key]);
    useEffect(() => {
        if (readyKey !== key)
            return;
        if (!saveBrowser(lines).saved)
            queueMicrotask(() => setNotice("cart.localSaveUnavailable"));
        const timer = window.setTimeout(() => { serverSaver.enqueue(lines); }, 600);
        return () => window.clearTimeout(timer);
    }, [lines, key, readyKey, saveBrowser, serverSaver]);
    const protect = useCallback(async (snapshot = latest.current) => {
        const local = saveBrowser(snapshot);
        let server = false;
        try {
            await serverSaver.protect(snapshot);
            server = true;
        }
        catch { /* Session termination takes priority. */ }
        if (((!local.saved && !server) || local.stale) && snapshot.length)
            setNotice("cart.cannotSave");
        return !local.stale && (local.saved || server);
    }, [saveBrowser, serverSaver]);
    return { protect, notice: notice ? t(notice) : "", ready: readyKey === key };
}
