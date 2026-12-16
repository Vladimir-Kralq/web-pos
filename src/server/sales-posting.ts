import "server-only";

import type { DatabaseSync } from "node:sqlite";
import { MAX_SALE_CENTS, type SaleQuote, type SaleRequest, type SaleResult } from "@/lib/pos/sales";
import { Failure } from "./erp";
import { cents, ErpSaleError, invoiceTaxSignature, InvoiceSaleMismatch, requireSalePermission, salesErp, verifyInvoice,
  type Invoice, type InvoiceExpectation, type SalePaymentPlan } from "./sales-native";
import type { Session } from "./session";

export type SaleIdentity = readonly [origin: string, operator: string, key: string];
export type PostingPlan = {
  shift: string;
  request?: SaleRequest;
  quote?: SaleQuote;
  taxSignature?: string;
  cardTerminal?: string;
  phase?: "quote" | "payment";
  invoice: Record<string, unknown>;
  expected: InvoiceExpectation;
  payments: SalePaymentPlan[];
};

type ErpDocument = {
  name: string; doctype: string; owner: string; docstatus: number; remarks: string; modified?: string;
};
type PaymentEntry = ErpDocument & {
  company: string; party_type: string; party: string; payment_type: string; mode_of_payment: string;
  paid_from: string; paid_to: string; paid_from_account_currency: string; paid_to_account_currency: string;
  paid_amount: number; received_amount: number; unallocated_amount?: number; reference_no?: string;
  references: { reference_doctype: string; reference_name: string; allocated_amount: number }[];
};
type Step = {
  state: "ready" | "creating" | "draft" | "submitting" | "submitted";
  document: string | null;
};

export function postingPlan(db: DatabaseSync, identity: SaleIdentity): PostingPlan | undefined {
  const row = db.prepare("SELECT plan FROM sale_posting WHERE origin = ? AND operator = ? AND key = ?")
    .get(...identity) as { plan: string } | undefined;
  return row ? JSON.parse(row.plan) as PostingPlan : undefined;
}

export function registerPosting(db: DatabaseSync, identity: SaleIdentity, plan: PostingPlan) {
  db.prepare("INSERT INTO sale_posting (origin, operator, key, plan) VALUES (?, ?, ?, ?)")
    .run(...identity, JSON.stringify(plan));
  const insert = db.prepare(`
    INSERT INTO sale_posting_steps (origin, operator, key, step, state) VALUES (?, ?, ?, ?, 'ready')
  `);
  for (const step of ["invoice", ...plan.payments.map(p => p.method)]) insert.run(...identity, step);
}

const paymentDefaults = "erpnext.accounts.doctype.payment_entry.payment_entry.get_payment_entry";

function verifyPayment(doc: PaymentEntry, invoice: Invoice, payment: SalePaymentPlan, currency: string) {
  if (doc.company !== invoice.company || doc.party !== invoice.customer || doc.party_type !== "Customer" ||
      doc.payment_type !== "Receive" || doc.mode_of_payment !== payment.mode ||
      doc.paid_from !== invoice.debit_to || doc.paid_to !== payment.account ||
      doc.paid_from_account_currency !== currency || doc.paid_to_account_currency !== currency ||
      cents(doc.paid_amount) !== payment.cents || cents(doc.received_amount) !== payment.cents ||
      cents(doc.unallocated_amount ?? 0) !== 0 || (payment.reference && doc.reference_no !== payment.reference) ||
      !Array.isArray(doc.references) || !doc.references.length || doc.references.some(row =>
        row.reference_doctype !== "Sales Invoice" || row.reference_name !== invoice.name || !(row.allocated_amount > 0)) ||
      doc.references.reduce((total, row) => total + cents(row.allocated_amount), 0) !== payment.cents)
    throw new Failure(409, `Плащането ${doc.name} в ERPNext не съвпада с фактурата, сметката или сумата.`);
}

export async function processSale(
  db: DatabaseSync, identity: SaleIdentity, session: Session, sale: SaleRequest,
  plan: PostingPlan, marker: string, csrf: () => Promise<string>, quoteOnly = false,
): Promise<SaleResult | SaleQuote> {
  const erp = salesErp(session);
  const key = sale.key;
  const read = (step: string) => db.prepare(`
    SELECT state, document FROM sale_posting_steps WHERE origin = ? AND operator = ? AND key = ? AND step = ?
  `).get(...identity, step) as Step;
  const advance = (step: string, from: Step["state"], to: Step["state"], name: string | null) =>
    db.prepare(`
      UPDATE sale_posting_steps SET state = ?, document = ?
      WHERE origin = ? AND operator = ? AND key = ? AND step = ? AND state = ?
        AND EXISTS (SELECT 1 FROM sale_attempts a WHERE a.origin = sale_posting_steps.origin
          AND a.operator = sale_posting_steps.operator AND a.key = sale_posting_steps.key
          AND a.state = 'pending' AND a.holds_register = 1)
    `).run(to, name, ...identity, step, from).changes;

  async function document<T extends ErpDocument>(
    step: string, doctype: string, remarks: string, payload: () => Promise<Record<string, unknown>>,
    verify: (doc: T) => void, beforeSubmit?: () => Promise<void>,
  ): Promise<T> {
    let state = read(step);
    if (state.state === "ready") {
      const body = await payload();
      const token = await csrf();
      if (!advance(step, "ready", "creating", null))
        throw new Failure(409, `Записът на ${doctype} вече се обработва. Проверете отново.`);
      let saved: T;
      try {
        saved = await erp.call<T>(`/api/resource/${encodeURIComponent(doctype)}`, `създаване на ${doctype}`,
          { body, csrf: token, saleKey: key });
      } catch (error) {
        if (error instanceof ErpSaleError && error.rejectedByErp) {
          if (step === "invoice") {
            db.exec("BEGIN IMMEDIATE");
            try {
              db.prepare(`UPDATE sale_attempts SET state = 'rejected' WHERE origin = ? AND operator = ? AND key = ? AND state = 'pending'`).run(...identity);
              db.prepare(`INSERT INTO sale_resolution_audit (origin, operator, key, profile, actor, reason, action)
                VALUES (?, ?, ?, ?, 'ERPNext', ?, 'erp_draft_rejected')`).run(...identity, sale.profile, error.message);
              db.exec("COMMIT");
            } catch (auditError) {
              db.exec("ROLLBACK");
              throw auditError;
            }
          } else {
            advance(step, "creating", "ready", null);
          }
        }
        throw error;
      }
      if (saved.doctype === doctype && saved.name && saved.owner === session.user &&
          saved.remarks === remarks && saved.docstatus === 0)
        advance(step, "creating", "draft", saved.name);
      state = read(step);
    }
    if (state.state === "creating" && !state.document) {
      const matches = await erp.read<{ name: string }[]>("frappe.client.get_list", {
        doctype, fields: '["name"]', limit_page_length: "2", filters: JSON.stringify({ remarks, owner: session.user }),
      }, `сверяване на ${doctype}`, key);
      if (!Array.isArray(matches) || matches.length !== 1)
        throw new Failure(409, `Резултатът от създаването на ${doctype} е неизвестен. Няма да бъде създаден втори документ.`);
      const result = await erp.get<T>(doctype, matches[0].name, key);
      if (result.name !== matches[0].name || result.doctype !== doctype ||
          result.owner !== session.user || result.remarks !== remarks || ![0, 1].includes(result.docstatus))
        throw new Failure(409, `Намереният ${doctype} не съвпада с опита.`);
      verify(result);
      advance(step, "creating", result.docstatus === 1 ? "submitted" : "draft", result.name);
      state = read(step);
    }
    if (!state.document) throw new Failure(409, `Липсва потвърден номер за ${doctype}.`);
    const doc = await erp.get<T>(doctype, state.document, key);
    if (doc.name !== state.document || doc.doctype !== doctype || doc.owner !== session.user || doc.remarks !== remarks)
      throw new Failure(409, `Документът ${state.document} не съвпада с опита.`);
    try {
      verify(doc);
    } catch (error) {
      // Proven draft mismatch before submit. Preserve the tender and leave other baskets usable.
      if (!quoteOnly && plan.phase === "payment" && step === "invoice" &&
          state.state === "draft" && doc.docstatus === 0 && error instanceof InvoiceSaleMismatch) {
        db.exec("BEGIN IMMEDIATE");
        try {
          const parked = db.prepare(`UPDATE sale_attempts SET holds_register = 0
            WHERE origin = ? AND operator = ? AND key = ? AND state = 'pending' AND holds_register = 1
              AND EXISTS (SELECT 1 FROM sale_posting_steps WHERE origin = ? AND operator = ? AND key = ?
                AND step = 'invoice' AND state = 'draft' AND document = ?)`).run(...identity, ...identity, doc.name);
          if (parked.changes) {
            db.prepare(`INSERT INTO sale_resolution_audit (origin, operator, key, profile, actor, reason, action)
              VALUES (?, ?, ?, ?, ?, ?, 'draft_mismatch_review')`).run(...identity, sale.profile, session.user, error.message);
          }
          db.exec("COMMIT");
        } catch (parkingError) {
          db.exec("ROLLBACK");
          throw parkingError;
        }
      }
      throw error;
    }
    if (quoteOnly && doc.docstatus === 0 && state.state === "draft") return doc;
    if (doc.docstatus === 1) {
      if (state.state === "draft" || state.state === "submitting") advance(step, state.state, "submitted", doc.name);
      return doc;
    }
    if (doc.docstatus !== 0 || state.state !== "draft" || !doc.modified)
      throw new Failure(409, `Статусът на ${doc.name} изисква сверяване в ERPNext. Записът няма да се повтори.`);
    await requireSalePermission(erp, doctype, "submit", doc.name);
    await beforeSubmit?.();
    const token = await csrf();
    if (!advance(step, "draft", "submitting", doc.name))
      throw new Failure(409, `Документът ${doc.name} вече се обработва. Проверете отново.`);
    let submitted: T;
    try {
      submitted = await erp.call<T>("frappe.client.submit", `потвърждаване на ${doctype} ${doc.name}`,
        { body: { doc }, csrf: token, saleKey: key });
    } catch (error) {
      if (error instanceof ErpSaleError && error.rejectedByErp) advance(step, "submitting", "draft", doc.name);
      throw error;
    }
    if (submitted.name !== doc.name || submitted.doctype !== doctype || submitted.docstatus !== 1 ||
        submitted.owner !== session.user || submitted.remarks !== remarks)
      throw new Failure(409, `ERPNext не потвърди статуса на ${doc.name}. Проверете същия документ.`);
    verify(submitted);
    advance(step, "submitting", "submitted", submitted.name);
    return submitted;
  }

  let invoice: Invoice | undefined;
  try {
    invoice = await document<Invoice>("invoice", "Sales Invoice", marker, async () => plan.invoice, doc => {
      verifyInvoice(doc, session, sale, marker, plan.expected, quoteOnly);
      if (!quoteOnly && plan.taxSignature !== undefined && invoiceTaxSignature(doc) !== plan.taxSignature)
        throw new InvoiceSaleMismatch(409, "ERPNext промени данъчната разбивка след потвърждаването на сумата.");
    });
    if (quoteOnly) {
      if (invoice.docstatus !== 0) throw new Failure(409, "Черновата за плащане вече е потвърдена в ERPNext. Нужно е сверяване.");
      const totalCents = cents(invoice.rounded_total || invoice.grand_total);
      if (!Number.isSafeInteger(totalCents) || totalCents <= 0 || totalCents > MAX_SALE_CENTS)
        throw new Failure(422, "ERPNext върна невалидна крайна сума.");
      const lines = sale.lines.map(line => {
        const row = invoice!.items.find(item => item.item_code === line.code && item.uom === line.unit)!;
        const priceCents = cents(row.rate);
        if (!Number.isSafeInteger(priceCents) || priceCents < 0 || priceCents > MAX_SALE_CENTS)
          throw new Failure(422, "ERPNext върна невалидна единична цена.");
        return { ...line, priceCents };
      });
      const quote = { key, totalCents, lines,
        cashAvailable: plan.payments.some(payment => payment.method === "cash"),
        cardAvailable: Boolean(plan.cardTerminal) && plan.payments.some(payment => payment.method === "card") };
      // A quote can update amounts only while the checkout still has no payment.
      const updated = db.prepare(`UPDATE sale_posting SET plan = ?
        WHERE origin = ? AND operator = ? AND key = ? AND json_extract(plan, '$.phase') = 'quote'
          AND EXISTS (SELECT 1 FROM sale_attempts a WHERE a.origin = sale_posting.origin
            AND a.operator = sale_posting.operator AND a.key = sale_posting.key AND a.state = 'pending')`)
        .run(JSON.stringify({ ...plan, quote, taxSignature: invoiceTaxSignature(invoice) }), ...identity);
      if (!updated.changes) throw new Failure(409, "Опитът вече е променен. Проверете състоянието му.");
      return quote;
    }
    db.prepare("UPDATE sale_attempts SET document = ? WHERE origin = ? AND operator = ? AND key = ? AND state = 'pending'")
      .run(invoice.name, ...identity);

    let remaining = sale.totalCents;
    const invoiceName = invoice.name;
    async function currentInvoice(expectedOutstanding: number) {
      const current = await erp.get<Invoice>("Sales Invoice", invoiceName, key);
      verifyInvoice(current, session, sale, marker, plan.expected);
      if (current.name !== invoiceName || current.docstatus !== 1 ||
          cents(current.outstanding_amount ?? NaN) !== expectedOutstanding)
        throw new Failure(409, `Остатъкът или статусът на фактура ${invoiceName} не съвпада с опита. Проверете за други плащания в ERPNext.`);
      return current;
    }

    for (const planPayment of plan.payments) {
      const paymentRemarks = `${marker} · ${planPayment.method}`;
      await document<PaymentEntry>(planPayment.method, "Payment Entry", paymentRemarks, async () => {
        const source = await currentInvoice(remaining);
        const amount = planPayment.cents / 100;
        const defaults = await erp.read<PaymentEntry & Record<string, unknown>>(paymentDefaults, {
          dt: "Sales Invoice", dn: invoiceName, party_amount: String(amount), bank_account: planPayment.account,
          bank_amount: String(amount), party_type: "Customer", payment_type: "Receive",
        }, "подготовка на свързаното плащане", key);
        if (defaults.paid_from_account_currency !== sale.currency || defaults.paid_to_account_currency !== sale.currency ||
            defaults.paid_from !== source.debit_to || defaults.paid_to !== planPayment.account ||
            defaults.company !== source.company || defaults.party !== source.customer ||
            (Array.isArray(defaults.deductions) && defaults.deductions.length))
          throw new Failure(422, "ERPNext върна несъвместими сметки, валута или отстъпка за плащането.");
        const allowed = ["naming_series", "posting_date", "reference_date", "source_exchange_rate", "target_exchange_rate",
          "paid_from_account_currency", "paid_to_account_currency", "cost_center", "project"];
        const body: Record<string, unknown> = Object.fromEntries(allowed.filter(field => defaults[field] != null)
          .map(field => [field, defaults[field]]));
        let toAllocate = planPayment.cents;
        const references = [];
        for (const row of defaults.references ?? []) {
          if (!toAllocate) break;
          if (row.reference_doctype !== "Sales Invoice" || row.reference_name !== invoiceName ||
              !Number.isFinite(row.allocated_amount) || row.allocated_amount <= 0) continue;
          const allocated = Math.min(toAllocate, cents(row.allocated_amount));
          if (allocated <= 0) continue;
          const source = row as typeof row & Record<string, unknown>;
          const fields = ["due_date", "total_amount", "outstanding_amount", "payment_term", "payment_request", "exchange_rate"];
          references.push({
            ...Object.fromEntries(fields.filter(field => source[field] != null).map(field => [field, source[field]])),
            reference_doctype: "Sales Invoice", reference_name: invoiceName, allocated_amount: allocated / 100,
          });
          toAllocate -= allocated;
        }
        if (toAllocate)
          throw new Failure(409, "ERPNext не предостави разпределение за цялата сума по фактурата.");
        return {
          ...body, doctype: "Payment Entry", docstatus: 0, company: source.company, payment_type: "Receive",
          party_type: "Customer", party: source.customer, mode_of_payment: planPayment.mode,
          paid_from: source.debit_to, paid_to: planPayment.account, paid_amount: amount, received_amount: amount,
          reference_no: planPayment.reference, custom_remarks: 1, remarks: paymentRemarks,
          references,
        };
      }, doc => verifyPayment(doc, invoice!, planPayment, sale.currency), async () => { await currentInvoice(remaining); });
      remaining -= planPayment.cents;
    }
    await currentInvoice(0);
    db.prepare("UPDATE sale_attempts SET state = 'submitted' WHERE origin = ? AND operator = ? AND key = ? AND state = 'pending'")
      .run(...identity);
    return { document: invoiceName };
  } catch (error) {
    const reason = error instanceof Failure ? error.message : "Резултатът от ERPNext е неясен. Проверете опита със същия ключ.";
    const attempt = db.prepare("SELECT state, holds_register FROM sale_attempts WHERE origin = ? AND operator = ? AND key = ?")
      .get(...identity);
    const rejected = attempt?.state === "rejected";
    const invoiceName = invoice?.name ?? read("invoice").document;
    return rejected ? { error: reason, state: "rejected" }
      : { error: invoiceName ? `Фактура ${invoiceName}. ${reason}` : reason,
        state: attempt?.holds_register === 0 ? "review" : "unknown" };
  }
}

export async function postSale(...args: Parameters<typeof processSale>): Promise<SaleResult> {
  const result = await processSale(...args);
  if ("lines" in result) throw new Error("Expected a posting result");
  return result;
}

export async function prepareSaleQuote(...args: Parameters<typeof processSale>): Promise<SaleQuote | Extract<SaleResult, { error: string }>> {
  const [db, identity, session, sale, plan, marker, csrf] = args;
  const result = await processSale(db, identity, session, sale, plan, marker, csrf, true);
  if ("document" in result) throw new Error("Expected a quotation result");
  return result;
}
