"use client";
import { Clock3 } from "lucide-react";
import { useSyncExternalStore } from "react";
import { t } from "@/lib/i18n";

// One shared ticker for every timer on the page.
const listeners = new Set<() => void>();
let ticker: number | undefined;
function subscribe(listener: () => void) {
  listeners.add(listener);
  ticker ??= window.setInterval(() => listeners.forEach((notify) => notify()), 1000);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) { window.clearInterval(ticker); ticker = undefined; }
  };
}
const second = () => Math.floor(Date.now() / 1000);

// Elapsed time since the shift opening recorded on the server, so it survives a refresh.
// The opening time is read like every other shift time in the application.
export function elapsed(started: string, now: number) {
  const start = Date.parse(started.replace(" ", "T"));
  if (!Number.isFinite(start)) return null;
  const total = Math.max(0, now - Math.floor(start / 1000));
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`;
}

export function ShiftTimer({ started }: { started: string }) {
  // Nothing time-dependent is rendered on the server, which avoids a hydration mismatch.
  const now = useSyncExternalStore(subscribe, second, () => null);
  const value = now === null ? null : elapsed(started, now);
  return (
    <span className="ph-timer" title={t("header.shiftDuration")}>
      <Clock3 size={13} aria-hidden="true" />
      <span className="sr-only">{t("header.shiftDuration")}: </span>
      <time>{value ?? "--:--:--"}</time>
    </span>
  );
}
