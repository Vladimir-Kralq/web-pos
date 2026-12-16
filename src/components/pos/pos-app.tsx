"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { MAX_BARCODE_LENGTH, MAX_QUANTITY, actions, lineKey, lineTotal, type CartLine, type Operator, type OperatorAction, type Product } from "@/lib/pos/model";
import { acknowledgeCheckout, createQuoteRequest, forgetLegacySale, forgetTender, recoverSale, rememberTender, restoreCompletedTender, restoreLegacySale, restoreTender, sendSale } from "@/lib/pos/sales-client";
import type { SalePayment, SaleQuote, SaleRequest, SaleResult } from "@/lib/pos/sales";
import { playScanSound, prepareScanSound } from "@/lib/pos/scan-sound";
import { Barcode } from "./barcode";
import { CartFooter, CartTable, Scanner } from "./cart";
import { Dialog } from "../dialog";
import { useSwitchOperator } from "../switch";
import { erpCatalog } from "@/lib/pos/erp-catalog-client";
import type { Shift } from "@/lib/terminal";
import { PaymentDialog } from "./payment-dialog";
import { SalesHistoryDialog } from "./sales-history-dialog";
import { DailyReport } from "./daily-report";
import { ClosingPanel } from "./closing-panel";
import { closingInFlight } from "./closing-guard";
import { RegisterPanel } from "./register-panels";
import { SettingsPanel } from "./settings-panel";
import { usePreferences } from "./preferences";
import { useCartRecovery } from "./cart-recovery";
import "./preferences.css";
import { PosHeader } from "./pos-header";
import { ProductSearch } from "./product-search";
import { Button } from "./ui";
import { locale, serverMessage, t, type MessageKey } from "@/lib/i18n";
import { useLanguage } from "@/lib/i18n/react";

type Panel = OperatorAction | "search" | "history" | "registerHistory" | "clear" | "payment" | "barcode";

const panelTitles: Record<Exclude<Panel, "payment" | "history">, MessageKey> = {
  ...actions,
  closeShift: "panel.closeShift",
  search: "cart.addItem",
  clear: "panel.clear",
  barcode: "common.barcode",
  registerHistory: "salesHistory.registerHistory",
};

export function PosApp({ user, profile, shift, currency }: {
  user: Operator;
  profile: string;
  shift: Shift;
  currency: string;
}) {

  const language = useLanguage();
  const catalog = useMemo(() => erpCatalog(shift.id), [shift.id]);
  const { logout, busy, error: sessionError } = useSwitchOperator(shift.id);
  const symbol = new Intl.NumberFormat(locale(), { style: "currency", currency })
    .formatToParts(0).find(({ type }) => type === "currency")?.value ?? currency;

  const [lines, setLines] = useState<CartLine[]>([]);
  const { protect, notice: recoveryNotice, ready: recoveryReady } = useCartRecovery(user.id, profile, shift.id, lines, setLines);
  const [leaving, setLeaving] = useState(false);
  const [panelBusy, setPanelBusy] = useState(false);
  const [pendingSale, setPendingSale] = useState<SaleRequest | null>(null);
  const [saleReview, setSaleReview] = useState<SaleRequest | null>(null);
  const [quoteRequest, setQuoteRequest] = useState<SaleRequest | null>(null);
  const [quote, setQuote] = useState<SaleQuote | null>(null);
  const [quoteBusy, setQuoteBusy] = useState(false);
  const [quoteError, setQuoteError] = useState("");
  const [saleReady, setSaleReady] = useState(false);
  const [saleRecoveryError, setSaleRecoveryError] = useState("");
  const [recoveryRevision, setRecoveryRevision] = useState(0);
  const checkoutBusy = useRef(false);
  const [paymentBusy, setPaymentBusy] = useState(false);
  const [saleDocument, setSaleDocument] = useState("");
  const [completedRecovery, setCompletedRecovery] = useState<{ key: string; document: string } | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [barcode, setBarcode] = useState("");
  const [labelBarcode, setLabelBarcode] = useState("");
  const [error, setError] = useState("");
  const scanner = useRef<HTMLInputElement>(null);
  const queue = useRef(Promise.resolve());
  const lifetime = useRef<AbortController | null>(null);
  const [pendingScans, setPendingScans] = useState(0);
  const logoutRunning = useRef(false);
  const safeLogout = useCallback(async () => {
    if (logoutRunning.current || closingInFlight() || checkoutBusy.current) return;
    logoutRunning.current = true;
    setLeaving(true);
    // Stop outstanding lookups before snapshotting so a stalled scan cannot
    // hold an unattended authenticated session open or change the saved draft.
    lifetime.current?.abort();
    try { await queue.current; if (recoveryReady) await protect(); await logout(); }
    finally {
      lifetime.current = new AbortController();
      setPendingScans(0);
      logoutRunning.current = false;
      setLeaving(false);
    }
  }, [logout, protect, recoveryReady]);
  const { value: preferences, setValue: setPreferences, warning: idleWarning, storageWarning } = usePreferences(user.id, safeLogout);
  const audio = useRef<AudioContext | null>(null);
  const [lastAdded, setLastAdded] = useState<string | null>(null);
  const total = lines.reduce((sum, line) => sum + lineTotal(line), 0);
  const cartLocked = leaving || !recoveryReady || !saleReady || Boolean(saleRecoveryError) || quoteBusy || paymentBusy || Boolean(pendingSale || quoteRequest);
  const cartSnapshot = useRef({ lines, protect });
  useEffect(() => { cartSnapshot.current = { lines, protect }; }, [lines, protect]);

  useEffect(() => {
    const session = new AbortController();
    lifetime.current = session;
    return () => {
      session.abort();
      lifetime.current?.abort();
      if (audio.current) void audio.current.close().catch(() => {});
      audio.current = null;
    };
  }, []);

  useEffect(() => {
    // The cart draft loads asynchronously too. Apply server sale recovery last
    // so a delayed draft response cannot replace an authoritative transaction.
    if (!recoveryReady) return;
    let active = true;
    void recoverSale().then(async result => {
      if (!active) return;
      setSaleRecoveryError(result.blocked ?? "");
      if (result.completed) {
        setSaleDocument(result.completed.document);
        const completed = restoreCompletedTender(result.completed.key, profile, shift.id);
        const snapshot = cartSnapshot.current;
        if (!completed && snapshot.lines.length) {
          setCompletedRecovery(result.completed);
          setSaleRecoveryError("Има приключена продажба. Проверете документа и изчистете запазената количка, преди да продължите.");
          setSaleReady(true);
          return;
        }
        const cart = completed && sameCart(snapshot.lines, completed) ? [] : snapshot.lines;
        setLines(cart);
        if (await snapshot.protect(cart)) {
          forgetTender(result.completed.key);
          void acknowledgeCheckout(result.completed.key);
        }
        if (!active) return;
      }
      if (result.pending) {
        const request = result.pending;
        setLines((result.quote?.lines ?? request.lines).map(line => ({
          product: { ...line, name: line.code, barcode: line.barcode ?? "", fractional: Boolean(line.quantityMilli % 1000) },
          quantity: line.quantityMilli / 1000,
        })));
        if (result.awaitingPayment) {
          setQuoteRequest(request);
          setQuote(result.quote ?? null);
          if (result.quote) {
            const tender = restoreTender(request, result.quote);
            if (tender) setPendingSale(tender);
          }
          if (!result.quote) setQuoteError("Проверете черновата в ERPNext, преди да приемете плащане.");
        } else setPendingSale(request);
        if (result.review) setSaleReview(request);
        setPanel("payment");
      } else {
        const legacy = restoreLegacySale(profile, shift.id);
        if (legacy) {
          setLines(legacy.cart);
          setPendingSale(legacy.request);
          setPanel("payment");
        }
      }
      setSaleReady(true);
    });
    return () => { active = false; };
  }, [profile, shift.id, recoveryReady, recoveryRevision]);

  async function clearCompletedCart() {
    if (!completedRecovery || checkoutBusy.current || leaving) return;
    checkoutBusy.current = true;
    setPaymentBusy(true);
    try {
      setLines([]);
      if (await protect([])) {
        forgetTender(completedRecovery.key);
        void acknowledgeCheckout(completedRecovery.key);
        setCompletedRecovery(null);
        setSaleRecoveryError("");
      } else setSaleRecoveryError(t("cart.saveUnavailable"));
    } finally {
      checkoutBusy.current = false;
      setPaymentBusy(false);
    }
  }

  async function openPayment(request?: SaleRequest) {
    if (checkoutBusy.current || leaving || !recoveryReady || !saleReady || saleRecoveryError || pendingScans > 0) return;
    const existing = request ?? quoteRequest;
    let draft: SaleRequest;
    try {
      draft = existing ?? createQuoteRequest(lines, profile, shift.id, currency, total);
    } catch (error) {
      setError(error instanceof Error ? error.message : t("payment.prepareFailed"));
      return;
    }
    checkoutBusy.current = true;
    setQuoteBusy(true);
    setQuoteError("");
    setQuoteRequest(draft);
    setPanel("payment");
    try {
      const result = await sendSale("quote", draft);
      if ("lines" in result) {
        setQuote(result);
        setLines(current => current.map(line => {
          const price = result.lines.find(row => row.code === line.product.code && row.unit === line.product.unit);
          return price ? { ...line, product: { ...line.product, priceCents: price.priceCents } } : line;
        }));
      } else if ("error" in result) {
        setQuoteError(result.error);
        if (result.state !== "unknown") {
          setQuoteRequest(null);
          const prices = result.priceUpdates;
          if (prices) setLines(current => current.map(line => {
            const price = prices.find(row => row.code === line.product.code && row.unit === line.product.unit);
            return price ? { ...line, product: { ...line.product, priceCents: price.priceCents } } : line;
          }));
        }
      }
    } finally {
      checkoutBusy.current = false;
      setQuoteBusy(false);
    }
  }

  async function cancelQuote() {
    if (checkoutBusy.current) return;
    if (pendingSale) {
      if (pendingSale.key === saleReview?.key) {
        setPendingSale(null);
        setQuote(null);
        setQuoteRequest(null);
        closePanel();
      }
      return;
    }
    if (!quoteRequest) { closePanel(); return; }
    checkoutBusy.current = true;
    setQuoteBusy(true);
    try {
      const result = await sendSale("abandon", quoteRequest);
      if ("error" in result && result.state === "rejected") {
        setQuote(null);
        setQuoteRequest(null);
        closePanel();
      } else {
        setQuoteError("error" in result ? result.error : "Проверете състоянието на продажбата.");
      }
    } finally {
      checkoutBusy.current = false;
      setQuoteBusy(false);
    }
  }

  async function confirmSale(payment: SalePayment): Promise<SaleResult> {
    if (checkoutBusy.current || leaving) return { error: t("common.waiting"), state: "not_sent" };
    const request = pendingSale ?? (quote && quoteRequest && {
      ...quoteRequest, ...quote, payment,
    });
    if (!request) return { error: "Изчакайте сумата от ERPNext.", state: "not_sent" };
    checkoutBusy.current = true;
    setPaymentBusy(true);
    try {
      const action = quote ? "submit" : "status";
      if (action === "submit") rememberTender(request);
      const response = await sendSale(action, request);
      if (action === "submit" && "error" in response && response.state === "not_sent") {
        const recovered = await recoverSale();
        if (recovered.pending?.key === request.key && recovered.awaitingPayment === false && !recovered.quote) {
          setPendingSale(recovered.pending);
          setQuote(null);
        }
      }
      const result: SaleResult = "lines" in response
        ? { error: "Възстановете актуалното състояние на продажбата.", state: "unknown" } : response;
      if ("document" in result) {
        setPendingSale(null);
        setQuote(null);
        setQuoteRequest(null);
        const cart = saleReview?.key === request.key && !sameCart(lines, request) ? lines : [];
        if (saleReview?.key === request.key) {
          setSaleReview(null);
        }
        setLines(cart);
        setLastAdded(null);
        setError("");
        setSaleDocument(result.document);
        // Persist the post-sale cart before forgetting recovery. Otherwise a
        // refresh between checkout and the debounced save can restore paid items.
        if (await protect(cart)) {
          forgetLegacySale(request);
          forgetTender(request.key);
          void acknowledgeCheckout(request.key);
        }
        closePanel();
      } else if (result.state === "review") {
        setSaleReview(request);
        setPendingSale(request);
        setQuote(null);
      } else if (result.state === "unknown" || (pendingSale && result.state === "not_sent")) {
        if (result.state === "unknown" && saleReview?.key === request.key) setSaleReview(null);
        setPendingSale(request);
      } else if (result.state === "rejected") {
        forgetLegacySale(request);
        forgetTender(request.key);
        setPendingSale(null);
        setQuote(null);
        setQuoteRequest(null);
        if (saleReview?.key === request.key) setSaleReview(null);
      }
      return result;
    } finally {
      checkoutBusy.current = false;
      setPaymentBusy(false);
    }
  }

  function focusScanner() {
    requestAnimationFrame(() => {
      if (document.querySelector("dialog[open], [popover]:popover-open")) return;
      if (document.activeElement?.closest("[data-quantity-editor]")) return;
      scanner.current?.focus({ preventScroll: true });
    });
  }

  function closePanel() {
    if (panelBusy || leaving) return;
    setPanel(null);
    focusScanner();
  }

  function openPanel(next: Panel) {
    if (leaving || checkoutBusy.current || panelBusy || panel === "payment") return;
    setPanel(next);
  }

  function addProduct(product: Product, scannedBarcode?: string) {
    if (cartLocked) return;
    const key = lineKey(product);
    setError("");
    setLastAdded(key);
    setLines((current) => {
      if (!current.some((line) => lineKey(line.product) === key)) {
        return [...current, { product, quantity: 1, scannedBarcode }];
      }
      return current.map((line) => lineKey(line.product) === key
        ? {
          ...line,
          product,
          scannedBarcode: scannedBarcode ?? line.scannedBarcode,
          quantity: Math.min(MAX_QUANTITY, Math.round((line.quantity + 1) * 1000) / 1000),
        }
        : line);
    });
  }

  function scan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (cartLocked) return;
    const input = scanner.current;
    const session = lifetime.current;
    const value = input?.value.trim();
    if (!input || !value || !session) return;

    // Clear immediately so the next keyboard scan can start during this lookup.
    input.value = "";
    setBarcode("");
    focusScanner();
    setPendingScans((count) => count + 1);
    audio.current = prepareScanSound(audio.current);

    queue.current = queue.current.then(async () => {
      if (session.signal.aborted) return;
      let success = false;
      try {
        const product = await catalog.findByBarcode(value, session.signal);
        if (session.signal.aborted) return;
        if (product) {
          addProduct(product, product.barcode);
          success = true;
        } else {
          setError(t("pos.noItem", { barcode: value }));
        }
      } catch (error) {
        if (session.signal.aborted) return;
        setError(error instanceof Error ? serverMessage(error.message) : t("pos.barcodeUnavailable"));
      } finally {
        if (!session.signal.aborted) {
          setPendingScans((count) => count - 1);
          playScanSound(audio.current, success);
          focusScanner();
        }
      }
    });
  }

  return (
    <div lang={language} className="register flex flex-col" data-theme={preferences.theme} data-scale={preferences.scale} data-cart-side={preferences.cart} data-keyboard-side={preferences.keyboard}>
      <PosHeader shiftStarted={shift.started} user={user} onAction={openPanel} onHistory={() => openPanel("history")} onLogout={() => { void safeLogout().catch(() => {}); }} loggingOut={busy || leaving || quoteBusy || paymentBusy} onFullscreen={focusScanner} />
      {idleWarning && <p role="alert" className="pos-alert alert-warning">{t("pos.idleWarning")}</p>}
      {recoveryNotice && <p role="status" className="pos-alert alert-warning">{recoveryNotice}</p>}
      {!recoveryReady && <p role="status" className="pos-alert">{t("pos.checkingCart")}</p>}
      {recoveryReady && !saleReady && <p role="status" className="pos-alert">{t("payment.checkingSale")}</p>}
      {saleRecoveryError && (
        <div role="alert" className="pos-alert alert-warning">
          <p>{serverMessage(saleRecoveryError)}</p>
          {completedRecovery
            ? <Button disabled={paymentBusy || leaving} onClick={clearCompletedCart}>{t("payment.clearCompletedCart")}</Button>
            : <Button onClick={() => { setSaleReady(false); setSaleRecoveryError(""); setRecoveryRevision(value => value + 1); }}>{t("common.retry")}</Button>}
        </div>
      )}
      {leaving && <p role="status" className="pos-alert alert-warning">{t("pos.savingAndLeaving")}</p>}
      <main inert={cartLocked} className="flex min-h-0 flex-1 flex-col gap-3 px-4 py-3 sm:gap-4 sm:px-6 sm:py-4">
        <div className="pos-cart-title flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-[1.65rem] leading-tight font-bold tracking-tight">{t("pos.cart")}</h1>
          <span className="text-sm font-medium text-muted">{profile} {t("pos.shift")} {shift.id}</span>
        </div>
        <div className="pos-scanner"><Scanner onSearch={() => setPanel("search")}>
          <form onSubmit={scan} className="flex min-w-0 gap-2">
            <input ref={scanner} autoFocus className="field min-h-12 !pl-11 tabular-nums" autoComplete="off" spellCheck={false} aria-label={t("common.barcode")} maxLength={MAX_BARCODE_LENGTH} placeholder={t("pos.scanPlaceholder")} value={barcode} onChange={(event) => setBarcode(event.target.value)} />
            {barcode && <Button type="submit" className="shrink-0 !px-3">{t("pos.enter")}</Button>}
          </form>
        </Scanner></div>
        {pendingScans > 0 && <p className="sr-only" role="status">{t("pos.processingScans")} {pendingScans}</p>}
        {(sessionError || error) && <p className="pos-alert alert-danger break-all" role="alert">{serverMessage(sessionError || error)}</p>}
        {saleReview && (
          <div className="pos-alert flex flex-wrap items-center justify-between gap-2" role="status">
            <span>{t("payment.reviewNotice")}</span>
            <Button onClick={() => { setPendingSale(saleReview); setPanel("payment"); }}>{t("payment.checkPayment")}</Button>
          </div>
        )}
        {saleDocument && <p className="pos-alert alert-success break-all" role="status">{t("payment.success", { document: saleDocument })}</p>}
        <CartTable
          lines={lines}
          symbol={symbol}
          onBarcode={(value) => { setLabelBarcode(value); setPanel("barcode"); }}
          lastAdded={lastAdded}
          onQuantity={(code, quantity) => setLines((current) => current.map((line) => lineKey(line.product) === code ? { ...line, quantity } : line))}
          onQuantityCommit={focusScanner}
          onRemove={(code) => { if (lastAdded === code) setLastAdded(null); setLines((current) => current.filter((line) => lineKey(line.product) !== code)); focusScanner(); }}
        />
      </main>
      <CartFooter currency={currency} count={lines.length} total={total} busy={pendingScans > 0 || cartLocked} onClear={() => setPanel("clear")} onPay={() => void openPayment()} />
      {panel === "payment" ? (
        <PaymentDialog
          total={pendingSale?.totalCents ?? quote?.totalCents ?? 0}
          currency={currency}
          close={() => void cancelQuote()}
          pricing={quoteBusy}
          quoteError={quoteError}
          onQuote={() => void openPayment()}
          cardAvailable={quote?.cardAvailable === true}
          cashAvailable={quote?.cashAvailable === true}
          pendingPayment={pendingSale?.payment}
          review={Boolean(pendingSale && pendingSale.key === saleReview?.key)}
          onConfirm={confirmSale}
        />
      ) : panel === "history" ? (
        <SalesHistoryDialog close={closePanel} onRegisterHistory={() => setPanel("registerHistory")} />
      ) : panel && (
        <Dialog register label={t(panelTitles[panel])} close={closePanel} busy={panelBusy || leaving}>
          <fieldset disabled={leaving} className="min-w-0 border-0 p-0">
          {panel === "barcode" && <Barcode value={labelBarcode} />}
          {panel === "search" && <ProductSearch symbol={symbol} search={catalog.searchProducts} view={preferences.view} showSearch={preferences.search} onAdd={(product) => { addProduct(product); closePanel(); }} />}
          {panel === "clear" && (
            <div className="space-y-4">
              <p>{t("pos.clearConfirm")}</p>
              <div className="flex flex-wrap justify-end gap-2">
                <Button onClick={closePanel}>{t("common.cancel")}</Button>
                <Button primary onClick={() => { setLines([]); setLastAdded(null); setError(""); closePanel(); }}>{t("common.clear")}</Button>
              </div>
            </div>
          )}
          {['shift','openShifts','fiscal'].includes(panel) && <RegisterPanel view={panel} profile={profile}/>}
          {panel === "registerHistory" && <div className="space-y-4"><Button onClick={() => setPanel("history")}>{t("salesHistory.back")}</Button><RegisterPanel view="history" profile={profile}/></div>}
          {panel === 'report' && <DailyReport profile={profile} currency={currency}/>}
          {panel === 'closeShift' && <ClosingPanel hasUnfinishedTransaction={lines.length > 0 || pendingScans > 0 || !recoveryReady || !saleReady || Boolean(saleRecoveryError || pendingSale || quoteRequest || saleReview) || quoteBusy || paymentBusy} profile={profile} operator={user.name} currency={currency} onBusyChange={setPanelBusy}/>}
          {panel === 'settings' && <SettingsPanel value={preferences} change={setPreferences} storageWarning={storageWarning} onFiscal={()=>setPanel('fiscal')}/>}
          </fieldset>
        </Dialog>
      )}
    </div>
  );
}

function sameCart(cart: CartLine[], request: SaleRequest) {
  return cart.length === request.lines.length && request.lines.every(line => cart.some(row =>
    row.product.code === line.code && row.product.unit === line.unit &&
    Math.round(row.quantity * 1000) === line.quantityMilli));
}
