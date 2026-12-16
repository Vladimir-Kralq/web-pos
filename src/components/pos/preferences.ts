"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { defaultLanguage, setLanguage, t, type Language, type MessageKey } from "@/lib/i18n";
export type Preferences = {
    theme: "light" | "dark";
    scale: number;
    idle: number;
    cart: "left" | "right";
    keyboard: "left" | "right";
    view: "tiles" | "small" | "list";
    search: boolean;
    language: Language;
};
export const defaults: Preferences = { theme: "light", scale: 100, idle: 0, cart: "left", keyboard: "left", view: "list", search: true, language: defaultLanguage };
export function normalize(input: unknown): Preferences {
    const raw = input && typeof input === "object" && !Array.isArray(input) ? input as Partial<Preferences> : {};
    return { theme: raw.theme === "dark" ? "dark" : "light", scale: [90, 100, 110, 125, 150].includes(raw.scale!) ? raw.scale! : 100, idle: [0, 5, 10, 15, 30].includes(raw.idle!) ? raw.idle! : 0, cart: raw.cart === "right" ? "right" : "left", keyboard: raw.keyboard === "right" ? "right" : "left", view: ["tiles", "small", "list"].includes(raw.view!) ? raw.view! : "list", search: raw.search !== false, language: raw.language === "en" ? "en" : "bg" };
}
export function usePreferences(user: string, logout: () => Promise<void>) {
    const [state, setState] = useState<{
        user: string;
        value: Preferences;
    }>({ user: "", value: defaults });
    const [warning, setWarning] = useState(false);
    const [storageWarning, setStorageWarning] = useState<MessageKey | "">("");
    const callback = useRef(logout);
    useEffect(() => { callback.current = logout; }, [logout]);
    const value = state.user === user ? state.value : defaults;
    useEffect(() => {
        let next = defaults;
        try {
            next = normalize(JSON.parse(localStorage.getItem("nota:ui:" + user) || "{}"));
        }
        catch { /* Storage may be blocked. */ }
        // Each operator works in their own saved language.
        setLanguage(next.language);
        queueMicrotask(() => setState({ user, value: next }));
    }, [user]);
    const setValue = useCallback((next: Preferences) => {
        const normalized = normalize(next);
        setLanguage(normalized.language);
        setState({ user, value: normalized });
        try {
            localStorage.setItem("nota:ui:" + user, JSON.stringify(normalized));
            setStorageWarning("");
        }
        catch {
            setStorageWarning("prefs.storageWarning");
        }
    }, [user]);
    useEffect(() => {
        if (!value.idle)
            return;
        let last = Date.now(), running = false;
        const active = () => { last = Date.now(); setWarning(false); };
        const events = ["pointerdown", "keydown", "touchstart", "wheel"];
        events.forEach((event) => window.addEventListener(event, active, { passive: true }));
        const timer = window.setInterval(() => {
            const remaining = value.idle * 60000 - (Date.now() - last);
            setWarning(remaining <= 60000);
            if (remaining <= 0 && !running) {
                running = true;
                void callback.current().catch(() => { }).finally(() => { running = false; last = Date.now() - value.idle * 60000 + 10000; });
            }
        }, 1000);
        return () => { clearInterval(timer); events.forEach((event) => window.removeEventListener(event, active)); };
    }, [user, value.idle]);
    return { value, setValue, warning: value.idle > 0 && warning, storageWarning: storageWarning ? t(storageWarning) : "" };
}
