// Offline component wiring regressions. No browser or ERPNext requests.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);
const root = path.resolve("src");
globalThis.fetch = async () => { throw Error("Live HTTP forbidden in UI tests"); };
globalThis.requestAnimationFrame = () => 0;
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { setItem() {} } });

function loader(stubs = {}) {
  const cache = new Map();
  return function load(file) {
    file = path.resolve(file);
    if (cache.has(file)) return cache.get(file).exports;
    const record = { exports: {} };
    cache.set(file, record);
    const code = ts.transpileModule(fs.readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    new Function("require", "module", "exports", code)(id => {
      if (id in stubs) return stubs[id];
      if (id.endsWith(".css")) return {};
      if (!id.startsWith(".") && !id.startsWith("@/")) return require(id);
      const base = id.startsWith("@/") ? path.join(root, id.slice(2)) : path.resolve(path.dirname(file), id);
      const resolved = [base, base + ".ts", base + ".tsx", path.join(base, "index.ts")].find(p => fs.existsSync(p) && fs.statSync(p).isFile());
      assert.ok(resolved, "resolve " + id);
      return load(resolved);
    }, record, record.exports);
    return record.exports;
  };
}

function hookRuntime() {
  const slots = [];
  let index = 0, effects = [];
  const changed = (before, after) => !before || !after || before.some((v, i) => !Object.is(v, after[i]));
  return {
    hooks: {
      ...React,
      useState(initial) {
        const i = index++;
        slots[i] ??= { value: typeof initial === "function" ? initial() : initial };
        slots[i].set ??= value => { slots[i].value = typeof value === "function" ? value(slots[i].value) : value; };
        return [slots[i].value, slots[i].set];
      },
      useRef(value) { const i = index++; return slots[i] ??= { current: value }; },
      useMemo(create, deps) {
        const i = index++;
        if (!slots[i] || changed(slots[i].deps, deps)) slots[i] = { deps, value: create() };
        return slots[i].value;
      },
      useCallback(fn, deps) {
        const i = index++;
        if (!slots[i] || changed(slots[i].deps, deps)) slots[i] = { deps, value: fn };
        return slots[i].value;
      },
      useEffect(effect, deps) {
        const i = index++;
        if (!slots[i] || changed(slots[i].deps, deps)) {
          slots[i]?.cleanup?.();
          slots[i] = { deps };
          effects.push(() => { slots[i].cleanup = effect(); });
        }
      },
    },
    render(fn) { index = 0; const tree = fn(); const pending = effects; effects = []; pending.forEach(run => run()); return tree; },
  };
}

const leaf = name => ({ [name]: () => null });
function find(tree, type, matches = () => true) {
  if (Array.isArray(tree)) return tree.map(node => find(node, type, matches)).find(Boolean);
  if (!tree || typeof tree !== "object") return undefined;
  return tree.type === type && matches(tree) ? tree : find(tree.props?.children, type, matches);
}
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const product = { code: "I", name: "Item", barcode: "1", unit: "Nos", priceCents: 100, fractional: false };
const request = { key: "sale-1", profile: "P", shift: "S", currency: "EUR", totalCents: 100,
  payment: { method: "cash", receivedCents: 100 }, lines: [{ code: "I", unit: "Nos", quantityMilli: 1000, priceCents: 100 }] };

function appHarness({ ready = true, recovery = { pending: null }, cart = [], completedTender = null } = {}) {
  const runtime = hookRuntime(), result = deferred(), logoutResult = deferred(), submitResult = deferred();
  const state = { ready, recoveryCalls: 0, logoutCalls: 0, protected: 0, snapshots: [], submits: 0, acknowledged: 0, saveResult: true };
  const components = Object.assign({}, ...["PosHeader", "ProductSearch", "CartFooter", "CartTable", "Scanner", "ClosingPanel", "PaymentDialog", "SalesHistoryDialog", "SettingsPanel", "RegisterPanel", "DailyReport", "Barcode", "Button", "Dialog"].map(leaf));
  const stubs = { react: runtime.hooks };
  for (const name of ["pos-header", "product-search", "closing-panel", "payment-dialog", "sales-history-dialog", "settings-panel", "register-panels", "daily-report", "barcode", "ui", "cart"])
    stubs["./" + name] = components;
  stubs["../dialog"] = components;
  stubs["../switch"] = { useSwitchOperator: () => ({ busy: false, error: "", logout: () => { state.logoutCalls++; return logoutResult.promise; } }) };
  stubs["./preferences"] = { usePreferences: () => ({ value: { view: "tiles", search: false, theme: "dark", scale: 125, cart: "right", keyboard: "right" }, setValue() {}, warning: false }) };
  stubs["./cart-recovery"] = { useCartRecovery: (_user, _profile, _shift, _lines, restore) => {
    runtime.hooks.useEffect(() => { restore(cart); }, []);
    return { ready: state.ready, protect: async snapshot => { state.protected++; state.snapshots.push(snapshot); return state.saveResult; } };
  } };
  stubs["./closing-guard"] = { closingInFlight: () => false };
  stubs["@/lib/i18n/react"] = { useLanguage: () => "en" };
  stubs["@/lib/pos/erp-catalog-client"] = { erpCatalog: () => ({ searchProducts() {} }) };
  stubs["@/lib/pos/sales-client"] = {
    recoverSale: () => { state.recoveryCalls++; return result.promise; },
    restoreLegacySale: () => null, restoreTender: () => null, restoreCompletedTender: () => completedTender, forgetTender() {}, forgetLegacySale() {}, acknowledgeCheckout() { state.acknowledged++; }, rememberTender() {},
    createQuoteRequest: () => request,
    sendSale: async action => {
      if (action === "submit" || action === "status") { state.submits++; return submitResult.promise; }
      return { ...request, cashAvailable: true, cardAvailable: true };
    },
  };
  const load = loader(stubs), { PosApp } = load("src/components/pos/pos-app.tsx");
  load("src/lib/i18n/index.ts").setLanguage("en");
  let tree;
  const render = () => tree = runtime.render(() => PosApp({ user: { id: "U", name: "Operator", role: "cashier" }, profile: "P", shift: { id: "S", started: "2026-11-25 08:00:00" }, currency: "EUR" }));
  const tick = async () => { await new Promise(setImmediate); render(); };
  const get = name => find(tree, components[name])?.props;
  render();
  return { state, get, render, tick, tree: () => tree, resolve: () => result.resolve(recovery), logoutResult, submitResult, components };
}

test("saved product view and hidden-search preference reach ProductSearch", async () => {
  const h = appHarness(); h.resolve(); await h.tick();
  h.get("Scanner").onSearch(); h.render();
  assert.equal(h.get("ProductSearch").view, "tiles");
  assert.equal(h.get("ProductSearch").showSearch, false);
  assert.equal(h.tree().props["data-theme"], "dark");
  assert.equal(h.tree().props["data-scale"], 125);
});

test("sale recovery waits for cart restoration and blocks cart/footer until both finish", async () => {
  const h = appHarness({ ready: false });
  assert.equal(h.state.recoveryCalls, 0);
  assert.equal(h.get("CartFooter").busy, true);
  h.state.ready = true; h.render();
  assert.equal(h.state.recoveryCalls, 1);
  assert.equal(find(h.tree(), "main").props.inert, true);
  h.resolve(); await h.tick();
  assert.equal(h.get("CartFooter").busy, false);
});

test("cart footer remains disabled while protected logout is in flight", async () => {
  const h = appHarness(); h.resolve(); await h.tick();
  h.get("PosHeader").onLogout(); await h.tick();
  assert.equal(h.state.protected, 1);
  assert.equal(h.state.logoutCalls, 1);
  assert.equal(h.get("CartFooter").busy, true);
  h.logoutResult.resolve(); await h.tick();
});

test("new sales history retains access to original register/operator history", async () => {
  const h = appHarness(); h.resolve(); await h.tick();
  h.get("PosHeader").onHistory(); h.render();
  h.get("SalesHistoryDialog").onRegisterHistory(); h.render();
  assert.equal(h.get("RegisterPanel").view, "history");
  assert.equal(h.get("RegisterPanel").profile, "P");
  find(h.tree(), h.components.Button).props.onClick(); h.render();
  assert.ok(h.get("SalesHistoryDialog"));
});

test("review payment blocks Core shift closing even after the cart is cleared", async () => {
  const h = appHarness({ recovery: { pending: request, review: true } }); h.resolve(); await h.tick();
  h.get("PaymentDialog").close(); await h.tick();
  h.get("CartTable").onRemove(JSON.stringify(["I", "Nos"])); h.render();
  assert.equal(h.get("CartTable").lines.length, 0);
  h.get("PosHeader").onAction("closeShift"); h.render();
  assert.equal(h.get("ClosingPanel").hasUnfinishedTransaction, true);
});

test("checkout confirmation locks logout and preserves the original request on retry", async () => {
  const h = appHarness({ recovery: { pending: request } }); h.resolve(); await h.tick();
  const confirm = h.get("PaymentDialog").onConfirm;
  const pending = confirm(request.payment); h.render();
  h.get("PosHeader").onLogout(); await h.tick();
  assert.equal(h.state.logoutCalls, 0);
  h.submitResult.resolve({ document: "INV-1" }); await pending; await h.tick();
  assert.equal(h.get("CartTable").lines.length, 0);
  assert.deepEqual(h.state.snapshots.at(-1), []);
  assert.equal(h.state.acknowledged, 1);
});

test("completed-sale recovery clears the matching paid draft before acknowledgement", async () => {
  const h = appHarness({ ready: false, cart: [{ product, quantity: 1 }], completedTender: request,
    recovery: { pending: null, completed: { key: request.key, document: "INV-1" } } });
  h.state.ready = true; h.render(); h.resolve(); await h.tick();
  assert.equal(h.get("CartTable").lines.length, 0);
  assert.deepEqual(h.state.snapshots.at(-1), []);
  assert.equal(h.state.acknowledged, 1);
});

test("completed-sale recovery preserves a different current cart", async () => {
  const cart = [{ product: { ...product, code: "NEW" }, quantity: 2 }];
  const h = appHarness({ ready: false, cart, completedTender: request,
    recovery: { pending: null, completed: { key: request.key, document: "INV-1" } } });
  h.state.ready = true; h.render(); h.resolve(); await h.tick();
  assert.deepEqual(h.get("CartTable").lines, cart);
  assert.deepEqual(h.state.snapshots.at(-1), cart);
});

test("failed cart persistence retains server recovery instead of acknowledging checkout", async () => {
  const h = appHarness({ recovery: { pending: request } }); h.resolve(); await h.tick();
  h.state.saveResult = false;
  const pending = h.get("PaymentDialog").onConfirm(request.payment);
  h.submitResult.resolve({ document: "INV-1" }); await pending; await h.tick();
  assert.equal(h.state.acknowledged, 0);
});

test("missing completed tender requires explicit saved-cart clearing before continuing", async () => {
  const h = appHarness({ ready: false, cart: [{ product, quantity: 1 }],
    recovery: { pending: null, completed: { key: request.key, document: "INV-1" } } });
  h.state.ready = true; h.render(); h.resolve(); await h.tick();
  assert.equal(h.state.acknowledged, 0);
  assert.equal(h.get("CartFooter").busy, true);
  const clear = find(h.tree(), h.components.Button, node => node.props.children === "Clear saved cart and continue");
  assert.ok(clear);
  await clear.props.onClick(); await h.tick();
  assert.equal(h.state.acknowledged, 1);
  assert.equal(h.get("CartTable").lines.length, 0);
  assert.equal(h.get("CartFooter").busy, false);
});

test("failed browser writes invalidate stale paid drafts before fallback can be trusted", () => {
  const { saveBrowserDraft } = loader()("src/components/pos/cart-recovery.ts");
  let stale = "old paid cart", session;
  const local = { setItem() { throw Error("quota"); }, getItem: () => stale, removeItem() { stale = null; } };
  const fallback = { setItem(_key, value) { session = value; } };
  assert.deepEqual(saveBrowserDraft("K", [], [() => local, () => fallback]), { saved: true, stale: false });
  assert.equal(stale, null);
  assert.deepEqual(JSON.parse(session).lines, []);
  stale = "old paid cart";
  local.removeItem = () => { throw Error("blocked"); };
  assert.deepEqual(saveBrowserDraft("K", [], [() => local, () => fallback]), { saved: true, stale: true });
});

test("stored tenders stay scoped to their sale, register, shift, currency and exact quote", () => {
  const valid = { ...request, key: "11111111-1111-4111-8111-111111111111" };
  const storage = new Map([["nota-tender:" + valid.key, JSON.stringify(valid)]]);
  const previous = globalThis.localStorage;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: key => storage.get(key) } });
  try {
    const { restoreTender, restoreCompletedTender } = loader()("src/lib/pos/sales-client.ts");
    assert.deepEqual(restoreCompletedTender(valid.key, "P", "S"), valid);
    assert.equal(restoreCompletedTender(valid.key, "Other", "S"), null);
    assert.equal(restoreCompletedTender(valid.key, "P", "Other"), null);
    assert.ok(restoreTender(valid, valid));
    assert.equal(restoreTender({ ...valid, currency: "BGN" }, valid), null);
    assert.equal(restoreTender(valid, { ...valid, totalCents: 200 }), null);
    storage.set("nota-tender:" + valid.key, "bad JSON");
    assert.equal(restoreCompletedTender(valid.key, "P", "S"), null);
  } finally {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: previous });
  }
});

test("new payment and history screens use English labels and locale separators", () => {
  const load = loader({ "../dialog": { Dialog: ({ label, children }) => React.createElement("section", { "aria-label": label }, children) } });
  load("src/lib/i18n/index.ts").setLanguage("en");
  const { PaymentDialog } = load("src/components/pos/payment-dialog.tsx");
  const payment = renderToStaticMarkup(React.createElement(PaymentDialog, { total: 1234, currency: "EUR", close() {}, onConfirm() {}, pricing: false, quoteError: "", onQuote() {}, cardAvailable: true, cashAvailable: true, review: false }));
  assert.ok(payment.includes("Payment")); assert.ok(payment.includes("Cash")); assert.ok(payment.includes("Decimal"));
  assert.ok(!/[Ѐ-ӿ]/.test(payment));
  assert.match(payment, /placeholder="0.00"/);
  assert.ok(/aria-label="Decimal point">\.<\/button>/.test(payment));
  const { SalesHistoryDialog } = load("src/components/pos/sales-history-dialog.tsx");
  const history = renderToStaticMarkup(React.createElement(SalesHistoryDialog, { close() {} }));
  assert.match(history, /Sales history/); assert.ok(!/[Ѐ-ӿ]/.test(history));
  const { SaleHistoryDetail } = load("src/components/pos/sales-history-detail.tsx");
  const detail = renderToStaticMarkup(React.createElement(SaleHistoryDetail, { back() {}, sale: { document: "INV-1", date: "2026-11-25", time: "09:10:11", method: "mixed", status: "partial", currency: "EUR", totalCents: 1234, outstandingCents: 100, items: [], payments: [{ document: "PAY-1", method: "cash", status: "submitted", amountCents: 100, currency: "EUR" }] } }));
  assert.match(detail, /Partly paid/); assert.match(detail, /Mixed/); assert.ok(!/[Ѐ-ӿ]/.test(detail));
});
