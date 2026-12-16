"use client";

import { useEffect, useState, type FormEvent } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { historyMethodLabels, historyMethods, type HistoryDetail, type HistoryFilters, type HistoryPage } from "@/lib/pos/sales-history";
import { Dialog } from "../dialog";
import { historyAmount, historyDateTime, SaleHistoryDetail, SaleHistoryStatus } from "./sales-history-detail";
import { Button } from "./ui";
import { serverMessage, t } from "@/lib/i18n";
import { useLanguage } from "@/lib/i18n/react";

const initialFilters: HistoryFilters = { q: "", from: "", to: "", method: "", offset: 0 };
const loadError = "Историята на продажбите временно е недостъпна.";
const filterControl = "field h-12 min-w-0";

type Result<T> = { request: string; data: T; error?: never } | { request: string; error: string; data?: never };

function useHistory<T>(query: string, revision: number) {
  const request = query + "&revision=" + revision;
  const [result, setResult] = useState<Result<T> | null>(null);
  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/pos/history?" + query, {
          cache: "no-store", credentials: "same-origin", signal: controller.signal,
        });
        const body = await response.json();
        if (controller.signal.aborted) return;
        if (response.ok) setResult({ request, data: body });
        else setResult({ request, error: typeof body?.error === "string" ? body.error : loadError });
      } catch {
        if (!controller.signal.aborted)
          setResult({ request, error: loadError });
      }
    }
    void load();
    return () => controller.abort();
  }, [query, request]);
  return query && result?.request === request ? result : null;
}

export function SalesHistoryDialog({ close, onRegisterHistory }: { close: () => void; onRegisterHistory?: () => void }) {
  useLanguage();
  const [inputs, setInputs] = useState(initialFilters);
  const [filters, setFilters] = useState(initialFilters);
  const [offsets, setOffsets] = useState<number[]>([]);
  const [document, setDocument] = useState("");
  const [revision, setRevision] = useState(0);
  const query = new URLSearchParams({ ...filters, offset: String(filters.offset) }).toString();
  const page = useHistory<HistoryPage>(query, revision);
  const detail = useHistory<HistoryDetail>(document ? new URLSearchParams({ document }).toString() : "", revision);

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFilters({ ...inputs, offset: 0 });
    setOffsets([]);
    setRevision(value => value + 1);
  }

  function navigate(offset: number, previous: boolean) {
    setOffsets(current => previous ? current.slice(0, -1) : [...current, filters.offset]);
    setFilters(current => ({ ...current, offset }));
  }

  const result = document ? detail : page;
  return (
    <Dialog register label={t("nav.history")} close={close} busy={false}>
      <div className={`gap-4 [.pos-dialog:has(&)]:p-0! sm:[.pos-dialog:has(&)]:w-[min(calc(100%_-_2rem),56rem)]!
        ${document ? "grid" : "flex min-h-0 flex-col [.pos-dialog[open]:has(&)]:flex! [.pos-dialog[open]:has(&)]:flex-col [.pos-dialog:has(&)>div:first-child]:shrink-0 [.pos-dialog>div:has(>&)]:flex [.pos-dialog>div:has(>&)]:min-h-0 [.pos-dialog>div:has(>&)]:flex-col"}`}>
        {!document && onRegisterHistory && <div className="flex shrink-0 justify-end"><Button onClick={onRegisterHistory}>{t("salesHistory.registerHistory")}</Button></div>}
        {!document && (
          <form className="grid shrink-0 grid-cols-2 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_repeat(3,minmax(7.5rem,max-content))_auto]" onSubmit={search}>
            <label className="col-span-2 grid min-w-0 gap-1 text-sm font-semibold sm:col-span-1">
              {t("salesHistory.document")}
              <input data-focus className={filterControl} type="search" maxLength={140} value={inputs.q}
                onChange={e => setInputs({ ...inputs, q: e.target.value })} />
            </label>
            <label className="grid min-w-0 gap-1 text-sm font-semibold">
              {t("history.from")}
              <input className={filterControl} type="date" max={inputs.to || undefined} value={inputs.from}
                onChange={e => setInputs({ ...inputs, from: e.target.value })} />
            </label>
            <label className="grid min-w-0 gap-1 text-sm font-semibold">
              {t("history.to")}
              <input className={filterControl} type="date" min={inputs.from || undefined} value={inputs.to}
                onChange={e => setInputs({ ...inputs, to: e.target.value })} />
            </label>
            <label className="grid min-w-0 gap-1 text-sm font-semibold">
              {t("common.payment")}
              <span className="relative block min-w-0">
                <select className={`${filterControl} appearance-none !pr-9`} value={inputs.method}
                  onChange={e => setInputs({ ...inputs, method: e.target.value as HistoryFilters["method"] })}>
                  <option value="">{t("history.all")}</option>
                  {historyMethods.map(method => <option key={method} value={method}>{t(historyMethodLabels[method])}</option>)}
                </select>
                <ChevronDown aria-hidden="true" size={16} className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-muted" />
              </span>
            </label>
            <Button className="h-12 !py-0" primary type="submit">{t("history.search")}</Button>
          </form>
        )}

        {!result && <p className="text-muted" role="status">{t("common.loading")}</p>}
        {result?.error && (
          <div className="grid gap-3" role="alert">
            <p className="pos-alert alert-danger">{serverMessage(result.error)}</p>
            <div className="flex flex-wrap gap-2">
              {document && <Button onClick={() => setDocument("")}>{t("salesHistory.back")}</Button>}
              <Button onClick={() => setRevision(value => value + 1)}>{t("common.retry")}</Button>
            </div>
          </div>
        )}
        {document && detail?.data && <SaleHistoryDetail sale={detail.data} back={() => setDocument("")} />}
        {!document && page?.data && (
          <>
            {page.data.sales.length ? (
              <ul className="min-h-0 divide-y divide-line overflow-y-auto overscroll-contain rounded-xl border border-line">
                {page.data.sales.map(sale => (
                  <li key={sale.document}>
                    <button type="button"
                      className="grid min-h-12 w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 px-3 py-2 text-left hover:bg-subtle sm:grid-cols-[minmax(0,1fr)_max-content_7rem_8rem_auto]"
                      aria-label={t("salesHistory.preview", { document: sale.document })} onClick={() => setDocument(sale.document)}>
                      <span className="min-w-0 break-all font-semibold">{sale.document}</span>
                      <span className="col-span-2 row-start-2 text-sm whitespace-nowrap text-muted tabular-nums sm:col-span-1 sm:row-start-auto">{historyDateTime(sale.date, sale.time)}</span>
                      <span className="row-start-3 text-sm text-muted sm:row-start-auto">
                        {sale.method ? t(historyMethodLabels[sale.method]) : t("salesHistory.noMethod")}
                      </span>
                      <span className="col-start-2 row-start-1 grid justify-items-end gap-1 text-right sm:col-start-auto sm:row-start-auto">
                        <strong className="tabular-nums">{historyAmount(sale.totalCents, sale.currency)}</strong>
                        <SaleHistoryStatus status={sale.status} />
                      </span>
                      <ChevronRight aria-hidden="true" size={16} className="col-start-3 row-start-1 row-span-3 text-muted sm:col-start-auto sm:row-start-auto sm:row-span-1" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="text-muted" role="status">{t("salesHistory.none")}</p>}
            {(offsets.length > 0 || page.data.nextOffset !== null) && (
              <div className="flex shrink-0 flex-wrap justify-end gap-2">
                <Button disabled={!offsets.length} onClick={() => navigate(offsets.at(-1) ?? 0, true)}>{t("common.previous")}</Button>
                <Button disabled={page.data.nextOffset === null} onClick={() => {
                  if (page.data.nextOffset !== null) navigate(page.data.nextOffset, false);
                }}>{t("common.next")}</Button>
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
