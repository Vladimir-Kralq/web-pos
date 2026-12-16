"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Banknote, Check, CreditCard, Delete, LockKeyhole, RefreshCw, TriangleAlert, Wallet } from "lucide-react";
import { Button } from "./ui";
import { keypadAmount } from "@/lib/pos/shift-amounts";
import { closingUnresolved, guardClosing, leave, releaseClosing } from "./closing-guard";
import { amount, units, dateLabel, duration, terminalUrl, useTerminal, type ShiftSummary } from "./management-data";
import "./closing.css";
import { locale, separators, serverMessage, t } from "@/lib/i18n";

// Display order and wording only. Requests keep the server's payment method names.
function method(mode: string) {
  if (/^(cash|в брой|кеш)/i.test(mode)) return { rank: 0, label: /^cash$/i.test(mode) ? t("closing.cash") : mode, Icon: Banknote };
  if (/(card|карт)/i.test(mode)) return { rank: 1, label: /^((credit|debit|bank) )?card$/i.test(mode) ? t("closing.card") : mode, Icon: CreditCard };
  return { rank: 2, label: mode, Icon: Wallet };
}
function symbolFor(code: string) {
  try { return new Intl.NumberFormat(locale(), { style: 'currency', currency: code }).formatToParts(0).find(part => part.type === 'currency')?.value ?? code; }
  catch { return code; }
}
// Formats the exact decimal text without converting it to a floating point number.
function display(value: string, symbol: string) {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) return '—';
  const whole = match[2].replace(/\B(?=(\d{3})+$)/g, separators().group);
  return (match[1] ? '−' : '') + whole + (match[3] ? separators().decimal + match[3] : '') + '\u00a0' + symbol;
}

export function ClosingPanel({ profile, operator, currency, onBusyChange, hasUnfinishedTransaction = false }: {
  profile: string; operator: string; currency: string;
  onBusyChange?: (busy: boolean) => void; hasUnfinishedTransaction?: boolean;
}) {
  const request = useTerminal<ShiftSummary>(terminalUrl({ view: 'reconciliation', register: profile }));
  const [actual, setActual] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [discrepancyConfirmation, setDiscrepancyConfirmation] = useState('');
  const [busy, setBusy] = useState(false), [uncertain, setUncertain] = useState(false), [error, setError] = useState('');
  const pending = useRef(false), callback = useRef(onBusyChange);
  callback.current = onBusyChange;
  useEffect(() => { callback.current?.(busy); return () => callback.current?.(false); }, [busy]);
  useEffect(() => releaseClosing, []);
  const attempted = useRef('');
  // The reason returned with a refused closing: ERPNext's rejection or the application's message.
  const rejection = useRef('');
  // A just-formatted amount that the next keypad digit replaces.
  const retype = useRef('');
  const [header, setHeader] = useState<Element | null>(null);
  const locate = useCallback((node: HTMLDivElement | null) => setHeader(node?.closest('dialog')?.querySelector('[data-dialog-meta]') ?? null), []);
  const data = request.data;
  if (!data) return <div className="rm-panel"><p role={request.error ? 'alert' : 'status'}>{request.error || t("common.loading")}</p>{request.error && <Button onClick={request.retry}>{t("common.retry")}</Button>}</div>;
  const moneyCurrency=data.currency||currency;
  const precisionValid = Number.isInteger(data.precision) && data.precision >= 0 && data.precision <= 9;
  const precision = precisionValid ? data.precision : 2;
  const pattern = new RegExp('^\\d{1,12}' + (precision ? '(?:\\.\\d{1,' + precision + '})?' : '') + '$');
  const valid = precisionValid && data.rows.length > 0 && data.rows.every(row => pattern.test(actual[row.mode] ?? ''));
  const ordered = [...data.rows].sort((a, b) => method(a.mode).rank - method(b.mode).rank);
  const active = selected || ordered[0]?.mode || '';
  const symbol = symbolFor(moneyCurrency);
  let expected = BigInt(0), counted = BigInt(0), validSummary = precisionValid, discrepancy = false;
  try {
    for (const row of data.rows) {
      expected += units(row.expected, precision);
      if (pattern.test(actual[row.mode] ?? '')) {
        const value = units(actual[row.mode], precision);
        counted += value;
        if (value !== units(row.expected, precision)) discrepancy = true;
      }
    }
  } catch { validSummary = false; }
  const diff = counted - expected;
  const snapshot = JSON.stringify([data.id, data.end, data.rows, data.count, actual]);
  const confirmed = confirmation === snapshot;
  const discrepancyConfirmed = discrepancyConfirmation === snapshot;
  const unresolved = hasUnfinishedTransaction || data.unresolvedOrders !== false;
  const closingRestriction=({disabled:t("closing.blocked.disabled"),permission:t("closing.blocked.permission"),unavailable:t("closing.blocked.unavailable"),shift_type_mismatch:t("closing.blocked.mismatch"),closing_pending:t("closing.blocked.pending"),site_disabled:t("closing.blocked.siteDisabled"),schema_incompatible:t("closing.blocked.schema")} as Record<string,string>)[data.closingBlocker??'']??t("closing.blocked.other");
  const canSubmit = data.canClose && valid && validSummary && !unresolved && confirmed && (!discrepancy || discrepancyConfirmed) && !busy && !uncertain;
  function input(mode: string, value: string) {
    const clean = value.replace(',', '.');
    const allowed = new RegExp('^\\d{0,12}' + (precision ? '(?:\\.\\d{0,' + precision + '})?' : '') + '$');
    retype.current = '';
    if (!busy && !uncertain && allowed.test(clean)) setActual(values => ({ ...values, [mode]: clean }));
  }
  // Pads a complete amount to the currency precision. Empty or unfinished entries stay as typed.
  function format(mode: string) {
    const value = actual[mode] ?? '';
    if (busy || uncertain || !pattern.test(value)) return;
    retype.current = mode;
    setActual(values => ({ ...values, [mode]: amount(units(value, precision), precision) }));
  }
  function begin() {
    pending.current = true;
    guardClosing();
    callback.current?.(true);
    setBusy(true); setError('');
  }
  function end() { pending.current = false; setBusy(false); }
  // Only the server's confirmation leads here. The page stays locked until it is replaced.
  function finish() {
    try { sessionStorage.setItem('nota:shift-closed', String(Date.now())); } catch { /* Optional success notice. */ }
    leave('/');
  }
  // Reads the actual shift status after an unconfirmed request, before any retry.
  async function reconcile() {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, 3000));
      let status = '';
      try {
        const response = await fetch(terminalUrl({ view: 'closingStatus', register: profile, shift: attempted.current }), { cache: 'no-store', signal: AbortSignal.timeout(15000) });
        if (response.ok) status = (await response.json()).status;
      } catch { /* Still unknown. */ }
      if (status === 'closed') { finish(); return; }
      if (status === 'open') {
        releaseClosing();
        setUncertain(false); setConfirmation(''); setDiscrepancyConfirmation('');
        // ERPNext's own rejection, or the application's reason, when one was returned.
        setError(rejection.current ? t("closing.erpRejected") + " " + rejection.current : t("closing.notDone"));
        end(); request.retry(); return;
      }
      if (status !== 'processing') break;
    }
    closingUnresolved();
    setUncertain(true);
    setError(t("closing.unconfirmed"));
    end();
  }
  async function check() {
    if (pending.current) return;
    begin();
    await reconcile();
  }
  async function close() {
    if (pending.current || !canSubmit || !data) return;
    attempted.current = data.id;
    rejection.current = '';
    begin();
    try {
      const response = await fetch('/api/terminal', {
        signal: AbortSignal.timeout(45000), method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Nota-Request': '1' },
        body: JSON.stringify({ action: 'close', register: profile, opening_id: data.id,
          amounts: JSON.stringify(Object.fromEntries(data.rows.map(row => [row.mode, amount(units(actual[row.mode], precision), precision)]))),
          confirm: 'yes', confirm_discrepancy: discrepancyConfirmed ? 'yes' : '' }),
      });
      const result = await response.json();
      if (response.ok && result.confirmed) { finish(); return; }
      if (!response.ok && typeof result.error === 'string') rejection.current = result.erp ? result.error : serverMessage(result.error);
    } catch { /* Timeout or lost connection: the shift may already be closed. */ }
    await reconcile();
  }
  const operatorName = data.operator || operator;
  const money = (value: bigint) => display(amount(value, precision), symbol);
  const signed = (value: bigint) => (value > BigInt(0) ? '+' : '') + money(value);
  const netKnown = valid && validSummary;
  const netState = !netKnown ? 'pending' : discrepancy ? 'off' : 'ok';
  const locked = busy || uncertain;
  const meta = <>
    <span className="sc-badge" aria-hidden="true"><LockKeyhole size={20}/></span>
    <p className="sc-subtitle"><span>{data.register || profile}</span><span>{t("common.start")} {dateLabel(data.started)}</span><span>{duration(data.started, data.end)}</span></p>
    <p className="sc-operator"><span aria-hidden="true">{Array.from(operatorName.trim())[0]?.toLocaleUpperCase('bg')}</span><span><small>{t("common.operator")}</small><strong>{operatorName}</strong></span></p>
  </>;
  const keys = ['7', '8', '9', '⌫', '4', '5', '6', 'C', '1', '2', '3', '00', '0', '.'];
  return <div className="sc" ref={locate}>
    {header && createPortal(meta, header)}
    <div className="sc-grid">
      <section className="sc-side" aria-label={t("closing.overview")}>
        <div className="sc-net" data-state={netState} role="status">
          <span>{t("closing.netDifference")}</span>
          <strong>{netKnown ? signed(diff) : '—'}</strong>
          <small>{netState === 'ok' ? t("closing.balanced") : netState === 'off' ? t("closing.hasDifference") : t("closing.enterActual")}</small>
        </div>
        <dl className="sc-totals">
          <div><dt>{t("closing.totalExpected")}</dt><dd>{validSummary ? money(expected) : '—'}</dd></div>
          <div><dt>{t("closing.totalActual")}</dt><dd>{valid ? money(counted) : '—'}</dd></div>
        </dl>
        <p className="sc-entry">{t("closing.entering")} <strong>{active ? method(active).label : t("closing.noMethod")}</strong></p>
        <div className="sc-keypad" onBlur={event => { const next = event.relatedTarget; if (!event.currentTarget.contains(next) && next?.getAttribute('data-mode') !== active) format(active); }}>{keys.map(key => <button type="button" key={key} data-key={key} disabled={locked || !active || (key === '.' && !precision)} aria-label={key === '⌫' ? t("closing.backspace") : key === 'C' ? t("closing.clearAmount") : key === '.' ? t("closing.decimal") : key} onClick={() => input(active, keypadAmount(retype.current === active && !['⌫', 'C'].includes(key) ? '' : actual[active] || '', key, precision))}>{key === '⌫' ? <Delete size={22} aria-hidden="true"/> : key === '.' ? separators().decimal : key}</button>)}</div>
      </section>
      <div className="sc-main">
        <div className="sc-heading">
          <h3>{t("closing.cashReport")}</h3>
          <button type="button" className="sc-refresh" data-urgent={uncertain || undefined} disabled={busy} onClick={uncertain ? () => void check() : request.retry}><RefreshCw size={16} aria-hidden="true"/>{uncertain ? t("closing.checkStatus") : t("common.refresh")}</button>
        </div>
        {unresolved && <p role="alert" className="sc-note" data-tone="warn"><TriangleAlert size={17} aria-hidden="true"/>{hasUnfinishedTransaction ? t("closing.unfinishedSale") : data.unresolvedOrders === true ? t("closing.unfinishedOrders") : t("closing.ordersUnknown")}</p>}
        {!data.canClose && <p className="sc-note" data-tone="warn"><TriangleAlert size={17} aria-hidden="true"/><span>{closingRestriction}{data.closingDetail && <><br/><small>{data.closingDetail}</small></>}</span></p>}
        {!validSummary && <p role="alert" className="sc-note" data-tone="error"><TriangleAlert size={17} aria-hidden="true"/>{t("closing.incomplete")}</p>}
        <div className="sc-payments">{ordered.map(row => {
          const { label, Icon } = method(row.mode);
          let gap: bigint | null = null;
          if (validSummary && pattern.test(actual[row.mode] ?? '')) gap = units(actual[row.mode], precision) - units(row.expected, precision);
          const state = gap === null ? 'pending' : gap === BigInt(0) ? 'ok' : 'off';
          // Nothing typed is shown differently from an entered zero.
          const empty = !actual[row.mode];
          return <section className="sc-payment" key={row.mode} data-active={active === row.mode || undefined} data-state={state} onClick={() => setSelected(row.mode)}>
            <div className="sc-method">
              <button type="button" className="sc-pick" aria-pressed={active === row.mode} onClick={() => setSelected(row.mode)}><span aria-hidden="true"><Icon size={20}/></span>{label}</button>
              <small className="sc-difference">{gap === null ? (empty ? t("closing.notEntered") : t("closing.partial")) : gap === BigInt(0) ? <><Check size={14} aria-hidden="true"/>{t("closing.noDifference")}</> : t(gap < BigInt(0) ? 'closing.shortage' : 'closing.surplus', { amount: signed(gap) })}</small>
            </div>
            <p className="sc-figure"><small>{t("closing.opening")}</small><span>{display(row.opening, symbol)}</span></p>
            <p className="sc-figure"><small>{t("closing.expected")}</small><span>{display(row.expected, symbol)}</span></p>
            <label className="sc-actual"><small>{t("closing.actual")}</small><span data-empty={empty || undefined}><input disabled={locked} inputMode="decimal" autoComplete="off" placeholder={t("closing.enterAmount")} value={(actual[row.mode] ?? '').replace('.', separators().decimal)} data-mode={row.mode} onFocus={event => { setSelected(row.mode); event.currentTarget.select(); }} onBlur={event => { if (!event.relatedTarget?.closest('.sc-keypad')) format(row.mode); }} onChange={event => input(row.mode, event.target.value)}/>{!empty && <b aria-hidden="true">{symbol}</b>}</span></label>
          </section>;
        })}</div>
        <div className="sc-stats">
          <h3>{t("closing.salesTitle")}<small>{data.count === 0 ? t("closing.noSales") : t('closing.transactions', { count: data.count })}</small></h3>
          <dl>{[[t("common.sales"), data.sales], [t("common.returns"), data.returns], [t("common.turnoverVat"), data.turnover]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{display(value, symbol)}</dd></div>)}</dl>
        </div>
      </div>
    </div>
    <footer className="sc-footer">
      {error && <p className="sc-note" data-tone="error" role="alert"><TriangleAlert size={17} aria-hidden="true"/>{error}</p>}
      <div className="sc-confirms">
        {valid && discrepancy && <label><input type="checkbox" checked={discrepancyConfirmed} disabled={locked || unresolved} onChange={event => setDiscrepancyConfirmation(event.target.checked ? snapshot : '')}/>{t("closing.confirmDifferences")}</label>}
        <label><input type="checkbox" checked={confirmed} disabled={locked || !valid || !data.canClose || unresolved} onChange={event => setConfirmation(event.target.checked ? snapshot : '')}/>{t("closing.confirmFinal")}</label>
      </div>
      <button type="button" className="sc-submit" disabled={!canSubmit} onClick={() => void close()}><LockKeyhole size={18} aria-hidden="true"/>{busy ? t("closing.waiting") : t("closing.submit")}</button>
    </footer>
  </div>;
}
