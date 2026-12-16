import "server-only";

import { createHash } from "node:crypto";
import { CARD_TRANSACTION, parseSaleRequest, type SaleQuote, type SaleRecovery, type SaleRequest, type SaleResult } from "@/lib/pos/sales";
import { erpOrigin, Failure } from "./erp";
import { invoiceTaxSignature, InvoiceSaleMismatch, prepareNativeSale, SalePricesChanged, salesDeskContext, salesErp, verifyInvoice, type Invoice } from "./sales-native";
import { postSale, postingPlan, prepareSaleQuote, registerPosting, type PostingPlan } from "./sales-posting";
import { LEGACY_SALE, salesRegistry, type SaleRecord } from "./sales-registry";
import type { Session } from "./session";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const unknown = (error: string): SaleResult => ({ error, state: "unknown" });

export function salesOrigin() {
  if (process.env.NODE_ENV === "production" &&
      !process.env.ERPNEXT_BASE_URL?.startsWith("https://"))
    throw new Failure(503, "За запис на продажби задайте HTTPS ERP адрес в ERPNEXT_BASE_URL.");
  try {
    return erpOrigin();
  } catch {
    throw new Failure(503, "Проверете ERPNEXT_BASE_URL. Използвайте точния ERPNext origin.");
  }
}

async function verifyOperator(session: Session) {
  const user = await salesErp(session).read<string>("frappe.auth.get_logged_user", {}, "проверка на оператора");
  if (user !== session.user || user === "Guest") throw new Failure(401, "ERPNext сесията на оператора е изтекла.");
}

function terminalContext(profile: string): string | undefined {
  try {
    const mapping = JSON.parse(process.env.NOTA_CARD_TERMINALS || "{}");
    const context = Object.hasOwn(mapping, profile) ? mapping[profile] : undefined;
    return typeof context === "string" && /^[A-Z0-9._-]+\/[A-Z0-9._-]+\/[A-Z0-9._-]+$/.test(context)
      ? context : undefined;
  } catch {
    return undefined;
  }
}

export async function readPendingSale(session: Session): Promise<SaleRecovery> {
  if (!session.selected) return { pending: null };
  const origin = salesOrigin();
  // A disabled live-sales flag must not prevent reading a previously recorded payment.
  await verifyOperator(session);
  const db = salesRegistry();
  try {
    const row = db.prepare(`SELECT operator, key, holds_register FROM sale_attempts
      WHERE origin = ? AND profile = ? AND state = 'pending' AND (holds_register = 1 OR operator = ?)
      ORDER BY holds_register DESC, rowid DESC LIMIT 1`)
      .get(origin, session.selected, session.user) as { operator: string; key: string; holds_register: number } | undefined;
    if (!row) {
      const completed = db.prepare(`SELECT a.key, a.document
        FROM sale_attempts a JOIN sale_posting p USING (origin, operator, key)
        WHERE a.origin = ? AND a.operator = ? AND a.profile = ? AND a.state = 'submitted'
          AND a.document IS NOT NULL AND json_extract(p.plan, '$.phase') = 'payment'
          AND json_extract(p.plan, '$.acknowledged') IS NULL ORDER BY a.rowid DESC LIMIT 1`)
        .get(origin, session.user, session.selected) as { key: string; document: string } | undefined;
      return { pending: null, completed };
    }
    if (row.operator !== session.user)
      return { pending: null, blocked: "Касата има висящ опит на друг оператор. Свържете се с администратор." };
    const plan = postingPlan(db, [origin, session.user, row.key]);
    const request = plan?.request ?? (plan && recoverPreviousRequest(plan, session.selected, row.key));
    if (!request)
      return { pending: null, blocked: "Старият висящ опит изисква административно сверяване или оригиналната заявка." };
    return { pending: request, review: row.holds_register === 0, ...(plan?.phase === "quote" && { awaitingPayment: true, quote: plan.quote }) };
  } finally {
    db.close();
  }
}

export async function acknowledgeSale(session: Session, key: string) {
  const origin = salesOrigin();
  await verifyOperator(session);
  const db = salesRegistry();
  try {
    db.prepare(`UPDATE sale_posting SET plan = json_set(plan, '$.acknowledged', 1)
      WHERE origin = ? AND operator = ? AND key = ? AND EXISTS (
        SELECT 1 FROM sale_attempts a WHERE a.origin = sale_posting.origin AND a.operator = sale_posting.operator
          AND a.key = sale_posting.key AND a.profile = ? AND a.state = 'submitted'
      )`).run(origin, session.user, key, session.selected ?? "");
  } finally {
    db.close();
  }
}

export async function processCheckout(session: Session, sale: SaleRequest, action: "quote" | "submit" | "status" | "abandon"): Promise<SaleResult | SaleQuote> {
  const checkOnly = action === "status";
  if (process.env.NOTA_ENABLE_LIVE_SALES !== "true")
    throw new Failure(403, "Записът на реални продажби е изключен в Nota POS.");
  const origin = salesOrigin();
  if (origin !== process.env.NOTA_LIVE_SALES_ERP_ORIGIN)
    throw new Failure(403, "Текущият ERPNext адрес не съвпада с разрешения адрес за реални продажби.");
  if (session.selected !== sale.profile)
    throw new Failure(409, "POS профилът е променен. Заредете касата отново.");

  const db = salesRegistry();
  const identity = [origin, session.user, sale.key] as const;
  const fingerprint = hash(JSON.stringify(sale));
  const markerForShift = (shift: string) => `Nota POS ${hash(JSON.stringify(identity))} · Shift ${shift}` +
    (sale.payment.method === "cash" ? "" : ` · Card authorization ${sale.payment.cardReference}`);
  const erp = salesErp(session);
  const read = () => db.prepare(`
    SELECT fingerprint, doctype, document, state, holds_register FROM sale_attempts WHERE origin = ? AND operator = ? AND key = ?
  `).get(...identity) as SaleRecord | undefined;
  const update = (state: SaleRecord["state"], document: string | null) => db.prepare(`
    UPDATE sale_attempts SET state = ?, document = ? WHERE origin = ? AND operator = ? AND key = ? AND state = 'pending'
  `).run(state, document, ...identity);

  async function reconcile(record: SaleRecord): Promise<SaleResult> {
    if (record.fingerprint !== fingerprint)
      return unknown("Ключът вече е свързан с различна заявка. Сверете опита с администратора.");
    if (record.state === "rejected")
      return { error: record.doctype === LEGACY_SALE
        ? "Администратор потвърди, че старият опит няма документ. Количката е запазена."
        : ((db.prepare(`
              SELECT reason FROM sale_resolution_audit
              WHERE origin = ? AND operator = ? AND key = ?
              ORDER BY id DESC LIMIT 1
            `).get(...identity) as { reason: string } | undefined)?.reason ??
            "Този опит е приключен без потвърдена продажба."), state: "rejected" };
    if (record.doctype === LEGACY_SALE) {
      if (record.state === "submitted" && record.document) return { document: record.document };
      return unknown(record.document
        ? `Старият опит е свързан с документ ${record.document}. Проверете го в ERPNext.`
        : "Старият опит изисква сверяване в ERPNext. Само администратор може да го освободи, след като потвърди, че няма документ.");
    }
    try {
      const storedShift = db.prepare(`
        SELECT opening_entry FROM sale_opening_entries WHERE origin = ? AND operator = ? AND key = ?
      `).get(...identity) as { opening_entry: string } | undefined;
      const marker = markerForShift(storedShift?.opening_entry ?? sale.shift);
      const names = record.document ? [{ name: record.document }] : await erp.read<{ name: string }[]>(
        "frappe.client.get_list", {
          doctype: record.doctype, fields: '["name"]', limit_page_length: "2",
          filters: JSON.stringify({ remarks: marker, owner: session.user, pos_profile: sale.profile }),
        }, "справка по ключа за продажба", sale.key);
      if (!names.length)
        return unknown("ERPNext не върна документ за ключа. Това не потвърждава отказ. Касата остава блокирана до сверяване.");
      if (names.length > 1)
        return unknown("ERPNext върна повече от един документ за ключа. Касата остава блокирана до сверяване.");
      const doc = await erp.get<Invoice>(record.doctype, names[0].name, sale.key);
      if (doc.name !== names[0].name || doc.doctype !== record.doctype)
        return unknown("ERPNext върна различен документ. Сверете записа с администратора.");
      verifyInvoice(doc, session, sale, marker);
      if (doc.docstatus === 1) {
        update("submitted", doc.name);
        return { document: doc.name };
      }
      if (doc.docstatus === 2) {
        return unknown(`Старият документ ${doc.name} е анулиран в ERPNext. Нужна е администраторска проверка.`);
      }
      return unknown(`Документът ${doc.name} е чернова. Проверете го в ERPNext. Нов документ няма да бъде създаден.`);
    } catch (error) {
      return unknown(error instanceof Failure ? error.message : "Справката в ERPNext не е достъпна. Опитайте проверката отново.");
    }
  }

  function assertBasketAvailable() {
    const parked = db.prepare(`SELECT p.plan FROM sale_attempts a JOIN sale_posting p USING (origin, operator, key)
      WHERE a.origin = ? AND a.profile = ? AND a.state = 'pending' AND a.holds_register = 0`).all(origin, sale.profile);
    if (parked.some(row => {
      const parkedPlan = JSON.parse(String(row.plan)) as PostingPlan;
      return parkedPlan.request && basketContents(parkedPlan.request) === basketContents(sale);
    })) throw new Failure(409, "Сходна количка има записано плащане за сверяване. Продължете оригиналния опит.");
  }

  try {
    const previous = read();
    if (previous) {
      const plan = postingPlan(db, identity);
      if (previous.state === "rejected") {
        if (plan?.phase === "quote") return { error: "Черновата е освободена.", state: "rejected" } as const;
        return await reconcile(previous);
      }
      if (plan?.request) {
        await verifyOperator(session);
        const marker = String(plan.invoice.remarks);
        const csrf = () => salesDeskContext(session.sid).then(context => context.csrf);
        if (plan.phase === "payment") {
          if (action !== "status" && (action !== "submit" || fingerprint !== previous.fingerprint))
            return unknown("Има записано плащане. Използвайте проверка на същия опит.");
          if (previous.state === "submitted" && previous.document) return { document: previous.document };
          if (previous.holds_register === 0) {
            const draft = db.prepare(`SELECT document FROM sale_posting_steps WHERE origin = ? AND operator = ? AND key = ? AND step = 'invoice'`)
              .get(...identity)?.document;
            if (typeof draft !== "string") return unknown("Липсва номер на ERPNext черновата.");
            const invoice = await erp.get<Invoice>("Sales Invoice", draft, sale.key);
            if (![0, 1].includes(invoice.docstatus))
              return { error: `Фактура ${draft} изисква административно сверяване. Плащането е запазено.`, state: "review" };
            try {
              verifyInvoice(invoice, session, plan.request, marker, plan.expected);
              if (plan.taxSignature !== undefined && invoiceTaxSignature(invoice) !== plan.taxSignature)
                throw new InvoiceSaleMismatch(409, "Данъчната разбивка все още се различава.");
            } catch (error) {
              if (!(error instanceof Failure)) throw error;
              return { error: `Фактура ${draft}. ${error.message} Плащането е запазено за сверяване.`, state: "review" };
            }
            const resumed = db.prepare(`UPDATE OR IGNORE sale_attempts SET holds_register = 1
              WHERE origin = ? AND operator = ? AND key = ? AND state = 'pending' AND holds_register = 0`).run(...identity);
            if (!resumed.changes && read()?.holds_register === 0)
              return { error: "Касата обработва друга продажба. Проверете отново след приключването ѝ.", state: "review" };
          }
          return await postSale(db, identity, session, plan.request, plan, marker, csrf);
        }
        if (plan.phase === "quote") {
          if (action === "abandon") {
            const step = db.prepare(`SELECT state, document FROM sale_posting_steps WHERE origin = ? AND operator = ? AND key = ?
              AND step = 'invoice'`).get(...identity);
            if (step?.state === "draft" && typeof step.document === "string") {
              const draft = await erp.get<Invoice>("Sales Invoice", step.document, sale.key);
              if (draft.name !== step.document || draft.docstatus !== 0 || draft.owner !== session.user || draft.remarks !== marker)
                return unknown("ERPNext документът е променен. Проверете го с администратор.");
            }
            const released = db.prepare(`UPDATE sale_attempts SET state = 'rejected'
              WHERE origin = ? AND operator = ? AND key = ? AND state = 'pending'
                AND EXISTS (SELECT 1 FROM sale_posting WHERE origin = ? AND operator = ? AND key = ?
                  AND json_extract(plan, '$.phase') = 'quote')
                AND EXISTS (SELECT 1 FROM sale_posting_steps WHERE origin = ? AND operator = ? AND key = ?
                  AND step = 'invoice' AND state IN ('ready','draft') AND state = ? AND document IS ?)`)
              .run(...identity, ...identity, ...identity, step?.state ?? "", step?.document ?? null);
            return released.changes ? { error: "Плащането е отказано. Количката е запазена.", state: "rejected" } as const
              : unknown("Състоянието на опита е променено. Проверете отново.");
          }
          if (action !== "submit" && plan.quote) return plan.quote;
          if (action !== "submit")
            return await prepareSaleQuote(db, identity, session, plan.request, plan, marker, csrf);
          const quote = plan.quote;
          if (!quote || sale.shift !== plan.shift || sale.currency !== plan.request.currency ||
              sale.totalCents !== quote.totalCents || JSON.stringify(sale.lines) !== JSON.stringify(quote.lines))
            throw new Failure(409, "Потвърдете актуалната сума от ERPNext.");
          const cash = sale.payment.method === "cash" ? sale.totalCents : sale.payment.receivedCents;
          const card = sale.totalCents - cash;
          const transaction = sale.payment.method === "cash" ? null : CARD_TRANSACTION.exec(sale.payment.cardReference);
          const terminal = card ? plan.cardTerminal : undefined;
          if (card && (!terminal || !transaction || !validBusinessDate(transaction[1])))
            throw new Failure(422, "Настройте NOTA_CARD_TERMINALS и въведете дата и 12-цифрен RRN от терминала.");
          const payments = plan.payments.flatMap(option => {
            const amount = option.method === "cash" ? cash : card;
            return amount ? [{ ...option, cents: amount,
              ...(option.method === "card" && sale.payment.method !== "cash" && { reference: sale.payment.cardReference }) }] : [];
          });
          if (payments.length !== Number(cash > 0) + Number(card > 0))
            throw new Failure(422, "POS профилът няма активна сметка за избраното плащане.");
          const confirmed = { ...plan, request: sale, phase: "payment" as const, payments };
          db.exec("BEGIN IMMEDIATE");
          try {
            const claimed = db.prepare(`UPDATE sale_posting SET plan = ? WHERE origin = ? AND operator = ? AND key = ?
              AND json_extract(plan, '$.phase') = 'quote' AND json_extract(plan, '$.quote') = ?
              AND EXISTS (SELECT 1 FROM sale_attempts WHERE origin = ? AND operator = ? AND key = ? AND state = 'pending')`)
              .run(JSON.stringify(confirmed), ...identity, JSON.stringify(quote), ...identity);
            if (!claimed.changes) throw new Failure(409, "Опитът вече се обработва. Проверете състоянието му.");
            if (terminal && transaction && !db.prepare(`INSERT INTO sale_card_claims VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT DO NOTHING`).run(origin, terminal, transaction[1], transaction[2], session.user, sale.key).changes)
              throw new Failure(409, "Тази картова транзакция вече е свързана с продажба. Проверете оригиналния опит.");
            db.prepare("UPDATE sale_attempts SET fingerprint = ? WHERE origin = ? AND operator = ? AND key = ?")
              .run(fingerprint, ...identity);
            db.exec("COMMIT");
          } catch (error) {
            db.exec("ROLLBACK");
            throw error;
          }
          return await postSale(db, identity, session, sale, confirmed, marker, csrf);
        }
      }
      if (!checkOnly && action !== "submit")
        return unknown("Старият опит може да се продължи само чрез сверяване.");
      if (previous.fingerprint !== fingerprint) {
        const restored = checkOnly && plan && recoverPreviousRequest(plan, sale.profile, sale.key);
        if (!restored || JSON.stringify(restored) !== JSON.stringify(sale)) return await reconcile(previous);
      }
      if (plan) {
        await verifyOperator(session);
        let token: string | undefined;
        return await postSale(db, identity, session, sale, plan, typeof plan.invoice.remarks === "string" ? plan.invoice.remarks : markerForShift(plan.shift), async () =>
          token ??= (await salesDeskContext(session.sid)).csrf);
      }
      return await reconcile(previous);
    }
    if (checkOnly || action === "abandon")
      return unknown("Няма регистриран опит с този ключ. Сверете плащането преди нов запис.");
    if (action !== "quote")
      throw new Failure(409, "Изчислете крайната сума в ERPNext преди плащане.");
    const blocked = db.prepare("SELECT 1 FROM sale_attempts WHERE origin = ? AND profile = ? AND state = 'pending' AND holds_register = 1")
      .get(origin, sale.profile);
    if (blocked) throw new Failure(409, "Касата има непотвърдена продажба. Сверете предишния опит преди нов запис.");

    assertBasketAvailable();
    if (!session.shift || session.shift !== sale.shift)
      throw new Failure(409, "Локалната смяна на касата е променена. Заредете касата отново.");
    const marker = markerForShift(sale.shift);
    const prepared = await prepareNativeSale(session, sale, marker, true).catch(error => {
      if (error instanceof SalePricesChanged) return error;
      throw error;
    });
    if (prepared instanceof SalePricesChanged)
      return { error: prepared.message, priceUpdates: prepared.updates, state: "rejected" };
    const plan = { shift: sale.shift, request: sale, phase: "quote" as const, cardTerminal: terminalContext(sale.profile), invoice: prepared.doc, expected: prepared.expected, payments: prepared.payments };
    db.exec("BEGIN IMMEDIATE");
    let claimed: boolean;
    try {
      assertBasketAvailable();
      claimed = Boolean(db.prepare(`
        INSERT INTO sale_attempts (origin, operator, key, profile, fingerprint, doctype, state)
        VALUES (?, ?, ?, ?, ?, 'Sales Invoice', 'pending') ON CONFLICT DO NOTHING
      `).run(...identity, sale.profile, fingerprint).changes);
      if (claimed) registerPosting(db, identity, plan);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    if (!claimed) return unknown("Касата вече обработва продажба. Проверете висящия опит.");
    return await prepareSaleQuote(db, identity, session, sale, plan, marker, async () => prepared.csrf);
  } finally {
    db.close();
  }
}

function validBusinessDate(value: string) {
  const date = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// Earlier versions stored the invoice and net tenders. Use them for reconciliation
// without inferring a different invoice or changing the original review record.
function recoverPreviousRequest(plan: PostingPlan, profile: string, key: string) {
  const { invoice, payments } = plan;
  if (!Array.isArray(invoice.items)) return null;
  const cash = payments.find(payment => payment.method === "cash")?.cents ?? 0;
  const card = payments.find(payment => payment.method === "card");
  return parseSaleRequest({
    key, profile, shift: plan.shift, currency: invoice.currency, totalCents: cash + (card?.cents ?? 0),
    payment: card
      ? { method: cash ? "mixed" : "card", receivedCents: cash, cardReference: card.reference }
      : { method: "cash", receivedCents: cash },
    lines: invoice.items.map(row => ({
      code: row.item_code, unit: row.uom, quantityMilli: Math.round(row.qty * 1000),
      priceCents: Math.round(row.rate * 100),
    })),
  }, true);
}

function basketContents(sale: SaleRequest) {
  return sale.lines.map(line => JSON.stringify([line.code, line.unit, line.quantityMilli])).sort().join("\n");
}
