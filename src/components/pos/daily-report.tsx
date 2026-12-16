"use client";
import { useRef, useState } from "react";
import { Button } from "./ui";
import { terminalUrl, useTerminal } from "./management-data";
import "./management.css";
import { getLanguage, t } from "@/lib/i18n";
type Report = {
    sales: string;
    returns: string;
    net: string;
    turnover: string;
    count: number;
    payments: {
        mode: string;
        amount: string;
    }[];
    precision: number;
};
export function DailyReport({ profile, currency }: {
    profile: string;
    currency: string;
}) {
    const [date, setDate] = useState(new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Sofia' }).format(new Date())), [printError, setPrintError] = useState(''), [selectedRegister, setRegister] = useState(profile), [operator, setOperator] = useState('');
    const capabilities = useTerminal<{
        registers: {
            name: string;
        }[];
    }>(terminalUrl({ view: 'capabilities' }));
    const register = capabilities.data?.registers.some(r => r.name === selectedRegister) ? selectedRegister : profile;
    const report = useTerminal<Report>(date ? terminalUrl({ view: 'report', register, date, operator }) : null), paper = useRef<HTMLDivElement>(null), data = report.data;
    function print() { if (!paper.current || !data)
        return; setPrintError(''); const frame = document.createElement('iframe'); frame.title = t("report.printFrame"); frame.className = 'mg-print-frame'; document.body.appendChild(frame); const doc = frame.contentDocument; if (!doc) {
        frame.remove();
        setPrintError(t("report.printFailed"));
        return;
    } doc.open(); doc.write('<!doctype html><html lang="' + getLanguage() + '"><head><title>' + t('report.title') + '</title><style>body{font:14px Arial,sans-serif;color:#111;padding:24px}h2{font-size:22px}dl>div{display:flex;justify-content:space-between;gap:24px;border-bottom:1px solid #ddd;padding:10px 0}dd{font-weight:bold;margin:0}dt{margin:0}button{display:none}@page{margin:15mm}</style></head><body></body></html>'); doc.close(); doc.body.appendChild(paper.current.cloneNode(true)); const target = frame.contentWindow; if (!target) {
        frame.remove();
        return;
    } target.addEventListener('afterprint', () => frame.remove(), { once: true }); target.focus(); target.print(); window.setTimeout(() => frame.remove(), 60000); }
    return <div className="rm-panel mg-management"><div className="rm-filters"><label>{t("common.register")}<select className="field" value={register} onChange={event => setRegister(event.target.value)}>{(capabilities.data?.registers.length ? capabilities.data.registers : [{ name: profile }]).map(r => <option key={r.name}>{r.name}</option>)}</select></label><label>{t("common.operator")}<input className="field" value={operator} placeholder={t("report.allAllowed")} onChange={event => setOperator(event.target.value)}/></label><label>{t("common.date")}<input className="field" type="date" value={date} onChange={event => setDate(event.target.value)}/></label><Button disabled={!data || report.busy} onClick={print}>{t("report.print")}</Button><Button disabled={report.busy || !date} onClick={report.retry}>{t("common.refresh")}</Button></div>{!date && <p>{t("report.chooseDate")}</p>}{report.busy && <p role="status">{t("common.loading")}</p>}{(report.error || printError) && <div className="pos-alert alert-warning" role="alert"><p>{report.error || printError}</p>{report.error && <Button onClick={report.retry}>{t("common.retry")}</Button>}</div>}{data && <div ref={paper}><h2>{t("report.title")}</h2><p>{register} · {date} {t("report.permittedSales")}</p><dl className="rm-summary">{[[t("common.sales"), data.sales], [t("common.returns"), data.returns], [t("report.net"), data.net], [t("common.turnoverVat"), data.turnover], [t("report.count"), String(data.count)]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value} {label === t("report.count") ? '' : currency}</dd></div>)}</dl>{data.count === 0 && <p>{t("report.noTransactions")}</p>}<h3>{t("report.paymentMethods")}</h3><dl className="rm-summary">{data.payments.map(payment => <div key={payment.mode}><dt>{payment.mode}</dt><dd>{payment.amount} {currency}</dd></div>)}</dl><p className="text-muted">{t("report.disclaimer")}</p></div>}</div>;
}
