"use client";

import { historyMethodLabels, historyStatusLabels, type HistoryDetail, type HistorySale } from "@/lib/pos/sales-history";
import { money, unitLabel } from "@/lib/pos/model";
import { Button } from "./ui";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/i18n/react";

export const historyAmount = (cents: number, currency: string) => `${money(cents)} ${currency}`;
export const historyDateTime = (date: string, time: string) => [date.split("-").reverse().join("."), time.slice(0, 5)].filter(Boolean).join(" ");

export function SaleHistoryStatus({ status }: { status: HistorySale["status"] }) {
  useLanguage();
  const style = status === "paid" ? "bg-success-soft text-success"
    : status === "cancelled" ? "bg-danger-soft text-danger"
      : status === "draft" ? "bg-subtle text-muted" : "bg-warning-soft text-warning";
  return <span className={`w-fit rounded-full px-2 py-1 text-xs font-semibold ${style}`}>{t(historyStatusLabels[status])}</span>;
}

export function SaleHistoryDetail({ sale, back }: { sale: HistoryDetail; back: () => void }) {
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="min-w-0 break-all text-lg font-bold">{sale.document}</h3>
        <Button onClick={back}>{t("salesHistory.back")}</Button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-subtle p-3">
        <div className="grid gap-1">
          <SaleHistoryStatus status={sale.status} />
          <span className="text-sm text-muted"><span className="whitespace-nowrap tabular-nums">{historyDateTime(sale.date, sale.time)}</span> · {sale.method ? t(historyMethodLabels[sale.method]) : t("salesHistory.noMethod")}</span>
        </div>
        <div className="grid gap-1 text-right">
          <strong className="tabular-nums">{historyAmount(sale.totalCents, sale.currency)}</strong>
          <span className="text-sm text-muted">{t("salesHistory.outstanding")} {historyAmount(sale.outstandingCents, sale.currency)}</span>
        </div>
      </div>
      <section className="grid gap-2">
        <h4 className="m-0 font-semibold">{t("common.items")}</h4>
        <ul className="divide-y divide-line rounded-xl border border-line">
          {sale.items.map((item, index) => (
            <li key={index} className="grid gap-1 p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
              <div className="min-w-0 break-words">
                <strong>{item.name}</strong>
                {item.name !== item.code && <span className="block text-sm text-muted">{item.code}</span>}
              </div>
              <div className="text-sm tabular-nums sm:text-right">
                <span className="text-muted">{item.quantity} {unitLabel(item.unit)} × {historyAmount(item.rateCents, sale.currency)}</span>
                <strong className="ml-2">{historyAmount(item.amountCents, sale.currency)}</strong>
              </div>
            </li>
          ))}
        </ul>
      </section>
      <section className="grid gap-2">
        <h4 className="m-0 font-semibold">{t("salesHistory.payments")}</h4>
        {sale.payments.length ? (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {sale.payments.map(payment => (
              <li key={payment.document} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <div className="min-w-0 break-words">
                  <strong>{payment.method ? t(historyMethodLabels[payment.method]) : payment.label || t("salesHistory.noPaymentMethod")}</strong>
                  <span className="block text-sm text-muted">{payment.document} · {payment.status === "submitted" ? t("status.submitted") : payment.status === "cancelled" ? t("status.cancelled") : t("status.draft")}</span>
                </div>
                <strong className="tabular-nums">{historyAmount(payment.amountCents, payment.currency)}</strong>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">{t("salesHistory.noPayments")}</p>}
      </section>
    </div>
  );
}
