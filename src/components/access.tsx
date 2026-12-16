"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowLeftRight,
  ChevronRight,
  Eye,
  EyeOff,
  Store,
  UserRound,
} from "lucide-react";
import { money, type Flow, type Operator } from "@/lib/terminal";
import { api, ClientError, feedback } from "./client";
import { Avatar, RegisterIcon } from "./brand";
import { Dialog } from "./dialog";
import { defaultLanguage, setLanguage, t } from "@/lib/i18n";
import { useLanguage } from "@/lib/i18n/react";
import { normalize } from "./pos/preferences";
import "./opening-dialog.css";

// The operator's own saved register theme.
function savedLanguage(user: string) {
  try { return normalize(JSON.parse(localStorage.getItem("nota:ui:" + user) || "{}")).language; }
  catch { return defaultLanguage; }
}
function savedTheme(user: string) {
  try { return normalize(JSON.parse(localStorage.getItem("nota:ui:" + user) || "{}")).theme; }
  catch { return "light" as const; }
}

export function Access() {
  useLanguage();
  const [operators, setOperators] = useState<Operator[]>([]);
  const [choice, setChoice] = useState<Operator | "other" | null>(null);
  const [flow, setFlow] = useState<Flow | null>(null);
  const [recovery, setRecovery] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [shown, setShown] = useState(false);
  const [amount, updateAmount] = useState("");
  const [openingConfirmed, setOpeningConfirmed] = useState(false);
  const setAmount = useCallback((value:string) => { updateAmount(value); setOpeningConfirmed(false); }, []);
  const till = flow?.till;

  const accept = useCallback((next: Flow) => {
    // The signed-in operator's own language.
    setLanguage(savedLanguage(next.user));
    if (next.till?.shift && !next.till.blocked) {
      window.location.replace("/pos");
      return;
    }
    setChoice(null);
    setFlow(next);
    if (next.till) setAmount(money("0", next.till.precision) ?? "0");
  }, [setAmount]);
  useEffect(() => {
    try { const closed = Number(sessionStorage.getItem('nota:shift-closed')); sessionStorage.removeItem('nota:shift-closed'); if(closed && Date.now()-closed<60000)queueMicrotask(()=>setSuccess(t("access.shiftClosed"))); } catch { /* Browser storage is optional. */ }
    let alive = true;
    queueMicrotask(() => {
      try {
        const rows: unknown = JSON.parse(localStorage.getItem("nota-pos-operators") ?? "[]");
        if (alive && Array.isArray(rows))
          setOperators(rows.filter((row): row is Operator => row && typeof row.id === "string" && typeof row.name === "string").slice(0, 5));
      } catch { /* No remembered operators on this terminal. */ }
    });
    async function load() {
      try {
        const next = await api();
        if (alive) accept(next);
      } catch (e) {
        if (alive && !(e instanceof ClientError && e.status === 401)) {
          setRecovery(true);
          setError(feedback(e));
        }
      }
    }
    void load();
    return () => {
      alive = false;
    };
  }, [accept]);
  function remember(user: string, name: string) {
    const next = [{ id: user, name }, ...operators.filter((row) => row.id !== user)].slice(0, 5);
    setOperators(next);
    try { localStorage.setItem("nota-pos-operators", JSON.stringify(next)); } catch { /* Login remains available. */ }
  }
  function forget(user: string) {
    const next = operators.filter((row) => row.id !== user);
    setOperators(next);
    try { localStorage.setItem("nota-pos-operators", JSON.stringify(next)); } catch { /* no-op */ }
  }
  function select(operator: Operator | "other") {
    setShown(false);
    setError("");
    setChoice(operator);
  }
  async function act(task: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      setError(feedback(e));
      if (e instanceof ClientError && e.status === 401 && !choice)
        setRecovery(true);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  function close() {
    if (flow || recovery) {
      void act(async () => {
        await api({ action: "logout" });
        window.location.replace("/");
      });
    } else {
      setChoice(null);
      setShown(false);
      setError("");
    }
  }
  function authenticate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    if (
      (choice === "other" && !String(form.get("user") ?? "").trim()) ||
      !form.get("password")
    ) {
      setError(
        choice === "other"
          ? t("access.enterUserPassword")
          : t("access.enterPassword"),
      );
      return;
    }
    void act(async () =>
      (async () => {
        const user = choice === "other" ? String(form.get("user") ?? "").trim() : choice?.id ?? "";
        const next = await api({
          action: "login",
          user,
          id: choice === "other" ? "" : user,
          password: String(form.get("password") ?? ""),
        });
        remember(next.user, next.name);
        accept(next);
      })(),
    );
  }
  function openShift(e: FormEvent) {
    e.preventDefault();
    if (!till || !openingConfirmed) return;
    const value = money(amount, till.precision);
    if (value === null) {
      setError(t("opening.invalidAmount", { precision: till.precision }));
      return;
    }
    void act(async () =>
      accept(await api({ action: "open", register: till.name, amount: value, confirm: "yes" })),
    );
  }
  const alert = error && (
    <p className="alert" role="alert">
      {error}
    </p>
  );
  // Returns to the existing register selection; choosing one is confirmed by the server.
  const changeRegister = flow && flow.registers.length > 1 && (
    <button type="button" className="opening-switch" disabled={busy} onClick={() => { setError(""); setFlow({ ...flow, till: null }); }}>
      <ArrowLeftRight aria-hidden="true" />
      {t("opening.changeRegister")}
    </button>
  );
  const cancel = (
    <button type="button" className="secondary" disabled={busy} onClick={close}>
      {t("common.cancel")}
    </button>
  );
  return (
    <main className="screen">
      {success && <p className="opening-success" role="status">{success}</p>}
      <section className="selection" aria-label={t("access.operatorSelection")}>
        <div className="selection-icon"><UserRound /></div>
        <h1 className="selection-title">{t("access.signIn")}</h1>
        <p className="selection-subtitle">{t("access.chooseOperator")}</p>
        {process.env.NEXT_PUBLIC_DEMO === "true" && <p className="selection-subtitle">Demo · <strong>demo@example.com</strong> / <strong>demo</strong></p>}
        {operators.length > 0 && (
          <div className="operators" style={{ "--operator-columns": Math.min(5, operators.length) } as React.CSSProperties}>
            {operators.map((o) => (
              <button
                key={o.id}
                className="operator"
                aria-pressed={choice !== "other" && choice?.id === o.id}
                onClick={() => select(o)}
              >
                <Avatar name={o.name} />
                <strong>{o.name}</strong>
                <span className="remove-operator" role="button" tabIndex={0} aria-label={t("common.removeName", { name: o.name })} onClick={(event) => { event.stopPropagation(); forget(o.id); }} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.stopPropagation(); forget(o.id); } }}>×</span>
              </button>
            ))}
          </div>
        )}
        <div className="selection-divider"><span>{t("access.or")}</span></div>
        <button
          className="other"
          onClick={() => select("other")}
        >
          <UserRound />
          {t("access.otherUser")}
        </button>
      </section>
      {recovery ? (
        <Dialog label={t("access.registerAccess")} close={close} busy={busy}>
          <h1>{t("access.registerAccess")}</h1>
          {alert}
          <button className="primary wide" onClick={close} disabled={busy}>
            {t("access.toOperators")}
          </button>
        </Dialog>
      ) : choice ? (
        <Dialog
          key={choice === "other" ? choice : choice.id}
          label={t("access.signIn")}
          close={close}
          busy={busy}
        >
          <form noValidate onSubmit={authenticate}>
            <div className="identity">
              {choice === "other" ? (
                <span className="avatar">
                  <UserRound />
                </span>
              ) : (
                <Avatar name={choice.name} />
              )}
              <h1>{choice === "other" ? t("access.otherUser") : choice.name}</h1>
            </div>
            {choice === "other" && (
              <label>
                {t("access.username")}
                <input
                  data-focus
                  name="user"
                  required
                  maxLength={254}
                  autoComplete="username"
                />
              </label>
            )}
            <label htmlFor="password">{t("access.password")}</label>
            <div className="password">
              <input
                data-focus={choice !== "other" || undefined}
                id="password"
                type={shown ? "text" : "password"}
                name="password"
                required
                maxLength={1024}
                autoComplete="current-password"
              />
              <button
                className="icon"
                type="button"
                aria-label={shown ? t("access.hidePassword") : t("access.showPassword")}
                aria-pressed={shown}
                onClick={() => setShown(!shown)}
              >
                {shown ? <EyeOff /> : <Eye />}
              </button>
            </div>
            {alert}
            <div className="actions">
              {cancel}
              <button className="primary" disabled={busy}>
                {busy ? t("common.waiting") : t("access.signIn")}
              </button>
            </div>
          </form>
        </Dialog>
      ) : flow && !till ? (
        <Dialog label={t("access.chooseRegister")} close={close} busy={busy}>
          <h1>
            <Store />
            {t("access.chooseRegister")}
          </h1>
          <div className="registers">
            {flow.registers.map((r) => (
              <button
                key={r.name}
                disabled={busy}
                onClick={() =>
                  void act(async () =>
                    accept(await api({ action: "select", register: r.name })),
                  )
                }
              >
                <span>
                  <strong>{r.name}</strong>
                  <small>{r.company}</small>
                </span>
                <ChevronRight />
              </button>
            ))}
          </div>
          {alert}
          {cancel}
        </Dialog>
      ) : flow && till ? (
        <Dialog
          key={till.name}
          label={t("opening.title")}
          close={close}
          busy={busy}
          className="opening-dialog"
          theme={savedTheme(flow.user)}
        >
          <header className="opening-head">
            <span><RegisterIcon /></span>
            <h1>{t("opening.title")}</h1>
          </header>
          <div className="opening-body">
            <section className="opening-context" aria-label={t("opening.context")}>
              <div className="opening-operator">
                <Avatar name={flow.name} />
                <div>
                  <small>{t("common.operator")}</small>
                  <strong>{flow.name}</strong>
                </div>
              </div>
              <dl>
                <div><dt>{t("common.register")}</dt><dd>{till.name}</dd></div>
                <div><dt>{t("opening.company")}</dt><dd>{flow.registers.find((r) => r.name === till.name)?.company ?? "—"}</dd></div>
              </dl>
              {changeRegister}
            </section>
            {till.blocked ? (
              <div className="opening-blocked">
                <p className="alert" role="alert">{t("opening.otherActive")}</p>
                {alert}
                {cancel}
              </div>
            ) : (
              <form onSubmit={openShift} noValidate>
                <label htmlFor="amount">{t("opening.amount")}</label>
                <div className="opening-amount">
                  <input
                    id="amount"
                    data-focus
                    type="text"
                    inputMode="decimal"
                    enterKeyHint="done"
                    autoComplete="off"
                    value={amount}
                    maxLength={22}
                    onFocus={(e) => e.target.select()}
                    onChange={(e) => setAmount(e.target.value)}
                  />
                  <b>{till.symbol}</b>
                </div>
                {flow.presets.length > 0 && (
                  <div className="opening-presets" role="group" aria-label={t("opening.presets")}>
                    {flow.presets.map((preset, i) => (
                      <button
                        type="button"
                        key={i}
                        disabled={busy}
                        aria-pressed={money(amount, till.precision) === preset}
                        onClick={() => setAmount(preset)}
                      >
                        {preset.replace(/\.0+$/, "")} {till.symbol}
                      </button>
                    ))}
                  </div>
                )}
                <label className="opening-confirmation"><input type="checkbox" checked={openingConfirmed} disabled={busy} onChange={e=>setOpeningConfirmed(e.target.checked)}/> {t("opening.confirm")}</label>
                {alert}
                <div className="actions">
                  {cancel}
                  <button className="primary" disabled={busy || !openingConfirmed || money(amount,till.precision)===null}>
                    {busy ? t("common.waiting") : t("opening.submit")}
                  </button>
                </div>
              </form>
            )}
          </div>
        </Dialog>
      ) : null}
    </main>
  );
}
