"use client";

import { Banknote, CreditCard, Delete, LoaderCircle, Wallet } from "lucide-react";
import { useId, useRef, useState } from "react";
import { money } from "@/lib/pos/model";
import { CARD_TRANSACTION, MAX_SALE_CENTS, type SalePayment, type SaleResult } from "@/lib/pos/sales";
import { Dialog } from "../dialog";
import { Button } from "./ui";
import { separators, serverMessage, t } from "@/lib/i18n";
import { useLanguage } from "@/lib/i18n/react";

const methods = [
  { value: "cash", label: "closing.cash", icon: Banknote },
  { value: "card", label: "closing.card", icon: CreditCard },
  { value: "mixed", label: "payment.mixed", icon: Wallet },
] as const;

type Method = typeof methods[number]["value"];

const keypad = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ",", "0", "⌫"];
const cashAmounts = [500, 1000, 2000, 5000];
const amountPattern = /^\d+(?:[,.]\d{0,2})?$/;

function readCents(value: string) {
  if (!amountPattern.test(value)) return null;
  const [units, fraction = ""] = value.split(/[,.]/);
  const cents = Number(units + fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : null;
}

function amountDraft(cents: number) {
  const digits = String(cents).padStart(3, "0");
  return `${digits.slice(0, -2)}${separators().decimal}${digits.slice(-2)}`;
}

export function PaymentDialog({ total, currency, close, pendingPayment, onConfirm, pricing, quoteError, onQuote, cardAvailable, cashAvailable, review }: {
  total: number;
  currency: string;
  close: () => void;
  pendingPayment?: SalePayment;
  pricing: boolean;
  quoteError: string;
  onQuote: () => void;
  cardAvailable: boolean;
  cashAvailable: boolean;
  review: boolean;
  onConfirm: (payment: SalePayment) => Promise<SaleResult>;
}) {
  useLanguage();
  const decimal = separators().decimal;
  const amountId = useId();
  const currencyId = useId();
  const errorId = useId();
  const referenceId = useId();
  const [method, setMethod] = useState<Method>(pendingPayment?.method ?? (!cashAvailable && cardAvailable ? "card" : "cash"));
  const [draft, setDraft] = useState(() => pendingPayment ? amountDraft(pendingPayment.receivedCents) : "");
  const [replaceDraft, setReplaceDraft] = useState(false);
  const [cardReference, setCardReference] = useState(pendingPayment && pendingPayment.method !== "cash" ? pendingPayment.cardReference : "");
  const [busy, setBusy] = useState(false);
  const [saleError, setSaleError] = useState("");
  const inFlight = useRef(false);
  const locked = busy || pricing || Boolean(pendingPayment);
  const totalValid = Number.isSafeInteger(total) && total > 0 && total <= MAX_SALE_CENTS;
  const hasCash = method !== "card";
  const cash = hasCash ? readCents(draft) : null;
  const received = method === "card" ? total : cash ?? 0;
  const remaining = totalValid ? Math.max(0, total - received) : 0;
  const change = totalValid && method === "cash" ? Math.max(0, received - total) : 0;
  const error = !totalValid
    ? t("payment.invalidTotal")
    : hasCash && draft !== "" && (cash === null || cash > MAX_SALE_CENTS)
      ? t("payment.invalidAmount")
      : method === "mixed" && cash !== null && (cash <= 0 || cash >= total)
        ? t("payment.invalidMixed")
        : "";
  const reference = cardReference.trim();
  const canConfirm = !error && (method === "cash" ? cashAvailable : cardAvailable && (method === "card" || cashAvailable)) &&
    (method === "card" || (cash !== null && (method === "mixed" || remaining === 0))) &&
    (method === "cash" || CARD_TRANSACTION.test(reference));
  const quickAmounts = method === "cash"
    ? cashAmounts.filter((amount) => amount > total)
    : [...new Set([...cashAmounts, Math.floor(total / 2)])]
      .filter((amount) => amount > 0 && amount < total)
      .sort((a, b) => a - b);
  const display = (cents: number) => `${money(cents)} ${currency}`;

  function updateDraft(value: string, preset = false) {
    setDraft(value);
    setReplaceDraft(preset);
    if (method === "mixed" && value !== draft) setCardReference("");
    setSaleError("");
  }

  function pressKey(key: string) {
    if (key === "⌫") {
      updateDraft(draft.slice(0, -1));
      return;
    }

    const current = replaceDraft ? "" : draft;
    const digit = key === "," ? decimal : key;
    const next = current === "" && key === "," ? "0" + decimal : current + digit;
    if (readCents(next) !== null) updateDraft(next);
  }

  async function confirm() {
    if (inFlight.current || (!pendingPayment && !canConfirm)) return;
    const payment = pendingPayment ?? (method === "cash"
      ? { method, receivedCents: cash ?? 0 }
      : { method, receivedCents: cash ?? 0, cardReference: reference });

    inFlight.current = true;
    setBusy(true);
    setSaleError("");
    try {
      const result = await onConfirm(payment);
      if ("error" in result) {
        if (result.priceUpdates?.length) {
          setDraft("");
          setReplaceDraft(false);
          setCardReference("");
        }
        setSaleError(result.error);
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog register label={t("common.payment")} close={close} busy={busy || pricing || (Boolean(pendingPayment) && !review)}>
      <div className="grid gap-3 [.pos-dialog:has(&)]:p-0! sm:[.pos-dialog:has(&)]:w-[min(calc(100%_-_2rem),52rem)]! sm:[.pos-dialog>div:has(>&)]:py-3!">
        <div className="rounded-xl border border-line bg-subtle px-4 py-3 sm:flex sm:items-center sm:justify-between sm:gap-4">
          <p className="text-sm font-medium text-muted">{t("cart.total")}</p>
          <p className="break-all text-3xl font-extrabold tabular-nums text-primary">{totalValid ? display(total) : "—"}</p>
        </div>

        {pricing && <p className="text-sm text-muted" role="status">{t("payment.pricing")}</p>}
        {quoteError && <p className="text-sm font-medium text-danger" role="alert">{serverMessage(quoteError)}</p>}
        <div className="grid grid-cols-3 gap-2" role="group" aria-label={t("common.paymentMethod")}>
          {methods.map(({ value, label, icon: Icon }) => (
            <Button
              key={value}
              primary={method === value}
              disabled={locked || !totalValid || (value === "cash" ? !cashAvailable : !cardAvailable || (value === "mixed" && !cashAvailable))}
              aria-pressed={method === value}
              data-focus={value === "cash" ? "" : undefined}
              className="min-h-14 flex-col gap-1 !px-1 text-sm sm:flex-row"
              onClick={() => {
                if (method === value) return;
                setMethod(value);
                setCardReference("");
                setSaleError("");
              }}
            >
              <Icon size={18} aria-hidden="true" />{t(label)}
            </Button>
          ))}
        </div>

        <div className={hasCash ? "grid items-start gap-3 sm:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] sm:gap-4" : undefined}>
          <div className="grid min-w-0 gap-3">
            {hasCash && (
              <div className="grid gap-2">
                <label htmlFor={amountId} className="text-sm font-semibold">
                  {method === "mixed" ? t("payment.receivedCash") : t("payment.received")}
                </label>
                <div className="relative">
                  <input
                    id={amountId}
                    className="field min-h-12 min-w-0 !pr-12 text-right text-xl font-bold tabular-nums"
                    type="text"
                    inputMode="none"
                    autoComplete="off"
                    disabled={locked || !totalValid}
                    placeholder={"0" + decimal + "00"}
                    aria-invalid={Boolean(error)}
                    aria-describedby={error ? `${currencyId} ${errorId}` : currencyId}
                    value={draft}
                    onFocus={(event) => event.currentTarget.select()}
                    onChange={(event) => updateDraft(event.target.value)}
                  />
                  <span id={currencyId} className="pointer-events-none absolute inset-y-0 right-3.5 flex items-center text-sm font-semibold text-muted">{currency}</span>
                </div>
                <div className="flex flex-wrap gap-2" role="group" aria-label={t("payment.quickAmounts")}>
                  {method === "cash" && <Button disabled={locked || !totalValid} onClick={() => updateDraft(amountDraft(total), true)}>{t("payment.exact")}</Button>}
                  {totalValid && quickAmounts.map((amount) => (
                    <Button key={amount} disabled={locked} className="tabular-nums" onClick={() => updateDraft(amountDraft(amount), true)}>
                      {display(amount)}
                    </Button>
                  ))}
                  <Button disabled={locked || !totalValid || draft === ""} onClick={() => updateDraft("")}>{t("payment.reset")}</Button>
                </div>
              </div>
            )}

            <dl className="m-0 grid gap-1 rounded-xl border border-line bg-subtle px-4 py-3 text-sm" aria-live="polite">
              {method === "card" && (
                <div className="flex justify-between gap-3">
                  <dt>{t("payment.cardAmount")}</dt>
                  <dd className="m-0 text-right font-bold tabular-nums">{totalValid ? display(total) : "—"}</dd>
                </div>
              )}
              <div className="flex justify-between gap-3">
                <dt>{t("payment.change")}</dt>
                <dd className="m-0 text-right font-bold tabular-nums text-success">{error ? "—" : display(change)}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt>{method === "mixed" ? t("payment.remainingCard") : t("payment.remaining")}</dt>
                <dd className="m-0 text-right font-bold tabular-nums">{error ? "—" : display(remaining)}</dd>
              </div>
            </dl>
            {totalValid && error && <p id={errorId} className="text-sm font-medium text-danger" role="alert">{error}</p>}
            {method !== "cash" && (
              <div className="grid gap-2">
                <label htmlFor={referenceId} className="text-sm font-semibold">{t("payment.reference")}</label>
                <input
                  id={referenceId}
                  className="field min-h-11"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  aria-describedby={referenceId + "-hint"}
                  aria-invalid={Boolean(reference) && !CARD_TRANSACTION.test(reference)}
                  disabled={locked || !totalValid || !cardAvailable}
                  placeholder={t("payment.referencePlaceholder")}
                  maxLength={23}
                  value={cardReference}
                  onChange={(event) => { setCardReference(event.target.value); setSaleError(""); }}
                />
                <p id={referenceId + "-hint"} className="text-sm text-muted">{t("payment.referenceHint")}</p>
              </div>
            )}
          </div>

          {hasCash && (
            <div className="grid grid-cols-3 gap-2" role="group" aria-label={t("payment.keypad")}>
              {keypad.map((key) => (
                <Button
                  key={key}
                  disabled={locked || !totalValid}
                  className="min-h-12 touch-manipulation text-lg font-bold tabular-nums"
                  aria-label={key === "⌫" ? t("closing.backspace") : key === "," ? t("closing.decimal") : undefined}
                  onClick={() => pressKey(key)}
                >
                  {key === "⌫" ? <Delete size={19} aria-hidden="true" /> : key === "," ? decimal : key}
                </Button>
              ))}
            </div>
          )}
        </div>

        {saleError && <p className="text-sm font-medium text-danger" role="alert">{serverMessage(saleError)}</p>}
        {pendingPayment && !saleError && !busy && (
          <p className="text-sm text-muted" role="status">{review ? t("payment.review")
            : t("payment.unfinished")}</p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button disabled={busy || pricing || (Boolean(pendingPayment) && !review)} onClick={close}>{review ? t("common.close") : t("common.cancel")}</Button>
          {!totalValid && !pendingPayment ? (
            <Button primary disabled={pricing} onClick={onQuote}>{pricing ? t("payment.calculating") : t("payment.checkTotal")}</Button>
          ) : (
            <Button primary disabled={busy || (!pendingPayment && !canConfirm)} onClick={() => void confirm()}>
              {busy && <LoaderCircle size={18} className="animate-spin" aria-hidden="true" />}
              {busy ? t("payment.processing") : pendingPayment ? t("payment.continue") : t("payment.confirm")}
            </Button>
          )}
          {busy && <span className="sr-only" role="status">{t("payment.saving")}</span>}
        </div>
      </div>
    </Dialog>
  );
}
