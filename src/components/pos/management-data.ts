"use client";
import { useEffect, useState } from "react";
import { locale, t, type MessageKey } from "@/lib/i18n";
export type ShiftSummary = {
    canClose: boolean;
    currency?:string;
    closingBlocker?:string;
    closingDetail?:string;
    unresolvedOrders?:boolean;
    id: string;
    started: string;
    end: string;
    precision: number;
    rows: {
        mode: string;
        opening: string;
        expected: string;
    }[];
    sales: string;
    returns: string;
    turnover: string;
    count: number;
    operator?: string;
    register?: string;
    status?: string;
    openingBalance?: string;
};
export function terminalUrl(params: Record<string, string>) { return '/api/terminal?' + new URLSearchParams(params); }
export function useTerminal<T>(url: string | null) {
    const [state, setState] = useState<{
        data: T | null;
        busy: boolean;
        error: string;
        url: string | null;
    }>({ data: null, busy: !!url, error: '', url }), [revision, setRevision] = useState(0);
    useEffect(() => { const refresh = () => setRevision(v => v + 1); window.addEventListener('nota:refresh', refresh); return () => window.removeEventListener('nota:refresh', refresh); }, []);
    useEffect(() => { if (!url || !/[?&]view=(?:shift|openShifts)(?:&|$)/.test(url))
        return; const timer = setInterval(() => { if (document.visibilityState === 'visible')
        setRevision(v => v + 1); }, 30000); return () => clearInterval(timer); }, [url]);
    useEffect(() => {
        if (!url)
            return;
        const controller = new AbortController();
        let active = true;
        let requestError: MessageKey = "data.loadFailed";
        queueMicrotask(() => { if (active)
            setState({ data: null, busy: true, error: '', url }); });
        fetch(url, { signal: controller.signal, cache: 'no-store' }).then(async (response) => { if (!response.ok) {
            requestError = ({401:'common.sessionExpired',403:'data.forbidden',409:'data.changed',503:'data.unavailable'} as Record<number,MessageKey>)[response.status] ?? requestError;
            throw new Error('request');
        } return response.json() as Promise<T>; }).then(data => { if (active)
            setState({ data, busy: false, error: '', url }); }).catch(() => { if (active)
            setState({ data: null, busy: false, error: requestError, url }); });
        return () => { active = false; controller.abort(); };
    }, [url, revision]);
    // Errors are kept as keys, so they follow a language change.
    const shown = state.url === url ? state : { data: null, busy: !!url, error: '' };
    return { ...shown, error: shown.error ? t(shown.error as MessageKey) : '', retry: () => setRevision(v => v + 1) };
}
export function statusLabel(value: unknown) { const status = String(value ?? ''); return ({ Open: t("status.open"), Closed: t("status.closed"), Draft: t("status.draft"), Submitted: t("status.submitted"), Paid: t("status.paid"), Unpaid: t("status.unpaid"), Cancelled: t("status.cancelled"), Return: t("status.return"), 'Credit Note Issued': t("status.creditNote"), Consolidated: t("status.consolidated"), Overdue: t("status.overdue"), 'Partly Paid': t("status.partlyPaid"), 'Partially Paid': t("status.partlyPaid"), 'Unconsolidated': t("status.unconsolidated") } as Record<string, string>)[status] ?? t("status.unknown"); }
export function dateLabel(value: unknown) { if (!value)
    return '—'; const date = new Date(String(value).replace(' ', 'T')); return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat(locale(), { dateStyle: 'short', timeStyle: 'short' }).format(date); }
export function duration(start: unknown, end: unknown = new Date().toISOString()) { const minutes = Math.max(0, Math.floor((Date.parse(String(end).replace(' ', 'T')) - Date.parse(String(start).replace(' ', 'T'))) / 60000)); return Number.isFinite(minutes) ? t('time.duration', { hours: Math.floor(minutes / 60), minutes: minutes % 60 }) : '—'; }
export function units(value: string, precision: number) { if (!/^-?\d+(?:\.\d+)?$/.test(value))
    throw Error('amount'); const negative = value.startsWith('-'); const [whole, part = ''] = value.replace('-', '').split('.'); const result = BigInt(whole) * BigInt(10) ** BigInt(precision) + BigInt((part + '0'.repeat(precision)).slice(0, precision) || '0'); return negative ? -result : result; }
export function amount(value: bigint, precision: number) { const negative = value < BigInt(0); const digits = (negative ? -value : value).toString().padStart(precision + 1, '0'); return (negative ? '-' : '') + (precision ? digits.slice(0, -precision) + '.' + digits.slice(-precision) : digits); }
