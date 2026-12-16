import "server-only";

import type { HistoryDetail, HistoryFilters, HistoryPage, HistoryPayment, HistorySale } from "@/lib/pos/sales-history";
import { expired, Failure } from "./erp";
import { cents, salesErp } from "./sales-native";
import type { Session } from "./session";

type InvoiceRow = {
  name: string; owner: string; remarks: string; posting_date: string; posting_time?: string; creation: string;
  currency: string; grand_total: number; rounded_total?: number; outstanding_amount: number; docstatus: number;
};
type PaymentReference = { parent: string; reference_name: string; allocated_amount: number };
type PaymentRow = {
  name: string; docstatus: number; payment_type: string; mode_of_payment?: string; remarks?: string;
  paid_from_account_currency?: string;
};
type ItemRow = { item_code: string; item_name?: string; qty: number; uom: string; rate: number; amount: number };
type Erp = ReturnType<typeof salesErp>;
type Filter = [string, string, string | string[]];

const marker = /^Nota POS [0-9a-f]{64} · Shift /;
const pageSize = 15;
const invoiceFields = ["name", "owner", "remarks", "posting_date", "posting_time", "creation", "currency",
  "grand_total", "rounded_total", "outstanding_amount", "docstatus"];

async function authenticatedErp(session: Session) {
  const erp = salesErp(session);
  const operator = await erp.read<string>("frappe.auth.get_logged_user", {}, "проверка на оператора");
  if (!operator || operator === "Guest" || operator !== session.user) throw expired();
  return erp;
}

function fromRegister(row: InvoiceRow, operator: string) {
  return row.owner === operator && marker.test(row.remarks) &&
    typeof row.name === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.posting_date) && /^[A-Z]{3}$/.test(row.currency) &&
    typeof row.grand_total === "number" && Number.isFinite(row.grand_total) &&
    [0, 1, 2].includes(row.docstatus);
}

function invoiceList(erp: Erp, operator: string, filters: Filter[], offset: number, limit: number) {
  return erp.read<InvoiceRow[]>("frappe.client.get_list", {
    doctype: "Sales Invoice",
    fields: JSON.stringify(invoiceFields),
    filters: JSON.stringify([["owner", "=", operator], ["remarks", "like", "Nota POS %"], ...filters]),
    order_by: "posting_date desc, posting_time desc, name desc",
    limit_start: String(offset), limit_page_length: String(limit),
  }, "четене на историята от Sales Invoice");
}

async function paymentBreakdown(erp: Erp, invoices: InvoiceRow[]) {
  const result = new Map<string, HistoryPayment[]>();
  if (!invoices.length) return result;
  const invoiceNames = new Set(invoices.map(row => row.name));
  const references = await erp.read<PaymentReference[]>("frappe.client.get_list", {
    doctype: "Payment Entry Reference", parent: "Payment Entry",
    fields: '["parent","reference_name","allocated_amount"]',
    filters: JSON.stringify([
      ["parenttype", "=", "Payment Entry"], ["reference_doctype", "=", "Sales Invoice"],
      ["reference_name", "in", [...invoiceNames]],
    ]),
    limit_page_length: "0",
  }, "четене на връзките към Payment Entry");
  const allocations = new Map<string, Map<string, number>>();
  for (const row of references) {
    if (!invoiceNames.has(row.reference_name) || !row.parent || !Number.isFinite(row.allocated_amount) || row.allocated_amount <= 0) continue;
    const byPayment = allocations.get(row.reference_name) ?? new Map<string, number>();
    byPayment.set(row.parent, (byPayment.get(row.parent) ?? 0) + cents(row.allocated_amount));
    allocations.set(row.reference_name, byPayment);
  }
  const names = [...new Set([...allocations.values()].flatMap(rows => [...rows.keys()]))];
  if (!names.length) return result;

  const documents: PaymentRow[] = [];
  for (let index = 0; index < names.length; index += 100) {
    const batch = names.slice(index, index + 100);
    const rows = await erp.read<PaymentRow[]>("frappe.client.get_list", {
      doctype: "Payment Entry",
      fields: '["name","docstatus","payment_type","mode_of_payment","remarks","paid_from_account_currency"]',
      filters: JSON.stringify([["name", "in", batch], ["payment_type", "=", "Receive"]]),
      limit_page_length: "0",
    }, "четене на Payment Entry");
    documents.push(...rows.filter(row => batch.includes(row.name) && row.payment_type === "Receive"));
  }
  const modes = [...new Set(documents.flatMap(row => row.mode_of_payment ? [row.mode_of_payment] : []))];
  const modeTypes = modes.length ? await erp.read<{ name: string; type: string }[]>("frappe.client.get_list", {
    doctype: "Mode of Payment", fields: '["name","type"]',
    filters: JSON.stringify([["name", "in", modes]]), limit_page_length: "0",
  }, "четене на начините на плащане") : [];
  const types = new Map(modeTypes.map(row => [row.name, row.type]));
  const payments = new Map(documents.map(row => [row.name, row]));
  for (const [invoice, rows] of allocations) {
    result.set(invoice, [...rows].flatMap(([name, amountCents]): HistoryPayment[] => {
      const row = payments.get(name);
      const currency = row?.paid_from_account_currency;
      if (!row || ![0, 1, 2].includes(row.docstatus) || !currency || !/^[A-Z]{3}$/.test(currency)) return [];
      const label = row.mode_of_payment ?? "";
      const kind = types.get(label);
      const method = kind === "Cash" || (marker.test(row.remarks ?? "") && row.remarks?.endsWith(" · cash")) ? "cash"
        : (label && label === process.env.NOTA_CARD_MODE_OF_PAYMENT) ||
          (marker.test(row.remarks ?? "") && row.remarks?.endsWith(" · card")) ? "card" : null;
      return [{
        document: name, label, method, amountCents, currency,
        status: row.docstatus === 1 ? "submitted" : row.docstatus === 2 ? "cancelled" : "draft",
      }];
    }));
  }
  return result;
}

function summary(invoice: InvoiceRow, payments: HistoryPayment[]): HistorySale {
  const totalCents = cents(invoice.rounded_total || invoice.grand_total);
  const outstandingCents = Number.isFinite(invoice.outstanding_amount) ? cents(invoice.outstanding_amount) : totalCents;
  const submitted = payments.filter(row => row.status === "submitted");
  const cash = submitted.some(row => row.method === "cash");
  const card = submitted.some(row => row.method === "card");
  return {
    document: invoice.name, date: invoice.posting_date,
    time: (invoice.posting_time || invoice.creation?.slice(11, 19) || "").slice(0, 8),
    currency: invoice.currency, totalCents, outstandingCents,
    method: cash && card ? "mixed" : cash ? "cash" : card ? "card" : null,
    status: invoice.docstatus === 0 ? "draft" : invoice.docstatus === 2 ? "cancelled" :
      outstandingCents <= 0 ? "paid" : outstandingCents < totalCents ? "partial" : "unpaid",
  };
}

export async function listSalesHistory(session: Session, filters: HistoryFilters): Promise<HistoryPage> {
  const erp = await authenticatedErp(session);
  const criteria: Filter[] = [];
  if (filters.q) criteria.push(["name", "like", "%" + filters.q + "%"]);
  if (filters.from) criteria.push(["posting_date", ">=", filters.from]);
  if (filters.to) criteria.push(["posting_date", "<=", filters.to]);

  const sales: HistorySale[] = [];
  let offset = filters.offset;
  for (let scan = 0; scan < 3; scan++) {
    const rows = await invoiceList(erp, session.user, criteria, offset, pageSize + 1);
    const batch = rows.slice(0, pageSize).filter(row => fromRegister(row, session.user));
    const payments = await paymentBreakdown(erp, batch);
    for (const [index, row] of rows.slice(0, pageSize).entries()) {
      offset++;
      if (!fromRegister(row, session.user)) continue;
      const sale = summary(row, payments.get(row.name) ?? []);
      if (!filters.method || sale.method === filters.method) sales.push(sale);
      if (sales.length === pageSize) return { sales, nextOffset: index + 1 < rows.length ? offset : null };
    }
    if (rows.length <= pageSize) return { sales, nextOffset: null };
  }
  return { sales, nextOffset: offset };
}

export async function readSalesHistoryDetail(session: Session, name: string): Promise<HistoryDetail> {
  const erp = await authenticatedErp(session);
  const [listed] = await invoiceList(erp, session.user, [["name", "=", name]], 0, 1);
  if (!listed || listed.name !== name || !fromRegister(listed, session.user))
    throw new Failure(404, "Продажбата не е намерена.");
  const invoice = await erp.get<InvoiceRow & { items?: ItemRow[] }>("Sales Invoice", name);
  if (invoice.name !== name || !fromRegister(invoice, session.user))
    throw new Failure(404, "Продажбата не е намерена.");
  if (!Array.isArray(invoice.items) || invoice.items.some(row =>
    !row.item_code || !row.uom || ![row.qty, row.rate, row.amount].every(Number.isFinite)))
    throw new Failure(403, "ERPNext не предостави достъп до пълните редове на фактурата.");
  const payments = (await paymentBreakdown(erp, [invoice])).get(name) ?? [];
  return {
    ...summary(invoice, payments), payments,
    items: invoice.items.map(row => ({
      name: row.item_name || row.item_code, code: row.item_code, quantity: row.qty, unit: row.uom,
      rateCents: cents(row.rate), amountCents: cents(row.amount),
    })),
  };
}
