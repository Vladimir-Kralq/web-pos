"use client";

import Link from "next/link";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/i18n/react";
import { Brand } from "@/components/brand";

export default function NotFound() {
  useLanguage();
  return (
    <main className="screen">
      <section className="shell">
        <Brand />
        <h1>{t("page.notFound")}</h1>
        <Link href="/">{t("access.toOperators")}</Link>
      </section>
    </main>
  );
}
