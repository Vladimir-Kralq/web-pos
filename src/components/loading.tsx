"use client";
import { useT } from "@/lib/i18n/react";

export function Loading() {
  const t = useT();
  return <main className="screen">{t("common.loading")}</main>;
}
