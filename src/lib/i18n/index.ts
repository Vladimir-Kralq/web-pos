// Interface language. Shared by client and server code, so it has no React dependency.
// Business data from ERPNext (product names, registers, payment methods) is never translated.
import { bg, serverMessages } from "./bg";
import { en } from "./en";

export type Language = "bg" | "en";
export type MessageKey = keyof typeof bg;
export const defaultLanguage: Language = "bg";
const dictionaries: Record<Language, Record<MessageKey, string>> = { bg, en };
const locales: Record<Language, string> = { bg: "bg-BG", en: "en-GB" };
const storageKey = "nota:language";

// Starts as the default everywhere, so server and first client render agree.
let current: Language = defaultLanguage;
let settled = false;
const listeners = new Set<() => void>();

export const isLanguage = (value: unknown): value is Language => value === "bg" || value === "en";
export const getLanguage = () => current;
export const locale = () => locales[current];

export function setLanguage(next: Language) {
  settled = true;
  try { localStorage.setItem(storageKey, next); } catch { /* The choice still applies to this page. */ }
  if (typeof document !== "undefined") document.documentElement.lang = next;
  if (next === current) return;
  current = next;
  listeners.forEach((listener) => listener());
}
// Before an operator is known, the terminal shows the language used last.
export function restoreLanguage() {
  if (settled) return;
  settled = true;
  try {
    const saved = localStorage.getItem(storageKey);
    if (isLanguage(saved)) setLanguage(saved);
  } catch { /* Keep the default language. */ }
}
export function subscribeLanguage(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function t(key: MessageKey, vars?: Record<string, string | number>) {
  const text = dictionaries[current][key] ?? bg[key];
  return vars ? text.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match)) : text;
}
// The server answers in Bulgarian. Known messages are shown in the active language.
export function serverMessage(text: string) {
  const key = serverMessages[text];
  if (key) return t(key);
  const length = /^Въведете от 1 до (\d+) знака\.$/.exec(text);
  return length ? t("server.queryLength", { limit: length[1] }) : text;
}
export function separators() {
  return current === "en" ? { decimal: ".", group: "," } : { decimal: ",", group: " " };
}
