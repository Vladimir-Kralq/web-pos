"use client";
import { useState } from "react";
import { Button } from "./ui";
import { dateLabel, duration, statusLabel, terminalUrl, useTerminal, type ShiftSummary } from "./management-data";
import "./management.css";
import { t } from "@/lib/i18n";
export { SettingsPanel } from "./settings-panel";
type Row = Record<string, unknown>;
type Listing = {
    rows: Row[];
    hasMore: boolean;
    total?: number;
    pageTotal?: string;
    totalAmount?: string;
    precision?: number;
};
function State({ busy, error, retry }: {
    busy: boolean;
    error: string;
    retry: () => void;
}) { return <>{busy && <p role="status">{t("common.loading")}</p>}{error && <div className="pos-alert alert-warning" role="alert"><p>{error}</p><Button onClick={retry}>{t("common.retry")}</Button></div>}</>; }
export function RegisterPanel({ view, profile }: {
    view: string;
    profile: string;
}) {
    const [selectedRegister, setRegister] = useState(profile), [page, setPage] = useState(0), [query, setQuery] = useState(''), [from, setFrom] = useState(() => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Sofia' }).format(new Date())), [to, setTo] = useState(() => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Sofia' }).format(new Date())), [payment, setPayment] = useState(''), [operator, setOperator] = useState(''), [invoice, setInvoice] = useState('');
    const capabilities = useTerminal<{
        registers: {
            name: string;
        }[];
    }>(terminalUrl({ view: 'capabilities' }));
    const register = capabilities.data?.registers.some(r => r.name === selectedRegister) ? selectedRegister : profile;
    const validDates = view !== 'history' || Boolean(from && to && from <= to && (Date.parse(to) - Date.parse(from)) / 86400000 <= 365);
    const list = useTerminal<Listing>(['history', 'openShifts'].includes(view) && validDates ? terminalUrl({ view, register, page: String(page), q: query, from, to, payment, operator }) : null);
    const shift = useTerminal<ShiftSummary>(view === 'shift' ? terminalUrl({ view: 'shift', register }) : null);
    const device = useTerminal<{
        configured: boolean;
        connected: boolean;
    }>(view === 'fiscal' ? terminalUrl({ view: 'device' }) : null);
    const preview = useTerminal<{
        invoice: Row;
    }>(invoice ? terminalUrl({ view: 'history', register, invoice }) : null);
    const detail = preview.data?.invoice;
    function filter(set: (value: string) => void, value: string) { set(value); setPage(0); setInvoice(''); }
    if (view === 'fiscal')
        return <div className="rm-panel mg-empty"><h3>{t("nav.fiscal")}</h3><State {...device}/>{device.data && <><p>{device.data.connected ? t("fiscal.connected") : t("fiscal.none")}</p><p className="text-muted">{t("fiscal.contact")}</p></>}<Button disabled={device.busy} onClick={device.retry}>{t("fiscal.check")}</Button></div>;
    return <div className="rm-panel mg-management">
 <State busy={false} error={capabilities.error} retry={capabilities.retry}/><div className="rm-filters"><label>{t("common.register")}<select className="field" value={register} onChange={e => filter(setRegister, e.target.value)}>{(capabilities.data?.registers.length ? capabilities.data.registers : [{ name: profile }]).map(r => <option key={r.name}>{r.name}</option>)}</select></label><Button disabled={list.busy || shift.busy} onClick={() => { if (view === 'shift')
        shift.retry();
    else
        list.retry(); }}>{t("common.refresh")}</Button></div>
 {view === 'history' && <div className="rm-filters"><label>{t("history.search")}<input className="field" placeholder={t("history.saleNumber")} value={query} onChange={e => filter(setQuery, e.target.value)}/></label><label>{t("history.from")}<input className="field" type="date" value={from} onChange={e => filter(setFrom, e.target.value)}/></label><label>{t("history.to")}<input className="field" type="date" min={from} value={to} onChange={e => filter(setTo, e.target.value)}/></label><label>{t("common.operator")}<input className="field" placeholder={t("report.allAllowed")} value={operator} onChange={e => filter(setOperator, e.target.value)}/></label><label>{t("common.paymentMethod")}<input className="field" placeholder={t("history.all")} value={payment} onChange={e => filter(setPayment, e.target.value)}/></label></div>}
 {!validDates && <p role="alert" className="pos-alert alert-warning">{t("history.dateRange")}</p>}
 <State {...(view === 'shift' ? shift : list)}/>
 {view === 'shift' && shift.data && <><h3>{t("nav.shift")}</h3><dl className="rm-summary">{[[t("shift.number"), shift.data.id], [t("common.operator"), shift.data.operator ?? '—'], [t("common.register"), shift.data.register ?? register], [t("common.status"), statusLabel(shift.data.status)], [t("common.start"), dateLabel(shift.data.started)], [t("common.duration"), duration(shift.data.started)], [t("shift.openingAmount"), shift.data.openingBalance ?? '—'], [t("common.sales"), shift.data.sales], [t("common.returns"), shift.data.returns], [t("common.turnoverVat"), shift.data.turnover], [t("report.count"), String(shift.data.count)]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl><h3>{t("shift.balances")}</h3><div className="rm-table"><table><thead><tr><th>{t("common.paymentMethod")}</th><th>{t("shift.openingAmount")}</th><th>{t("shift.expectedAmount")}</th></tr></thead><tbody>{shift.data.rows.map(row => <tr key={row.mode}><td>{row.mode}</td><td>{row.opening}</td><td>{row.expected}</td></tr>)}</tbody></table></div></>}
 {!list.busy && !list.error && list.data?.rows.length === 0 && <p className="mg-empty">{view === 'history' ? t("history.none") : t("shifts.none")}</p>}
 {!!list.data?.rows.length && <div className="rm-table"><table><thead><tr>{(view === 'history' ? [t("history.sale"), t("common.date"), t("common.operator"), t("common.status"), t("common.payment"), t("common.total")] : [t("common.shift"), t("common.operator"), t("common.register"), t("common.start"), t("common.duration"), t("shift.openingAmount"), t("common.status")]).map(label => <th key={label}>{label}</th>)}</tr></thead><tbody>{list.data.rows.map(row => <tr key={String(row.name)}>{view === 'history' ? <><td><button type="button" className="rm-link" onClick={() => setInvoice(String(row.name))}>{String(row.name)}</button>{(row.is_return === true || Number(row.is_return) === 1) && <span className="mg-badge">{t("status.return")}</span>}</td><td>{dateLabel(row.posting_date)}</td><td>{String(row.owner ?? '—')}</td><td>{statusLabel(row.status)}</td><td>{Array.isArray(row.payments) ? row.payments.map((p: Row) => String(p.mode_of_payment)).join(', ') : '—'}</td><td>{String(row.grand_total)} {String(row.currency ?? '')}</td></> : <><td>{String(row.name)}</td><td>{String(row.user ?? '—')}</td><td>{String(row.pos_profile ?? '—')}</td><td>{dateLabel(row.period_start_date)}</td><td>{duration(row.period_start_date)}</td><td>{String(row.opening_balance ?? '—')}</td><td>{statusLabel(row.status)}</td></>}</tr>)}</tbody></table></div>}
 {view === 'history' && list.data && <dl className="rm-summary"><div><dt>{t("history.found")}</dt><dd>{list.data.total ?? list.data.rows.length}</dd></div><div><dt>{t("history.pageTotal")}</dt><dd>{list.data.pageTotal ?? '—'}</dd></div>{list.data.totalAmount !== undefined && <div><dt>{t("history.filteredTotal")}</dt><dd>{list.data.totalAmount}</dd></div>}</dl>}
 {['history', 'openShifts'].includes(view) && <div className="rm-pagination"><Button disabled={!page || list.busy} onClick={() => { setPage(p => p - 1); setInvoice(''); }}>{t("common.previous")}</Button><span>{t("common.page")} {page + 1}</span><Button disabled={!list.data?.hasMore || list.busy} onClick={() => { setPage(p => p + 1); setInvoice(''); }}>{t("common.next")}</Button></div>}
 {invoice && <section className="mg-detail" aria-label={t("history.preview")}><div className="mg-toolbar"><h3>{t("history.sale")} {invoice}</h3><Button onClick={() => setInvoice('')}>{t("history.hidePreview")}</Button></div><State {...preview}/>{detail && <><dl className="rm-summary">{[[t("history.customer"), detail.customer], [t("common.date"), dateLabel(detail.posting_date)], [t("common.status"), statusLabel(detail.status)], [t("history.net"), detail.net_total], [t("history.taxes"), detail.total_taxes_and_charges], [t("common.total"), detail.grand_total], [t("history.currency"), detail.currency]].map(([label, value]) => <div key={String(label)}><dt>{String(label)}</dt><dd>{String(value ?? '—')}</dd></div>)}</dl><h3>{t("common.items")}</h3><div className="rm-table"><table><thead><tr><th>{t("common.item")}</th><th>{t("common.quantity")}</th><th>{t("history.unitPrice")}</th><th>{t("common.amount")}</th></tr></thead><tbody>{Array.isArray(detail.items) && detail.items.map((item: Row, i: number) => <tr key={i}><td>{String(item.item_name ?? item.item_code ?? '—')}</td><td>{String(item.qty ?? '—')}</td><td>{String(item.rate ?? '—')}</td><td>{String(item.amount ?? '—')}</td></tr>)}</tbody></table></div><h3>{t("history.payments")}</h3><dl className="rm-summary">{Array.isArray(detail.payments) && detail.payments.map((p: Row, i: number) => <div key={i}><dt>{String(p.mode_of_payment)}</dt><dd>{String(p.amount)} {String(detail.currency ?? '')}</dd></div>)}</dl></>}</section>}
 </div>;
}
