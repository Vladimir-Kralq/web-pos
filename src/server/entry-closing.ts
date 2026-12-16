import "server-only";
import { decimal, minor } from "@/lib/pos/decimal";
import { type Till, money } from "@/lib/terminal";
import { deskCsrf, erpRejection, ErpRejection, expired, Failure, message, request } from "./erp";
import type { Session } from "./session";

// Standard closing of a POS Opening Entry through the documents themselves.
// The shift's invoices are read directly with the same conditions as ERPNext's
// pos_closing_entry.get_invoices (v16.50.0 build_invoice_query, get_payments and
// get_taxes), so the application never reads POS Settings. The POS Closing Entry
// is then inserted and submitted, and ERPNext runs all of its own validation.
const closingType = "POS Closing Entry";
type Amount = string | number;
type Opening = {
  name: string; user: string; pos_profile: string; company: string;
  status: string; docstatus: number; period_start_date: string;
  pos_closing_entry?: string;
  balance_details: { mode_of_payment: string; opening_amount: Amount }[];
};
type Invoice = {
  doctype: string; name: string; posting_date: string; customer: string;
  grand_total: Amount; net_total: Amount; total_qty: Amount;
  total_taxes_and_charges: Amount; is_return?: number; return_against?: string;
};
export type EntryData = {
  invoices: Invoice[];
  payments: { mode_of_payment: string; amount: Amount }[];
  taxes: { account_head: string; tax_amount: Amount }[];
};
type Closing = { name: string; docstatus: number; pos_opening_entry: string; user: string; pos_profile: string };

const incomplete = () => new Failure(503, "Данните за смяната са непълни или несъвместими.");
export const POS_INVOICES_IN_SHIFT = "Смяната съдържа POS Invoice документи. Приключете я в ERPNext.";
const changed = () => new Failure(409, "Смяната е променена или вече е приключена.");
async function get<T>(sid: string, doctype: string, name: string) {
  return message<T>(await request("frappe.client.get", { sid, params: { doctype, name } }));
}
export async function serverNow(sid: string) {
  const zone = await message<{ time_zone: string }>(await request("frappe.client.get_time_zone", { sid, params: {} }));
  if (!zone.time_zone) throw new Failure(503, "Часовата зона на касата изисква проверка.");
  return new Intl.DateTimeFormat("sv-SE", { timeZone: zone.time_zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(new Date());
}
export async function entryOpening(s: Session, till: Till): Promise<Opening> {
  if (!till.shift) throw changed();
  const doc = await get<Opening>(s.sid, "POS Opening Entry", till.shift.id);
  if (doc.name !== till.shift.id || doc.user !== s.user || doc.pos_profile !== till.name || doc.docstatus !== 1 || doc.status !== "Open" || doc.pos_closing_entry) throw changed();
  if (!doc.company || !doc.period_start_date || !Array.isArray(doc.balance_details)) throw incomplete();
  return doc;
}
type SourceInvoice = Omit<Invoice, "doctype"> & {
  owner: string; docstatus: number; is_pos: number; is_created_using_pos?: number; pos_profile: string;
  posting_time?: string; pos_closing_entry?: string | null; consolidated_invoice?: string | null;
  change_amount?: Amount | null; account_for_change_amount?: string | null;
  payments?: { mode_of_payment: string; account?: string | null; amount: Amount }[];
  taxes?: { account_head: string; tax_amount_after_discount_amount?: Amount | null }[];
};
// "9:05:01.123456" -> "09:05:01"; null when the time is missing or malformed.
function clock(time = "") {
  const [hours = "", minutes = "", seconds = ""] = time.split(":");
  return /^\d{1,2}$/.test(hours) && /^\d{2}$/.test(minutes) && /^\d{2}/.test(seconds)
    ? hours.padStart(2, "0") + ":" + minutes + ":" + seconds.slice(0, 2) : null;
}
// build_invoice_query: the operator's submitted POS invoices on this profile and in
// this period that no closing has taken yet. Each full document is read with the
// operator's permissions and checked again, so nothing is inferred from a list.
async function sourceInvoices(sid: string, doctype: "Sales Invoice" | "POS Invoice", doc: Pick<Opening, "period_start_date" | "pos_profile" | "user">, end: string) {
  const start = doc.period_start_date.slice(0, 19);
  const open = doctype === "Sales Invoice" ? "pos_closing_entry" : "consolidated_invoice";
  const filters = [["owner", "=", doc.user], ["docstatus", "=", 1], ["is_pos", "=", 1], ["pos_profile", "=", doc.pos_profile],
    ["posting_date", ">=", start.slice(0, 10)], ["posting_date", "<=", end.slice(0, 10)], [open, "is", "not set"],
    ...(doctype === "Sales Invoice" ? [["is_created_using_pos", "=", 1]] : [])];
  const found: SourceInvoice[] = [];
  for (let offset = 0; ; offset += 100) {
    const rows = await message<{ name: string }[]>(await request("frappe.client.get_list", { sid, params: {
      doctype, filters: JSON.stringify(filters), fields: '["name"]', order_by: "posting_date asc, name asc",
      limit_start: String(offset), limit_page_length: "100",
    } }));
    for (let index = 0; index < rows.length; index += 8)
      found.push(...await Promise.all(rows.slice(index, index + 8).map(row => get<SourceInvoice>(sid, doctype, row.name))));
    if (rows.length < 100) break;
  }
  return found.filter(invoice => {
    const time = clock(invoice.posting_time);
    if (!time || !(open in invoice) || !Array.isArray(invoice.payments) || !Array.isArray(invoice.taxes) ||
        [invoice.grand_total, invoice.net_total, invoice.total_qty, invoice.total_taxes_and_charges].some(v => v === undefined || v === null)) throw incomplete();
    const stamp = invoice.posting_date + " " + time;
    return invoice.owner === doc.user && invoice.docstatus === 1 && Number(invoice.is_pos) === 1 && invoice.pos_profile === doc.pos_profile &&
      !invoice[open] && (doctype === "POS Invoice" || Number(invoice.is_created_using_pos) === 1) && stamp >= start && stamp <= end;
  }).map(invoice => ({ ...invoice, doctype }));
}
// get_payments: totals per payment method, less the change given from each method's account.
function sessionPayments(invoices: SourceInvoice[], precision: number) {
  const modes = new Map<string, { account: string; amount: bigint }>();
  const change = new Map<string, bigint>();
  for (const invoice of invoices) {
    for (const payment of invoice.payments!) {
      if (!payment.mode_of_payment || payment.amount === undefined || payment.amount === null) throw incomplete();
      const row = modes.get(payment.mode_of_payment) ?? { account: payment.account ?? "", amount: BigInt(0) };
      row.amount += minor(payment.amount, precision);
      modes.set(payment.mode_of_payment, row);
    }
    const account = invoice.account_for_change_amount ?? "";
    change.set(account, (change.get(account) ?? BigInt(0)) + minor(invoice.change_amount ?? 0, precision));
  }
  return [...modes].map(([mode_of_payment, row]) => ({ mode_of_payment, amount: decimal(row.amount - (change.get(row.account) ?? BigInt(0)), precision) }));
}
// get_taxes: tax after discount, summed per account.
function sessionTaxes(invoices: SourceInvoice[], precision: number) {
  const accounts = new Map<string, bigint>();
  for (const invoice of invoices) for (const tax of invoice.taxes!) {
    if (!tax.account_head || tax.tax_amount_after_discount_amount === undefined || tax.tax_amount_after_discount_amount === null) throw incomplete();
    accounts.set(tax.account_head, (accounts.get(tax.account_head) ?? BigInt(0)) + minor(tax.tax_amount_after_discount_amount, precision));
  }
  return [...accounts].map(([account_head, amount]) => ({ account_head, tax_amount: decimal(amount, precision) }));
}
// The shift's invoices, payments and taxes. POS Invoices are listed as well, so they
// are never silently left out; whether ERPNext accepts them is set in POS Settings.
export async function shiftInvoices(sid: string, doc: Pick<Opening, "period_start_date" | "pos_profile" | "user">, end: string, precision: number): Promise<EntryData> {
  const invoices = [...await sourceInvoices(sid, "Sales Invoice", doc, end), ...await sourceInvoices(sid, "POS Invoice", doc, end)];
  return {
    invoices: invoices.map(i => ({ doctype: i.doctype, name: i.name, posting_date: i.posting_date, customer: i.customer, grand_total: i.grand_total,
      net_total: i.net_total, total_qty: i.total_qty, total_taxes_and_charges: i.total_taxes_and_charges, is_return: i.is_return, return_against: i.return_against })),
    payments: sessionPayments(invoices, precision),
    taxes: sessionTaxes(invoices, precision),
  };
}
// Read-only: can ERPNext load the POS Closing Entry form with all of its child tables?
// Returns ERPNext's own answer when it cannot. Does not read POS Settings.
export async function closingSupported(sid: string): Promise<ErpRejection | null> {
  const response = await request("frappe.desk.form.load.getdoctype", { sid, params: { doctype: closingType } });
  if (response.ok) return null;
  if (response.status === 401) throw expired();
  return erpRejection(response);
}
function reconciliation(doc: Opening, data: EntryData, precision: number) {
  const rows = new Map<string, { opening: bigint; expected: bigint }>();
  const add = (mode: string, opening: bigint, expected: bigint) => {
    const row = rows.get(mode) ?? { opening: BigInt(0), expected: BigInt(0) };
    rows.set(mode, { opening: row.opening + opening, expected: row.expected + expected });
  };
  for (const row of doc.balance_details) {
    if (!row.mode_of_payment) throw incomplete();
    const initial = minor(row.opening_amount, precision);
    add(row.mode_of_payment, initial, initial);
  }
  for (const p of data.payments) add(p.mode_of_payment, BigInt(0), minor(p.amount, precision));
  if (!rows.size) throw incomplete();
  return [...rows].map(([mode, row]) => ({ mode, opening: decimal(row.opening, precision), expected: decimal(row.expected, precision) }));
}
const sum = (values: Amount[], precision: number) =>
  decimal(values.reduce<bigint>((total, value) => total + minor(value, precision), BigInt(0)), precision);

export function entrySummary(till: Till, doc: Opening, end: string, data: EntryData) {
  const { precision } = till;
  const total = (returns: boolean) => sum(data.invoices.filter(i => Boolean(i.is_return) === returns).map(i => i.grand_total), precision);
  return { id: doc.name, started: doc.period_start_date, end, precision, rows: reconciliation(doc, data, precision),
    sales: total(false), returns: total(true), turnover: sum(data.invoices.map(i => i.grand_total), precision),
    count: data.invoices.length, register: till.name, status: doc.status, openingBalance: till.shift!.amount };
}
async function pendingClosing(sid: string, opening: string) {
  return (await message<unknown[]>(await request("frappe.client.get_list", { sid, params: {
    doctype: closingType, filters: JSON.stringify({ pos_opening_entry: opening, docstatus: ["!=", 2] }),
    fields: '["name"]', limit_page_length: "1",
  } }))).length > 0;
}
export async function entryClose(s: Session, till: Till, actual: Record<string, string>, confirmDiscrepancy: string, unresolved: () => Promise<boolean>) {
  const { precision } = till;
  const doc = await entryOpening(s, till);
  const end = await serverNow(s.sid);
  const data = await shiftInvoices(s.sid, doc, end, precision);
  // Whether ERPNext accepts POS Invoices depends on POS Settings, which is not read here.
  if (data.invoices.some(i => i.doctype === "POS Invoice")) throw new Failure(409, POS_INVOICES_IN_SHIFT);
  if (await unresolved() || await pendingClosing(s.sid, doc.name)) throw new Failure(409, "Има незавършени поръчки или вече заявено приключване.");
  const rows = reconciliation(doc, data, precision);
  if (Object.keys(actual).length !== rows.length) throw new Failure(400, "Проверете начините на плащане.");
  let different = false;
  const payments = rows.map(row => {
    const value = Object.hasOwn(actual, row.mode) ? money(actual[row.mode], precision) : null;
    if (value === null) throw new Failure(400, "Въведете валидна сума за всеки начин на плащане.");
    const difference = minor(value, precision) - minor(row.expected, precision);
    if (difference !== BigInt(0)) different = true;
    return { mode_of_payment: row.mode, opening_amount: row.opening, expected_amount: row.expected, closing_amount: value, difference: decimal(difference, precision) };
  });
  if (different && confirmDiscrepancy !== "yes") throw new Failure(400, "Потвърдете разликата в наличностите.");
  const references = (doctype: string, link: string) => data.invoices.filter(i => i.doctype === doctype).map(i => ({
    [link]: i.name, posting_date: i.posting_date, grand_total: i.grand_total, customer: i.customer,
    is_return: i.is_return, return_against: i.return_against,
  }));
  const closing = {
    doctype: closingType, pos_opening_entry: doc.name, pos_profile: doc.pos_profile, user: doc.user, company: doc.company,
    period_start_date: doc.period_start_date, period_end_date: end, posting_date: end.slice(0, 10), posting_time: end.slice(11),
    payment_reconciliation: payments,
    pos_invoices: references("POS Invoice", "pos_invoice"), sales_invoices: references("Sales Invoice", "sales_invoice"),
    taxes: data.taxes.map(t => ({ account_head: t.account_head, amount: t.tax_amount })),
    grand_total: sum(data.invoices.map(i => i.grand_total), precision),
    net_total: sum(data.invoices.map(i => i.net_total), precision),
    total_quantity: sum(data.invoices.map(i => i.total_qty), 9),
    total_taxes_and_charges: sum(data.invoices.map(i => i.total_taxes_and_charges), precision),
  };
  const user = await message<string>(await request("frappe.auth.get_logged_user", { sid: s.sid }));
  if (user !== s.user) throw new Failure(401, "Сесията е променена. Влезте отново.");
  s.upstreamCsrf = await deskCsrf(s.sid);
  // Recheck authoritative state immediately before the first write.
  await entryOpening(s, till);
  if (await unresolved() || await pendingClosing(s.sid, doc.name)) throw new Failure(409, "Състоянието е променено. Обновете данните.");
  // ERPNext's own rejection is reported as it is, apart from application errors.
  const write = async (method: string, body: object) => {
    const response = await request(method, { sid: s.sid, csrf: s.upstreamCsrf, body });
    if (response.status === 401) throw expired();
    if (!response.ok) throw await erpRejection(response);
    return message<Closing>(response);
  };
  const draft = await write("frappe.client.insert", { doc: closing });
  if (!draft.name) throw incomplete();
  // A failed submit leaves the draft in place. It then blocks repeats until it is reviewed.
  await write("frappe.client.submit", { doc: draft });
  const saved = await get<Closing>(s.sid, closingType, draft.name);
  const confirmed = await get<Opening>(s.sid, "POS Opening Entry", doc.name);
  if (saved.docstatus !== 1 || saved.pos_opening_entry !== doc.name || saved.user !== s.user || saved.pos_profile !== till.name ||
      confirmed.status !== "Closed" || confirmed.pos_closing_entry !== saved.name) throw new Failure(409, "Приключването още не е потвърдено. Проверете състоянието.");
  return { id: saved.name, status: "Closed", confirmed: true };
}
