"use client";

import { CreditCard, Minus, Plus, ScanBarcode, ShoppingCart, Trash2 } from "lucide-react";
import { useState } from "react";
import { MAX_QUANTITY, lineKey, lineTotal, money, unitLabel, type CartLine } from "@/lib/pos/model";
import { Button } from "./ui";
import { separators, t } from "@/lib/i18n";

function Quantity({ line, onChange, onCommit }: {
  line: CartLine;
  onChange: (quantity: number) => void;
  onCommit: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const fractional = line.product.fractional;

  function commit() {
    if (draft === null) return;
    const normalized = draft.trim().replace(",", ".");
    const valid = fractional ? /^\d+(\.\d{1,3})?$/ : /^\d+$/;
    const value = Number(normalized);
    if (valid.test(normalized) && value > 0 && value <= MAX_QUANTITY) onChange(value);
    setDraft(null);
  }

  return (
    <div data-quantity-editor className="quantity flex w-fit items-center overflow-hidden rounded-xl border border-line bg-surface">
      <button type="button" className="quantity-key" aria-label={t("cart.decrease", { name: line.product.name })} disabled={line.quantity <= 1} onClick={() => onChange(Math.round((line.quantity - 1) * 1000) / 1000)}><Minus size={15} /></button>
      <input
        className="h-11 w-16 border-x border-line text-center tabular-nums"
        aria-label={t("cart.quantityOf", { name: line.product.name })}
        inputMode={fractional ? "decimal" : "numeric"}
        value={draft ?? String(line.quantity).replace(".", separators().decimal)}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.currentTarget.blur();
            onCommit();
          }
          if (event.key === "Escape") setDraft(null);
        }}
      />
      <button type="button" className="quantity-key" aria-label={t("cart.increase", { name: line.product.name })} disabled={line.quantity + 1 > MAX_QUANTITY} onClick={() => onChange(Math.round((line.quantity + 1) * 1000) / 1000)}><Plus size={15} /></button>
    </div>
  );
}

export function CartTable({ lines, symbol, lastAdded, onBarcode, onQuantity, onQuantityCommit, onRemove }: {
  lines: readonly CartLine[];
  symbol: string;
  lastAdded: string | null;
  onBarcode: (barcode: string) => void;
  onQuantity: (barcode: string, quantity: number) => void;
  onQuantityCommit: () => void;
  onRemove: (barcode: string) => void;
}) {
  return (
    <div className="card cart-panel flex min-h-0 flex-1 flex-col overflow-auto">
      <table className="cart-table w-full border-collapse text-left text-sm">
        <caption className="sr-only">{t("cart.caption")}</caption>
        <thead className="sticky top-0 z-10 bg-subtle text-muted">
          <tr>
            <th scope="col">№</th>
            <th scope="col">{t("common.barcode")}</th>
            <th scope="col" className="w-full">{t("common.item")}</th>
            <th scope="col">{t("common.quantity")}</th>
            <th scope="col">{t("cart.unit")}</th>
            <th scope="col" className="text-right">{t("cart.unitPrice")}</th>
            <th scope="col" className="text-right">{t("common.amount")}</th>
            <th scope="col"><span className="sr-only">{t("cart.remove")}</span></th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line, index) => {
            const barcode = line.scannedBarcode ?? line.product.barcode;
            return (
            <tr key={lineKey(line.product)} data-last-added={lastAdded === lineKey(line.product) || undefined} className="border-b border-line data-[last-added=true]:bg-primary-soft">
              <td className="text-muted">{index + 1}</td>
              <td className="cart-barcode text-muted tabular-nums">
                {/^[\x20-\x7E]+$/.test(barcode) ? (
                  <button type="button" className="max-w-40 cursor-pointer truncate align-middle hover:underline"
                    title={barcode} aria-label={t("cart.showBarcode", { barcode })} onClick={() => onBarcode(barcode)}>
                    {barcode}
                  </button>
                ) : barcode || t("common.noBarcode")}
              </td>
              <td className="cart-name font-semibold">{line.product.name}</td>
              <td className="cart-quantity"><Quantity line={line} onChange={(quantity) => onQuantity(lineKey(line.product), quantity)} onCommit={onQuantityCommit} /></td>
              <td className="cart-unit text-muted">{unitLabel(line.product.unit)}</td>
              <td className="cart-price text-right tabular-nums">{money(line.product.priceCents)} {symbol}<span className="mobile-price-unit">/{unitLabel(line.product.unit)}</span></td>
              <td className="cart-sum text-right font-bold tabular-nums">{money(lineTotal(line))} {symbol}</td>
              <td className="cart-remove"><Button className="!px-3 text-danger" aria-label={t("common.removeName", { name: line.product.name })} onClick={() => onRemove(lineKey(line.product))}><Trash2 size={17} /></Button></td>
            </tr>
            );
          })}
        </tbody>
      </table>
      {lines.length === 0 && (
        <div className="grid flex-1 place-items-center p-8 text-center">
          <div>
            <div className="mx-auto mb-4 grid size-14 place-items-center rounded-2xl bg-subtle text-muted"><ShoppingCart size={26} strokeWidth={1.6} /></div>
            <p className="text-lg font-bold">{t("cart.empty")}</p>
            <p className="mt-1 text-sm text-muted">{t("cart.emptyHint")}</p>
          </div>
        </div>
      )}
    </div>
  );
}

export function Scanner({ children, onSearch }: { children: React.ReactNode; onSearch: () => void }) {
  return (
    <div className="grid gap-2.5 sm:grid-cols-[1fr_auto]">
      <div className="relative min-w-0">
        <ScanBarcode size={21} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted" />
        {children}
      </div>
      <Button onClick={onSearch}><Plus size={19} /> {t("cart.addItem")}</Button>
    </div>
  );
}

export function CartFooter({ currency, count, total, busy, onClear, onPay }: { currency: string; count: number; total: number; busy: boolean; onClear: () => void; onPay: () => void }) {
  return (
    <footer className="checkout-bar flex shrink-0 flex-wrap items-center justify-between gap-x-5 gap-y-3 border-t border-line bg-surface px-4 py-3.5 sm:px-6">
      <div className="flex items-center gap-3 sm:gap-5">
        <span className="text-sm text-muted">{t("common.items")} <strong className="ml-1 text-base text-fg tabular-nums">{count}</strong></span>
        <Button disabled={!count || busy} onClick={onClear}><Trash2 size={17} /> {t("common.clear")}</Button>
      </div>
      <div className="flex grow flex-wrap items-center justify-between gap-x-5 gap-y-2 sm:grow-0 sm:justify-end">
        <div className="text-right">
          <p className="text-sm font-medium text-muted">{t("cart.total")}</p>
          <p className="text-[clamp(1.8rem,4vw,3rem)] leading-none font-extrabold tracking-tight tabular-nums text-primary">{money(total)} <span className="text-sm font-bold text-muted">{currency}</span></p>
        </div>
        <Button primary className="min-h-14 text-lg shadow-raised sm:min-w-48" disabled={!count || busy} onClick={onPay}><CreditCard size={20} /> {t("common.payment")}</Button>
      </div>
    </footer>
  );
}
