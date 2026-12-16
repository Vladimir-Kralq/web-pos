"use client";
import { useCallback, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Columns2, Eye, EyeOff, Grid2x2, Grid3x3, Languages, LayoutGrid, List, Moon, Receipt, Scaling, ScrollText, Search, Server, Settings, ShieldCheck, SlidersHorizontal, Sun } from "lucide-react";
import type { Preferences } from "./preferences";
import { terminalUrl, useTerminal } from "./management-data";
import "./settings.css";
import { t } from "@/lib/i18n";

const scales = [90, 100, 110, 125, 150];
function subscribeSize(listener: () => void) {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
}
// The largest scale that still leaves a usable landscape or portrait layout.
function largestScale() {
  const fits = scales.filter(n => n <= 100 || (window.innerWidth >= 6.4 * n && window.innerHeight >= 4.8 * n));
  return Math.max(...fits);
}
function Flag({ code }: { code: "bg" | "en" }) {
  return code === "bg"
    ? <svg className="st-flag" viewBox="0 0 30 20" aria-hidden="true"><path fill="#fff" d="M0 0h30v20H0z"/><path fill="#00966e" d="M0 6.67h30v6.66H0z"/><path fill="#d62612" d="M0 13.33h30V20H0z"/></svg>
    : <svg className="st-flag" viewBox="0 0 30 20" aria-hidden="true"><path fill="#012169" d="M0 0h30v20H0z"/><path stroke="#fff" strokeWidth="4" d="m0 0 30 20M30 0 0 20"/><path stroke="#c8102e" strokeWidth="1.6" d="m0 0 30 20M30 0 0 20"/><path stroke="#fff" strokeWidth="6.6" d="M15 0v20M0 10h30"/><path stroke="#c8102e" strokeWidth="4" d="M15 0v20M0 10h30"/></svg>;
}
function Section({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return <section className="st-section"><h3><span aria-hidden="true">{icon}</span>{title}</h3>{children}</section>;
}

export function SettingsPanel({ value, change, onFiscal, storageWarning = "" }: {
  value: Preferences;
  change: (value: Preferences) => void;
  onFiscal: () => void;
  storageWarning?: string;
}) {
  const largest = useSyncExternalStore(subscribeSize, largestScale, () => 150);
  const device = useTerminal<{ configured: boolean; connected: boolean }>(terminalUrl({ view: "device" }));
  const health = useTerminal<{ connected: boolean }>(terminalUrl({ view: "health" }));
  const [serverOpen, setServerOpen] = useState(false);
  const [header, setHeader] = useState<Element | null>(null);
  const locate = useCallback((node: HTMLDivElement | null) => setHeader(node?.closest("dialog")?.querySelector("[data-dialog-meta]") ?? null), []);

  function options<K extends keyof Preferences>(key: K, label: string, items: [Preferences[K], string, ReactNode?][], disabled?: (option: Preferences[K]) => boolean) {
    return <div className="st-segments" role="group" aria-label={label}>{items.map(([option, text, icon]) =>
      <button type="button" key={String(option)} aria-pressed={value[key] === option} disabled={disabled?.(option)} onClick={() => change({ ...value, [key]: option })}>{icon}<span>{text}</span></button>)}</div>;
  }
  // Status reflects only what the server has actually reported.
  const deviceStatus = device.busy ? { tone: "idle", text: t("settings.checking") }
    : device.data?.connected === true ? { tone: "ok", text: t("settings.verified") }
      : { tone: "idle", text: device.error ? t("settings.notChecked") : t("settings.notConnected") };
  const serverStatus = health.busy ? { tone: "idle", text: t("settings.checking") }
    : health.data?.connected === true ? { tone: "ok", text: t("header.connected") }
      : { tone: "off", text: t("header.disconnected") };

  return <div className="st" ref={locate}>
    {header && createPortal(<><span className="st-badge" aria-hidden="true"><Settings size={20}/></span><p className="st-subtitle">{t("settings.subtitle")}</p></>, header)}
    {storageWarning && <p role="alert" className="st-warning">{storageWarning}</p>}
    <div className="st-columns">
      <div>
        <Section icon={<Languages size={16}/>} title={t("settings.languageTheme")}>
          <div className="st-pair">
            <div className="st-segments" role="group" aria-label={t("settings.language")}>
              <button type="button" lang="bg" aria-pressed={value.language === "bg"} aria-label={t("settings.bulgarian")} title={t("settings.bulgarian")} onClick={() => change({ ...value, language: "bg" })}><Flag code="bg"/><span>BG</span></button>
              <button type="button" lang="en" aria-pressed={value.language === "en"} aria-label={t("settings.english")} title={t("settings.english")} onClick={() => change({ ...value, language: "en" })}><Flag code="en"/><span>EN</span></button>
            </div>
            <div className="st-segments" role="group" aria-label={t("settings.theme")}>
              <button type="button" aria-pressed={value.theme === "light"} onClick={() => change({ ...value, theme: "light" })}><Sun size={18} aria-hidden="true"/><span>{t("settings.light")}</span></button>
              <button type="button" aria-pressed={value.theme === "dark"} onClick={() => change({ ...value, theme: "dark" })}><Moon size={18} aria-hidden="true"/><span>{t("settings.dark")}</span></button>
            </div>
          </div>
        </Section>
        <Section icon={<Scaling size={16}/>} title={t("settings.scale")}>
          {options("scale", t("settings.scale"), scales.map(n => [n, n + "%"]), option => Number(option) > largest && option !== value.scale)}
          <p className="st-hint">{largest < 150 ? t("settings.scaleLimited") : t("settings.scaleHint")}</p>
        </Section>
        <Section icon={<LayoutGrid size={16}/>} title={t("settings.view")}>
          {options("view", t("settings.view"), [["tiles", t("settings.tiles"), <Grid2x2 key="i" size={18} aria-hidden="true"/>], ["small", t("settings.smallTiles"), <Grid3x3 key="i" size={18} aria-hidden="true"/>], ["list", t("settings.list"), <List key="i" size={18} aria-hidden="true"/>]])}
        </Section>
        <Section icon={<Search size={16}/>} title={t("settings.search")}>
          {options("search", t("settings.search"), [[true, t("settings.shown"), <Eye key="i" size={18} aria-hidden="true"/>], [false, t("settings.hidden"), <EyeOff key="i" size={18} aria-hidden="true"/>]])}
        </Section>
      </div>
      <div>
        <Section icon={<Columns2 size={16}/>} title={t("settings.layout")}>
          <div className="st-row"><p><strong>{t("settings.cartSide")}</strong><small>{t("settings.cartSideHint")}</small></p>{options("cart", t("settings.cartSide"), [["left", t("settings.left")], ["right", t("settings.right")]])}</div>
          <div className="st-row"><p><strong>{t("settings.keyboardSide")}</strong><small>{t("settings.keyboardSideHint")}</small></p>{options("keyboard", t("settings.keyboardSide"), [["left", t("settings.left")], ["right", t("settings.right")]])}</div>
        </Section>
        <Section icon={<SlidersHorizontal size={16}/>} title={t("settings.configuration")}>
          <div className="st-field">
            <p className="st-label">{t("settings.idle")}</p>
            {options("idle", t("settings.idle"), [[0, t("settings.off")], [5, t("settings.min5")], [10, t("settings.min10")], [15, t("settings.min15")], [30, t("settings.min30")]])}
          </div>
          <div className="st-field">
            <p className="st-label">{t("settings.invoice")}<small>{t("settings.invoiceUnavailable")}</small></p>
            <div className="st-segments st-invoice" role="group" aria-label={t("settings.invoiceGroup")}><button type="button" disabled><span>{t("settings.a4")}</span></button><button type="button" disabled><span>{t("settings.fiscalPrint")}</span></button></div>
          </div>
        </Section>
        <Section icon={<ShieldCheck size={16}/>} title={t("settings.admin")}>
          <div className="st-links">
            <button type="button" onClick={onFiscal}><Receipt size={18} aria-hidden="true"/><span>{t("nav.fiscal")}</span><em data-tone={deviceStatus.tone}>{deviceStatus.text}</em><ChevronRight size={18} aria-hidden="true"/></button>
            <button type="button" aria-expanded={serverOpen} onClick={() => { if (!serverOpen) health.retry(); setServerOpen(!serverOpen); }}><Server size={18} aria-hidden="true"/><span>{t("settings.server")}</span><em data-tone={serverStatus.tone}>{serverStatus.text}</em><ChevronRight size={18} aria-hidden="true"/></button>
            {serverOpen && <div className="st-detail" role="status"><span>{serverStatus.tone === "ok" ? t("settings.serverOk") : health.busy ? t("header.checking") : t("settings.serverDown")}</span><button type="button" disabled={health.busy} onClick={health.retry}>{t("settings.checkAgain")}</button></div>}
            <button type="button" disabled><ScrollText size={18} aria-hidden="true"/><span>{t("settings.log")}</span><em data-tone="idle">{t("settings.logUnavailable")}</em><ChevronRight size={18} aria-hidden="true"/></button>
          </div>
        </Section>
      </div>
    </div>
  </div>;
}
