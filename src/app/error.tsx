"use client";

import { Brand } from "@/components/brand";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/i18n/react";
export default function ErrorPage({ reset }: { reset: () => void }) {
  useLanguage();
  return (
    <main className="screen">
      <section className="shell">
        <Brand />
        <h1>{t("page.unavailable")}</h1>
        <button className="primary" onClick={reset}>
          {t("common.retryPage")}
        </button>
      </section>
    </main>
  );
}
