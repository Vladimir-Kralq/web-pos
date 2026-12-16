import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { loadTypeScript, mockSalesModules } from "./mock-sales-modules.mjs";

class Failure extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
class InvoiceSaleMismatch extends Failure {}
class ErpSaleError extends Failure {
  rejectedByErp = true;
}

const origin = "https://mock.invalid";
const session = { user: "operator", sid: "mock", selected: "POS", shift: "first-shift" };
const records = new Map();
const writes = [];
let behavior = "";
const cents = amount => Math.round(amount * 100);
const erp = {
  async get(doctype, name) {
    assert.equal(records.get(name)?.doctype, doctype);
    return structuredClone(records.get(name));
  },
  async read(method, params) {
    if (method === "frappe.auth.get_logged_user") return behavior === "foreign-sid" ? "another" : activeOperator;
    if (method === "frappe.client.get_list") {
      const { remarks, owner } = JSON.parse(params.filters);
      return [...records.values()]
        .filter(doc => doc.doctype === params.doctype && doc.remarks === remarks && doc.owner === owner)
        .map(doc => ({ name: doc.name }));
    }
    assert.equal(method, "erpnext.accounts.doctype.payment_entry.payment_entry.get_payment_entry");
    const invoice = records.get(params.dn);
    return {
      company: "Co", party: "Customer", paid_from: "Debtors", paid_to: params.bank_account,
      paid_from_account_currency: "EUR", paid_to_account_currency: "EUR",
      references: [{ reference_doctype: "Sales Invoice", reference_name: invoice.name, allocated_amount: invoice.outstanding_amount }],
    };
  },
  async call(method, _label, options) {
    if (method.startsWith("/api/resource/")) {
      const input = options.body;
      writes.push([input.doctype, "create", input.paid_amount]);
      if (behavior === "reject-card" && input.mode_of_payment === "Card") throw new ErpSaleError(417, "Bad card account");
      if (behavior === "reject-invoice" && input.doctype === "Sales Invoice") throw new ErpSaleError(417, "Bad invoice");
      if ((behavior === "lost-invoice-before-commit" && input.doctype === "Sales Invoice") ||
          (behavior === "lost-payment-before-commit" && input.doctype === "Payment Entry")) throw new Error("Connection closed");
      const doc = { ...structuredClone(input), owner: activeOperator, name: randomUUID(), modified: "initial" };
      if (doc.doctype === "Sales Invoice") {
        doc.items[0].rate = 2.5;
        doc.grand_total = 2.51;
        doc.rounded_total = 2.5;
      }
      records.set(doc.name, doc);
      if (behavior === "lost-create" && doc.doctype === "Payment Entry") throw new Error("Connection closed");
      return structuredClone(doc);
    }
    assert.equal(method, "frappe.client.submit");
    const doc = records.get(options.body.doc.name);
    assert.equal(doc.docstatus, 0);
    writes.push([doc.doctype, "submit"]);
    if (behavior === "unknown-submit-draft" && doc.doctype === "Payment Entry") throw new Error("Connection closed");
    doc.docstatus = 1;
    if (doc.doctype === "Sales Invoice") doc.outstanding_amount = doc.rounded_total;
    else records.get(doc.references[0].reference_name).outstanding_amount -= doc.paid_amount;
    if (behavior === "lost-submit" && doc.doctype === "Payment Entry") throw new Error("Connection closed");
    return structuredClone(doc);
  },
};
let activeOperator = session.user;
const native = {
  cents, ErpSaleError, InvoiceSaleMismatch, invoiceTaxSignature: doc => JSON.stringify(doc.taxes ?? []), SalePricesChanged: class extends Error {},
  salesErp: () => erp, salesDeskContext: async () => ({ csrf: "fake" }), requireSalePermission: async () => {},
  prepareNativeSale: async (_session, sale, remarks, quote) => {
    assert.equal(quote, true);
    return {
      doc: {
        doctype: "Sales Invoice", is_pos: 0, docstatus: 0, remarks, company: "Co", customer: "Customer", debit_to: "Debtors",
        items: sale.lines.map(line => ({ item_code: line.code, uom: line.unit, qty: 1 })),
      },
      expected: { company: "Co" }, csrf: "fake",
      payments: [{ method: "cash", mode: "Cash", account: "Cash" }, { method: "card", mode: "Card", account: "Bank" }],
    };
  },
  verifyInvoice(doc, operator, sale, remarks, _expected, quote) {
    assert.equal(doc.remarks, remarks);
    assert.equal(doc.owner, operator.user);
    assert.equal(doc.is_pos, 0);
    if (!quote) {
      if (cents(doc.rounded_total) !== sale.totalCents) throw new InvoiceSaleMismatch(409, "ERP total changed");
      assert.equal(cents(doc.items[0].rate), sale.lines[0].priceCents);
    }
  },
};
mockSalesModules(id => {
  if (id === "./erp") return { Failure, erpOrigin: () => origin };
  if (id === "./sales-native") return native;
});
const modulePath = loadTypeScript.resolve("../../src/server/sales.ts");
let { acknowledgeSale, processCheckout, readPendingSale } = loadTypeScript(modulePath);
const newRequest = (profile = "POS") => ({
  key: randomUUID(), profile, shift: session.shift, totalCents: 200, currency: "EUR",
  lines: [{ code: "ABC", unit: "Nos", quantityMilli: 1000, priceCents: 200 }],
  payment: { method: "cash", receivedCents: 200 },
});
async function prepare(profile = "POS") {
  const draft = newRequest(profile);
  const operator = { ...session, selected: profile };
  const quote = await processCheckout(operator, draft, "quote");
  assert.equal(quote.totalCents, 250);
  assert.equal(quote.lines[0].priceCents, 250);
  return { operator, draft, quote };
}
const card = rrn => ({ method: "card", receivedCents: 0, cardReference: "2026-11-25/" + rrn });
const finalize = ({ draft, quote }, payment) => ({ ...draft, totalCents: quote.totalCents, lines: quote.lines, payment });

test("sales quotes, durable recovery, administrative reconciliation and card claims", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nota-test-sales-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  Object.assign(process.env, {
    ERPNEXT_BASE_URL: origin, NOTA_LIVE_SALES_ERP_ORIGIN: origin,
    NOTA_ENABLE_LIVE_SALES: "true", NOTA_SALES_DB: path.join(directory, "sales.sqlite"),
    NOTA_CARD_TERMINALS: JSON.stringify({ POS: "A/M/T", "Second POS": "A/M/T" }),
  });

  const existingDb = new DatabaseSync(process.env.NOTA_SALES_DB);
  existingDb.exec(`CREATE TABLE sale_attempts (
    origin TEXT NOT NULL, operator TEXT NOT NULL, key TEXT NOT NULL, profile TEXT NOT NULL,
    fingerprint TEXT NOT NULL, doctype TEXT NOT NULL, document TEXT, state TEXT NOT NULL,
    PRIMARY KEY (origin, operator, key)
  ) STRICT;
  CREATE UNIQUE INDEX one_pending_sale_per_register ON sale_attempts(origin, profile) WHERE state = 'pending';
  INSERT INTO sale_attempts VALUES ('https://mock.invalid', 'legacy-user', 'legacy-key', 'Legacy POS',
    'legacy-fingerprint', 'legacy', NULL, 'pending');`);
  existingDb.close();

  await t.test("quotes ERP rounding before receiving cash and pays only the net amount", async () => {
    const draft = newRequest();
    await assert.rejects(processCheckout(session, draft, "submit"), { status: 409 });
    assert.equal(writes.length, 0);
    const checkout = await prepare();
    assert.deepEqual(writes, [["Sales Invoice", "create", undefined]]);
    const request = finalize(checkout, { method: "cash", receivedCents: 500 });
    const posted = await processCheckout(session, request, "submit");
    assert.ok(posted.document);
    assert.deepEqual({ ...(await readPendingSale(session)).completed }, { key: request.key, document: posted.document });
    await acknowledgeSale(session, request.key);
    assert.equal((await readPendingSale(session)).completed, undefined);
    assert.deepEqual(writes.find(row => row[0] === "Payment Entry"), ["Payment Entry", "create", 2.5]);
    assert.ok((await processCheckout(session, request, "status")).document);
    assert.equal(writes.length, 4);
    const migrated = new DatabaseSync(process.env.NOTA_SALES_DB, { readOnly: true });
    try {
      const row = migrated.prepare("SELECT state, holds_register FROM sale_attempts WHERE key = 'legacy-key'").get();
      assert.equal(row.state, "pending");
      assert.equal(row.holds_register, 1);
    } finally {
      migrated.close();
    }
  });

  await t.test("recovers a mixed payment after restart and enforces the authenticated owner", async () => {
    const checkout = await prepare();
    const request = finalize(checkout, { ...card("100000000004"), method: "mixed", receivedCents: 100 });
    behavior = "reject-card";
    assert.equal((await processCheckout(session, request, "submit")).state, "unknown");
    delete loadTypeScript.cache[modulePath];
    ({ processCheckout, readPendingSale } = loadTypeScript(modulePath));
    behavior = "foreign-sid";
    await assert.rejects(readPendingSale(session), { status: 401 });
    behavior = "";
    activeOperator = "another";
    assert.match((await readPendingSale({ ...session, user: "another" })).blocked, /друг оператор/);
    activeOperator = session.user;
    const nextSession = { ...session, shift: "second-shift", sid: "new-session" };
    const recovered = await readPendingSale(nextSession);
    assert.deepEqual(recovered.pending, request);
    assert.ok((await processCheckout(nextSession, recovered.pending, "status")).document);
    assert.equal([...records.values()].find(doc => doc.reference_no === request.payment.cardReference).paid_amount, 1.5);
  });

  await t.test("claims a terminal transaction atomically across keys and profiles", async () => {
    const first = await prepare();
    const second = await prepare("Second POS");
    const payment = card("100000000005");
    const results = await Promise.allSettled([first, second].map(checkout =>
      processCheckout(checkout.operator, finalize(checkout, payment), "submit")));
    assert.equal(results.filter(result => result.status === "fulfilled" && result.value.document).length, 1);
    const duplicate = results.find(result => result.status === "rejected");
    assert.match(duplicate.reason.message, /вече е свързана/);
    assert.equal([...records.values()].filter(doc => doc.reference_no === payment.cardReference).length, 1);
    const unused = results[0] === duplicate ? first : second;
    assert.equal((await processCheckout(unused.operator, unused.draft, "abandon")).state, "rejected");
  });

  await t.test("reconciles lost create and submit responses without repeating writes", async () => {
    const checkout = await prepare();
    const request = finalize(checkout, card("100000000006"));
    behavior = "lost-create";
    assert.equal((await processCheckout(session, request, "submit")).state, "unknown");
    behavior = "lost-submit";
    assert.equal((await processCheckout(session, request, "status")).state, "unknown");
    behavior = "";
    assert.ok((await processCheckout(session, request, "status")).document);
    assert.equal([...records.values()].filter(doc => doc.reference_no === request.payment.cardReference).length, 1);
  });

  await t.test("keeps an uncertain submit blocked and refuses to release submitted steps", async () => {
    const checkout = await prepare();
    const request = finalize(checkout, card("100000000007"));
    behavior = "unknown-submit-draft";
    assert.equal((await processCheckout(session, request, "submit")).state, "unknown");
    const count = writes.length;
    behavior = "";
    assert.equal((await processCheckout(session, request, "status")).state, "unknown");
    assert.equal(writes.length, count);
    assert.notEqual(release(checkout.draft).status, 0);
    // This mock simulates an ERP administrator submitting the original document.
    const draft = [...records.values()].find(doc => doc.reference_no === request.payment.cardReference);
    await erp.call("frappe.client.submit", "", { body: { doc: draft } });
    assert.ok((await processCheckout(session, request, "status")).document);
  });

  await t.test("rearms just the missing payment and reuses its submitted invoice", async () => {
    const checkout = await prepare();
    const request = finalize(checkout, card("100000000009"));
    behavior = "lost-payment-before-commit";
    assert.equal((await processCheckout(session, request, "submit")).state, "unknown");
    behavior = "";
    const invoiceCount = writes.filter(row => row[0] === "Sales Invoice").length;
    assert.equal((await processCheckout(session, request, "status")).state, "unknown");
    const listing = admin("list-posting");
    assert.equal(listing.status, 0);
    const payment = JSON.parse(listing.stdout).find(row => row.key === checkout.draft.key && row.step === "card");
    assert.equal(payment.state, "creating");
    assert.equal(payment.tender.cardReference, request.payment.cardReference);
    assert.notEqual(admin("retry-step", checkout.draft, "--step", "card", "--confirm-missing-step", "different/card").status, 0);
    const retry = admin("retry-step", checkout.draft, "--step", "card", "--confirm-missing-step", request.key + "/card");
    assert.equal(retry.status, 0, retry.stderr?.toString());
    assert.ok((await processCheckout(session, request, "status")).document);
    assert.equal(writes.filter(row => row[0] === "Sales Invoice").length, invoiceCount);
    assert.equal([...records.values()].filter(doc => doc.reference_no === request.payment.cardReference).length, 1);
  });

  await t.test("preserves received payment if an opened ERP draft changes", async () => {
    const checkout = await prepare();
    const request = finalize(checkout, card("100000000008"));
    const draft = [...records.values()].findLast(doc => doc.doctype === "Sales Invoice");
    draft.rounded_total = 2.6;
    const count = writes.length;
    assert.equal((await processCheckout(session, request, "submit")).state, "review");
    assert.equal(writes.length, count);
    const recovery = await readPendingSale(session);
    assert.deepEqual(recovery.pending, request);
    assert.equal(recovery.review, true);
    await assert.rejects(processCheckout(session, newRequest(), "quote"), /оригиналния опит/);
    const unrelated = newRequest();
    unrelated.lines[0].code = "OTHER";
    assert.equal((await processCheckout(session, unrelated, "quote")).totalCents, 250);
    assert.equal((await processCheckout(session, unrelated, "abandon")).state, "rejected");
    assert.equal((await processCheckout(session, checkout.draft, "abandon")).state, "unknown");
    // Simulate the administrator clearing the unpaid draft after refund reconciliation.
    records.delete(draft.name);
    assert.equal(release(checkout.draft).status, 0);
    const replacement = await prepare();
    await assert.rejects(processCheckout(session, finalize(replacement, request.payment), "submit"), /вече е свързана/);
    assert.equal((await processCheckout(session, replacement.draft, "abandon")).state, "rejected");
  });

  await t.test("requires an explicit audited release for an unknown create and permits a fresh checkout", async () => {
    const draft = newRequest();
    behavior = "lost-invoice-before-commit";
    assert.equal((await processCheckout(session, draft, "quote")).state, "unknown");
    behavior = "";
    await assert.rejects(processCheckout(session, newRequest(), "quote"), { status: 409 });
    assert.equal(release(draft).status, 0);
    const db = new DatabaseSync(process.env.NOTA_SALES_DB, { readOnly: true });
    try {
      assert.equal(db.prepare("SELECT action FROM sale_resolution_audit WHERE key = ?").get(draft.key).action, "posting_manually_reconciled");
    } finally {
      db.close();
    }
    const checkout = await prepare();
    assert.ok(checkout.quote.totalCents);
  });
});

function release(draft) {
  return admin("release-posting", draft, "--confirm-no-effective-documents", draft.key,
    "--payment-resolution", "MOCK-NO-CHARGE");
}

function admin(command, draft, ...args) {
  const target = draft ? ["--operator", session.user, "--profile", draft.profile, "--key", draft.key,
    "--confirm-writers-stopped", "--reason", "MOCK-ERP"] : [];
  return spawnSync(process.execPath, ["--import", new URL("./mock-admin-os.mjs", import.meta.url).href,
    "scripts/reconcile-legacy-sale.mjs", command, ...target, ...args]);
}
