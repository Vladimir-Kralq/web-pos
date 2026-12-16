"use client";
import { useEffect, useSyncExternalStore } from "react";
import { defaultLanguage, getLanguage, restoreLanguage, subscribeLanguage, t, type Language } from "./index";

// Re-renders the component when the interface language changes.
export function useLanguage(): Language {
  const language = useSyncExternalStore(subscribeLanguage, getLanguage, () => defaultLanguage);
  useEffect(restoreLanguage, []);
  return language;
}
export function useT() {
  useLanguage();
  return t;
}
