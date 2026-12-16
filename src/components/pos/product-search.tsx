"use client";

import { Plus, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { MAX_BARCODE_LENGTH, money, unitLabel, type CatalogProduct, type PosGateway, type Product } from "@/lib/pos/model";
import { Button } from "./ui";
import { serverMessage, t } from "@/lib/i18n";

export function ProductSearch({ search, symbol, onAdd, view = "list", showSearch = true }: { symbol: string; search: PosGateway["searchProducts"]; onAdd: (product: Product) => void; view?: "tiles" | "small" | "list"; showSearch?: boolean }) {
  const [query, setQuery] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [result, setResult] = useState<{ query: string; products: readonly CatalogProduct[]; error?: string }>();

  useEffect(() => {
    if (!query) return;
    const request = new AbortController();
    const timer = window.setTimeout(() => {
      search(query, request.signal).then(
        (products) => {
          if (!request.signal.aborted) setResult({ query, products });
        },
        (error: unknown) => {
          if (!request.signal.aborted) setResult({
            query,
            products: [],
            error: error instanceof Error ? serverMessage(error.message) : t("search.unavailable"),
          });
        },
      );
    }, 180);
    return () => {
      window.clearTimeout(timer);
      request.abort();
    };
  }, [query, search]);

  const current = result?.query === query ? result : null;

  return (
    <div data-product-view={view}>
      {!showSearch && <Button className="mb-3" aria-expanded={revealed} onClick={() => setRevealed((value) => !value)}><Search size={19} />{revealed ? t("search.hide") : t("search.show")}</Button>}
      {(showSearch || revealed) && <div className="relative mb-3">
        <Search size={19} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted" />
        <input autoFocus type="search" className="field min-h-12 !pl-11" placeholder={t("search.placeholder")} aria-label={t("search.placeholder")} maxLength={MAX_BARCODE_LENGTH} value={query} onChange={(event) => setQuery(event.target.value)} />
      </div>}
      {!query.trim() && <p className="text-sm text-muted">{t("search.hint")}</p>}
      {query.trim() && !current && <p role="status" className="text-sm text-muted">{t("search.searching")}</p>}
      {current?.error && <p role="alert" className="pos-alert alert-danger">{current.error}</p>}
      {current && !current.error && !current.products.length && <p role="status" className="text-sm text-muted">{t("search.none")}</p>}
      <ul className="pos-product-results">
        {current?.products.map(({ priceCents, ...product }) => (
          <li key={product.code}>
            <Button className="w-full !justify-between !px-3 text-left" disabled={priceCents === null} onClick={() => {
              if (priceCents !== null) onAdd({ ...product, priceCents });
            }}>
              <span className="grid min-w-0 gap-0.5 break-words">
                <span>{product.name}</span>
                <span className="break-all text-sm font-normal text-muted">{product.code} · {product.barcode || t("common.noBarcode")}</span>
              </span>
              <span className="flex shrink-0 items-center gap-2 text-sm tabular-nums">
                {priceCents === null ? t("search.noPrice", { unit: unitLabel(product.unit) }) : `${money(priceCents)} ${symbol} / ${unitLabel(product.unit)}`}
                {priceCents !== null && <Plus size={17} className="text-primary" />}
              </span>
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
