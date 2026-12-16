import "server-only";

import { money } from "@/lib/pos/model";
import { MAX_SALE_CENTS, type SalePriceUpdate, type SaleRequest } from "@/lib/pos/sales";
import { readCatalog } from "./catalog";
import { erpOrigin, Failure, request } from "./erp";
import type { Session } from "./session";

export type InvoiceType = "POS Invoice" | "Sales Invoice";
export type Invoice = {
  name: string; doctype: InvoiceType; owner: string; docstatus: number; remarks: string; modified?: string;
  pos_profile: string; company: string; customer: string; currency: string; selling_price_list: string;
  is_pos?: number; is_created_using_pos?: number; update_stock?: number; outstanding_amount?: number;
  debit_to?: string; party_account_currency?: string;
  taxes_and_charges?: string;
  grand_total: number; rounded_total?: number; change_amount?: number; paid_amount: number;
  account_for_change_amount?: string;
  items: { item_code: string; uom: string; warehouse: string; qty: number; rate: number }[];
  payments: { mode_of_payment: string; account: string; amount: number; type: string }[];
  taxes?: Record<string, unknown>[];
};
type Profile = {
  name: string; company: string; customer: string; currency: string; warehouse: string;
  disabled?: number; applicable_for_users?: { user: string }[];
  selling_price_list: string; taxes_and_charges?: string; tax_category?: string;
  ignore_pricing_rule?: number; disable_rounded_total?: number;
  naming_series?: string; cost_center?: string;
  payments: { mode_of_payment: string }[];
};
export type SalePaymentPlan = {
  method: "cash" | "card";
  mode: string;
  account: string;
  cents: number;
  reference?: string;
};
export type InvoiceExpectation = {
  company: string;
  customer: string;
  currency: string;
  warehouse: string;
  selling_price_list: string;
  taxes_and_charges?: string;
  receivable: string;
  updateStock: number;
  stockItemCodes: string[];
};

export const cents = (value: number) => Math.round((value + Number.EPSILON) * 100);

export async function salesDeskContext(sid: string) {
  const response = await fetch(new URL("/desk", erpOrigin()), {
    headers: { Accept: "text/html", Cookie: "sid=" + sid },
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(12000),
  }).catch(() => null);
  if (!response?.ok) throw new Failure(503, "ERPNext Desk не е достъпен за текущия оператор.");
  const html = await response.text();
  const csrf = /^\s*frappe\.csrf_token\s*=\s*["']([\w-]+)["']\s*;/m.exec(html)?.[1];
  if (!csrf) throw new Failure(503, "ERPNext Desk не предостави CSRF токен за запис.");
  try {
    // Desk already exposes its system timezone to this authenticated operator.
    const raw = /^\s*frappe\.boot\s*=\s*(.+);\s*$/m.exec(html)?.[1];
    const boot = JSON.parse(raw ?? "null");
    const timezone = boot?.time_zone?.system ?? boot?.sysdefaults?.time_zone;
    if (typeof timezone !== "string" || !timezone) throw new RangeError();
    return { csrf, date: new Intl.DateTimeFormat("sv-SE", { timeZone: timezone }).format(new Date()) };
  } catch {
    throw new Failure(422, "ERPNext Desk не предостави валидна системна часова зона за проверка на смяната.");
  }
}

export class SalePricesChanged extends Error {
  constructor(readonly updates: SalePriceUpdate[], description: string) {
    super(description);
  }
}

export class ErpSaleError extends Failure {
  constructor(status: number, message: string, readonly rejectedByErp: boolean, readonly reason = "") {
    super(status, message);
  }
}

export function salesErp(session: Session) {
  async function call<T>(method: string, label: string, options: { params?: Record<string, string>; body?: object; csrf?: string; saleKey?: string }) {
    const response = method.startsWith("/api/resource/") ? await fetch(new URL(method, erpOrigin()), {
      method: "POST", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(12000),
      headers: { Accept: "application/json", "Content-Type": "application/json",
        Cookie: "sid=" + session.sid, "X-Frappe-CSRF-Token": options.csrf ?? "" },
      body: JSON.stringify(options.body),
    }) : await request(method, { sid: session.sid, ...options });
    const data = await response.json().catch(() => null);
    const payload = data?.message ?? data?.data ??
      (method === "frappe.desk.form.load.getdoctype" ? data?.docs : undefined);
    const type = data?.exc_type;
    const csrfDenied = type === "CSRFTokenError";
    const permissionDenied = type === "PermissionError";
    let reason = "";
    try {
      const messages = JSON.parse(data._server_messages) as unknown[];
      const last = messages.at(-1);
      const entry = typeof last === "string" ? JSON.parse(last) : last;
      if (typeof entry?.message === "string" && !/Traceback|Bearer |Cookie:/i.test(entry.message))
        reason = entry.message.replace(/<[^>]*>/g, "").replace(/https?:\/\/\S+/g, "[link]")
          .replace(/(?:password|pwd|sid|token|api[_ ]?(?:key|secret))\s*[:=]\s*[^\s,;]+/gi, "[redacted]")
          .replace(/\s+/g, " ").trim().slice(0, 400);
    } catch { /* ERPNext can omit server messages. */ }
    if (options.saleKey || !response.ok) {
      const diagnostic = JSON.stringify({ key: options.saleKey, method, status: response.status, type,
        document: typeof payload?.name === "string" ? payload.name : undefined,
        docstatus: payload?.docstatus, matches: Array.isArray(payload) ? payload.length : undefined });
      console.info(`POS sales ERP response ${diagnostic}`);
    }
    if (response.ok && payload != null && !type) return payload as T;
    if (response.status >= 300 && response.status < 400)
      throw new ErpSaleError(response.status, "ERPNext пренасочи заявката за продажба. Проверете адреса и reverse proxy.", false);
    if (csrfDenied || response.status === 401 || response.status === 403)
      throw new ErpSaleError(response.status,
        csrfDenied ? "ERPNext отказа CSRF защитата. Влезте отново през ERPNext Desk."
          : `ERPNext отказа достъпа при ${label} (HTTP ${response.status}). ${reason}`.trim(),
        (csrfDenied && [400, 403].includes(response.status)) ||
        (permissionDenied && response.status === 403) ||
        (["AuthenticationError", "SessionExpired"].includes(type) && response.status === 401));
    // Frappe rolls back a failed standard REST write on these explicit validation responses.
    const validationRejected = response.status === 417 &&
      ["ValidationError", "MandatoryError", "LinkValidationError", "DataError", "NegativeStockError"].includes(type);
    throw new ErpSaleError(response.status, `ERPNext: ${label} (HTTP ${response.status}). ${reason}`.trim(), validationRejected, reason);
  }
  const read = <T>(method: string, params: Record<string, string>, label: string, saleKey?: string) =>
    call<T>(method, label, { params, saleKey });
  const get = <T>(doctype: string, name: string, saleKey?: string) =>
    read<T>("frappe.client.get", { doctype, name }, `четене на ${doctype}`, saleKey);
  return { call, read, get };
}

type DocMeta = {
  name: string;
  is_submittable?: number;
  fields?: { fieldname: string; fieldtype: string; options?: string; default?: string | number;
    reqd?: number; read_only?: number; label?: string }[];
};

const missingValue = (value: unknown) => value === undefined || value === null || value === "" ||
  (Array.isArray(value) && value.length === 0);

function checkRequired(doc: Record<string, unknown>, meta: DocMeta, label: string) {
  const missing: string[] = [];
  for (const field of meta.fields ?? []) {
    if (!Number(field.reqd) || Number(field.read_only) || field.fieldname === "amended_from" ||
        !missingValue(doc[field.fieldname])) continue;
    if (!field.fieldname.startsWith("custom_") && field.default !== undefined && field.default !== "" &&
        !/^(?:[:{]|Today$|Now$)/.test(String(field.default)) && !field.fieldtype.startsWith("Table")) {
      doc[field.fieldname] = field.default;
    } else {
      missing.push(field.label || field.fieldname);
    }
  }
  if (missing.length) throw new Failure(422, `ERPNext ${label}: липсват задължителни стойности за ${missing.join(", ")}.`);
}

function supportedFields(source: Record<string, unknown>, meta: DocMeta, allowed: string[]) {
  return Object.fromEntries(allowed.filter(key => meta.fields?.some(field => field.fieldname === key) &&
    !missingValue(source[key])).map(key => [key, source[key]]));
}

async function invoiceSchema(erp: ReturnType<typeof salesErp>, profile: Profile) {
  const doctype = "Sales Invoice";
  const docs = await erp.read<DocMeta[]>("frappe.desk.form.load.getdoctype", { doctype }, `проверка на схемата на ${doctype}`);
  const header = Array.isArray(docs) ? docs.find(doc => doc.name === doctype) : undefined;
  if (Number(header?.is_submittable) !== 1)
    throw new Failure(422, `${doctype} не е потвърдим документ в този ERPNext сайт.`);
  const requireFields = (meta: DocMeta | undefined, name: string, names: string[]) => {
    const missing = names.filter(field => !meta?.fields?.some(entry => entry.fieldname === field));
    if (missing.length) throw new Failure(422, `ERPNext ${name}: липсващи полета ${missing.join(", ")}.`);
  };
  requireFields(header, doctype, [
    "is_pos", "company", "customer", "currency", "selling_price_list", "remarks",
    "grand_total", "outstanding_amount", "taxes", "update_stock", "debit_to",
    ...(profile.taxes_and_charges ? ["taxes_and_charges"] : []),
    ...(profile.tax_category ? ["tax_category"] : []),
  ]);
  const child = (field: string, required: string[]) => {
    const link = header?.fields?.find(entry => entry.fieldname === field && entry.fieldtype === "Table");
    const meta = docs.find(doc => doc.name === link?.options);
    requireFields(meta, `${doctype}.${field}`, required);
    return meta!;
  };
  return {
    doctype,
    header: header!,
    items: child("items", ["item_code", "uom", "qty", "warehouse", "rate", "price_list_rate", "conversion_factor"]),
    taxes: child("taxes", ["charge_type", "account_head", "rate", "tax_amount"]),
  };
}

export async function requireSalePermission(erp: ReturnType<typeof salesErp>, doctype: string, permission: string, name = "") {
  const rights = await erp.read<{ has_permission: boolean }>("frappe.client.has_permission",
    { doctype, docname: name, perm_type: permission }, `проверка на право ${permission} за ${doctype}`);
  if (!rights.has_permission) throw new Failure(403, `Операторът няма право ${permission} за ${doctype}${name ? " " + name : ""}.`);
}

export async function prepareNativeSale(session: Session, sale: SaleRequest, marker: string, quote = false) {
  const erp = salesErp(session);
  const [user, profile, desk] = await Promise.all([
    erp.read<string>("frappe.auth.get_logged_user", {}, "проверка на оператора"),
    erp.get<Profile>("POS Profile", sale.profile),
    salesDeskContext(session.sid),
  ]);
  if (user !== session.user || user === "Guest") throw new Failure(401, "ERPNext сесията на оператора е изтекла.");
  if (profile.disabled || (profile.applicable_for_users?.length && !profile.applicable_for_users.some(row => row.user === user)))
    throw new Failure(403, "Операторът няма достъп до активния POS профил.");
  if (profile.name !== sale.profile || !profile.company || !profile.customer ||
      !profile.warehouse || !profile.selling_price_list || profile.currency !== sale.currency)
    throw new Failure(422, "Проверете фирмата, клиента, склада, ценовата листа и валутата на POS профила.");
  if (!Array.isArray(profile.payments) || !profile.payments.length)
    throw new Failure(422, "POS профилът няма платежни методи.");
  const cash = sale.payment.method === "cash" ? sale.totalCents : sale.payment.receivedCents;
  const card = sale.payment.method === "cash" ? 0 : sale.totalCents - cash;
  const schema = await invoiceSchema(erp, profile);
  const { doctype } = schema;
  const [paymentMetadata] = await Promise.all([
    erp.read<DocMeta[]>("frappe.desk.form.load.getdoctype", { doctype: "Payment Entry" }, "проверка на схемата на Payment Entry"),
    ...[doctype, "Payment Entry"].flatMap(type => ["read", "create", "write", "submit"]
      .map(permission => requireSalePermission(erp, type, permission))),
  ]);
  const paymentSchema = paymentMetadata.find(meta => meta.name === "Payment Entry");
  if (Number(paymentSchema?.is_submittable) !== 1 ||
      ["remarks", "custom_remarks", "references", "mode_of_payment", "paid_from", "paid_to", "paid_amount", "received_amount"]
        .some(field => !paymentSchema?.fields?.some(meta => meta.fieldname === field)))
    throw new Failure(422, "ERPNext не предостави съвместима стандартна схема за Payment Entry.");
  const modes = await Promise.all(profile.payments.map(({ mode_of_payment }) =>
    erp.get<{ name: string; type: string; enabled: number; accounts: { company: string; default_account: string }[] }>(
      "Mode of Payment", mode_of_payment)));
  const cashModes = modes.filter(mode => mode.enabled && mode.type === "Cash");
  if (!quote && cash && cashModes.length !== 1) throw new Failure(422, "POS профилът трябва да има точно един активен касов метод.");
  const cardMode = modes.find(mode => mode.enabled && mode.type === "Bank" && mode.name === process.env.NOTA_CARD_MODE_OF_PAYMENT);
  if (!quote && card && !cardMode) throw new Failure(422, "За картово плащане настройте NOTA_CARD_MODE_OF_PAYMENT с точния ERPNext метод.");
  const payments: SalePaymentPlan[] = [];
  for (const [method, mode, amount] of [["cash", cashModes.length === 1 ? cashModes[0] : undefined, cash], ["card", cardMode, card]] as const) {
    if ((!quote && !amount) || (quote && !mode)) continue;
    const account = mode?.accounts?.find(row => row.company === profile.company)?.default_account;
    if (quote && !account) continue;
    if (!mode || !account)
      throw new Failure(422, "Методът на плащане трябва да има сметка за фирмата.");
    payments.push({ method, mode: mode.name, account, cents: amount,
      ...(method === "card" && sale.payment.method !== "cash" ? { reference: sale.payment.cardReference } : {}) });
  }

  const priceUpdates: SalePriceUpdate[] = [];
  const differences: string[] = [];
  for (const line of sale.lines) {
    const result = await readCatalog(session.sid, profile.name, line.barcode ?? line.code, Boolean(line.barcode));
    const product = ("item" in result ? result.item : result.items?.find(item =>
      item.code === line.code && item.unit === line.unit));
    const price = product?.priceCents;
    if (product?.code !== line.code || product.unit !== line.unit || typeof price !== "number" ||
        !Number.isSafeInteger(price) || price < 0 || price > MAX_SALE_CENTS)
      throw new Failure(422, `Няма активна цена за ${line.code} (${line.unit}) в ${profile.selling_price_list}.`);
    if (price !== line.priceCents) {
      priceUpdates.push({ code: line.code, unit: line.unit, priceCents: price });
      differences.push(`${line.code} (${line.unit}) ${money(line.priceCents)} → ${money(price)} ${sale.currency}`);
    }
  }
  if (priceUpdates.length)
    throw new SalePricesChanged(priceUpdates, `Количката е обновена от ${profile.selling_price_list}. ${differences.join("; ")}. Потвърдете новата сума.`);

  const postingDate = desk.date;
  const [company, party] = await Promise.all([
    erp.get<{ default_currency: string; default_income_account?: string; default_expense_account?: string;
      cost_center?: string }>("Company", profile.company),
    erp.read<Record<string, unknown>>("erpnext.accounts.party.get_party_details", {
      party: profile.customer, party_type: "Customer", company: profile.company, posting_date: postingDate,
      currency: profile.currency, price_list: profile.selling_price_list, doctype,
    }, "зареждане на настройки на клиента"),
  ]);
  if (!company.default_currency)
    throw new Failure(422, "Фирмата на POS профила няма валута по подразбиране.");
  const conversion = company.default_currency === profile.currency ? 1 : Number(await erp.read<number>(
    "erpnext.setup.utils.get_exchange_rate", { from_currency: profile.currency, to_currency: company.default_currency,
      transaction_date: postingDate, args: "for_selling" }, "зареждане на валутен курс"));
  if (!Number.isFinite(conversion) || conversion <= 0)
    throw new Failure(422, "ERPNext няма валиден валутен курс за продажбата.");
  const receivable = typeof party.debit_to === "string" ? party.debit_to
    : typeof party.account === "string" ? party.account : "";
  if (!receivable) throw new Failure(422, "ERPNext не предостави вземателна сметка за клиента.");
  await Promise.all([...new Set([receivable, ...payments.map(p => p.account)])].map(async name => {
    const account = await erp.get<{ company: string; account_currency: string; disabled?: number; is_group?: number }>("Account", name);
    if (account.company !== profile.company || account.account_currency !== profile.currency || account.disabled || account.is_group)
      throw new Failure(422, `Сметката ${name} трябва да е активна сметка на фирмата във валутата ${profile.currency}.`);
  }));
  const taxTemplate = profile.taxes_and_charges || (typeof party.taxes_and_charges === "string" ? party.taxes_and_charges : undefined);
  let taxes: Record<string, unknown>[] = [];
  if (taxTemplate) {
    const template = await erp.get<{ company: string; disabled?: number }>("Sales Taxes and Charges Template", taxTemplate);
    if (template.company !== profile.company || template.disabled)
      throw new Failure(422, "Данъчният шаблон на POS профила е изключен или е за друга фирма.");
    const rows = await erp.read<Record<string, unknown>[]>("erpnext.controllers.accounts_controller.get_taxes_and_charges",
      { master_doctype: "Sales Taxes and Charges Template", master_name: taxTemplate }, "зареждане на данъчния шаблон");
    if (!Array.isArray(rows) || !rows.length)
      throw new Failure(422, "Данъчният шаблон на POS профила няма данъчни редове.");
    taxes = rows.map(source => supportedFields(source, schema.taxes, [
      "charge_type", "account_head", "description", "rate", "tax_amount", "included_in_print_rate", "cost_center", "row_id",
    ]));
    taxes.forEach((row, index) => checkRequired(row, schema.taxes, `данък ${index + 1}`));
  }

  const items = [];
  const stockItemCodes: string[] = [];
  for (const line of sale.lines) {
    const item = await erp.get<{ name: string; disabled: number; is_sales_item: number; has_variants: number;
      is_fixed_asset: number; is_stock_item?: number; item_name?: string; description?: string; stock_uom: string;
      uoms?: { uom: string; conversion_factor: number }[] }>("Item", line.code);
    const unit = await erp.get<{ name: string; enabled: number; must_be_whole_number: number }>("UOM", line.unit);
    const factor = unit.name === item.stock_uom ? 1 : item.uoms?.find(row => row.uom === unit.name)?.conversion_factor;
    if (item.name !== line.code || unit.name !== line.unit || item.disabled || !item.is_sales_item ||
        item.has_variants || item.is_fixed_asset || unit.enabled === 0 || !factor || factor <= 0 ||
        (unit.must_be_whole_number && line.quantityMilli % 1000))
      throw new Failure(422, `Артикулът ${line.code} или мерната му единица вече не са валидни за продажба.`);
    if (item.is_stock_item) stockItemCodes.push(line.code);
    const qty = line.quantityMilli / 1000;
    const context = {
      item_code: line.code, uom: line.unit, qty, doctype, is_pos: 0, company: profile.company,
      customer: profile.customer, warehouse: profile.warehouse,
      currency: profile.currency, selling_price_list: profile.selling_price_list, price_list: profile.selling_price_list,
      ignore_pricing_rule: profile.ignore_pricing_rule, posting_date: postingDate, transaction_date: postingDate,
      price_list_currency: profile.currency, conversion_rate: conversion, plc_conversion_rate: conversion,
    };
    const encoded = JSON.stringify(context);
    const details = await erp.read<Record<string, unknown> & { price_list_rate?: number; rate?: number; item_tax_template?: string }>(
      "erpnext.stock.get_item_details.get_item_details", { args: encoded, ctx: encoded }, "проверка на ERP цена");
    const rpcRate = details.rate ?? details.price_list_rate;
    if (typeof rpcRate === "number" && Number.isFinite(rpcRate) && cents(rpcRate) !== line.priceCents) {
      console.info(`POS pricing ${JSON.stringify({
        item: line.code, unit: line.unit, priceList: profile.selling_price_list, currency: sale.currency,
        catalogPriceCents: line.priceCents, rpcRate: details.rate, rpcPriceListRate: details.price_list_rate,
      })}`);
    }
    if (details.item_tax_template && !schema.items.fields?.some(field => field.fieldname === "item_tax_template"))
      throw new Failure(422, `ERPNext ${doctype} не поддържа данъчния шаблон за ${line.code}.`);
    const defaults = supportedFields({
      item_name: details.item_name || item.item_name, description: details.description || item.description || item.item_name,
      stock_uom: details.stock_uom || item.stock_uom,
      income_account: details.income_account || company.default_income_account,
      expense_account: details.expense_account || company.default_expense_account,
      cost_center: profile.cost_center || details.cost_center || company.cost_center,
      item_tax_template: details.item_tax_template,
    }, schema.items, ["item_name", "description", "stock_uom", "income_account", "expense_account", "cost_center", "item_tax_template"]);
    const row = { ...defaults, item_code: line.code, uom: line.unit, qty, warehouse: profile.warehouse,
      conversion_factor: factor, rate: quote && typeof rpcRate === "number" && rpcRate >= 0 ? rpcRate : line.priceCents / 100,
      price_list_rate: quote && typeof details.price_list_rate === "number" ? details.price_list_rate : line.priceCents / 100,
    };
    checkRequired(row, schema.items, `артикул ${line.code}`);
    items.push(row);
  }
  const series = schema.header.fields?.find(field => field.fieldname === "naming_series");
  const seriesOptions = series?.options?.split("\n").map(value => value.trim()).filter(Boolean) ?? [];
  const selectedSeries = (profile.naming_series && seriesOptions.includes(profile.naming_series) ? profile.naming_series :
    typeof series?.default === "string" && seriesOptions.includes(series.default) ? series.default : seriesOptions[0]);
  const doc: Record<string, unknown> = {
    ...supportedFields(party, schema.header, [
      "customer_name", "debit_to", "party_account_currency", "customer_address", "address_display", "contact_person",
      "contact_display", "due_date", "company_address", "company_address_display",
    ]),
    ...supportedFields({
      posting_date: postingDate, due_date: party.due_date || postingDate,
      naming_series: selectedSeries, price_list_currency: profile.currency, conversion_rate: conversion,
      plc_conversion_rate: conversion, cost_center: profile.cost_center, set_warehouse: profile.warehouse,
      ignore_pricing_rule: profile.ignore_pricing_rule, update_stock: Number(stockItemCodes.length > 0),
      is_created_using_pos: 0,
      disable_rounded_total: profile.disable_rounded_total,
    }, schema.header, ["posting_date", "due_date", "naming_series", "price_list_currency", "conversion_rate",
      "plc_conversion_rate", "cost_center", "set_warehouse", "ignore_pricing_rule", "update_stock",
      "disable_rounded_total", "is_created_using_pos"]),
    doctype, is_pos: 0, company: profile.company, customer: profile.customer, debit_to: receivable,
    docstatus: 0,
    currency: profile.currency, selling_price_list: profile.selling_price_list,
    taxes_and_charges: taxTemplate, tax_category: profile.tax_category || party.tax_category,
    items,
    ...(taxes.length ? { taxes } : {}),
    remarks: marker,
  };
  checkRequired(doc, schema.header, doctype);
  const expected: InvoiceExpectation = { company: profile.company, customer: profile.customer, currency: profile.currency,
    warehouse: profile.warehouse, selling_price_list: profile.selling_price_list, taxes_and_charges: taxTemplate,
    receivable, updateStock: Number(stockItemCodes.length > 0), stockItemCodes };
  return { doc, csrf: desk.csrf, expected, payments };
}

export function invoiceTaxSignature(invoice: Invoice) {
  return JSON.stringify((invoice.taxes ?? []).map(tax => [
    tax.account_head, tax.charge_type, tax.rate, tax.tax_amount, tax.tax_amount_after_discount_amount,
    Number(tax.included_in_print_rate ?? 0), tax.row_id,
  ]));
}

export class InvoiceSaleMismatch extends Failure {}

export function verifyInvoice(invoice: Invoice, session: Session, sale: SaleRequest, marker: string,
  expected?: InvoiceExpectation, quote = false) {
  if (invoice.owner !== session.user || (!expected && invoice.pos_profile !== sale.profile) ||
      invoice.currency !== sale.currency || invoice.remarks !== marker ||
      !Array.isArray(invoice.items) || invoice.items.length !== sale.lines.length)
    throw new InvoiceSaleMismatch(409, "Документът в ERPNext не съвпада с количката.");
  for (const line of sale.lines) {
    const row = invoice.items.find(item => item.item_code === line.code && item.uom === line.unit);
    if (!row || Math.round(row.qty * 1000) !== line.quantityMilli)
      throw new InvoiceSaleMismatch(409, `ERPNext промени артикула, мерната единица или количеството за ${line.code}.`);
    if (!quote && cents(row.rate) !== line.priceCents)
      throw new InvoiceSaleMismatch(409, `ERPNext приложи цена ${money(cents(row.rate))} ${sale.currency} за ${line.code}. Потвърдената цена е ${money(line.priceCents)} ${sale.currency}.`);
  }
  const total = cents(invoice.rounded_total || invoice.grand_total);
  if (!quote && total !== sale.totalCents)
    throw new InvoiceSaleMismatch(409, `Общо след данъци в ERPNext: ${money(total)} ${sale.currency}. Потвърдена сума: ${money(sale.totalCents)} ${sale.currency}.`);
  if (expected) {
    if (invoice.doctype !== "Sales Invoice" || Number(invoice.is_pos) !== 0 || Number(invoice.is_created_using_pos ?? 0) !== 0 ||
        Number(invoice.update_stock ?? 0) !== expected.updateStock || invoice.company !== expected.company ||
        invoice.customer !== expected.customer || invoice.debit_to !== expected.receivable ||
        invoice.selling_price_list !== expected.selling_price_list ||
        invoice.items.some(row => expected.stockItemCodes.includes(row.item_code) && row.warehouse !== expected.warehouse) ||
        (expected.taxes_and_charges && (!invoice.taxes?.length || invoice.taxes_and_charges !== expected.taxes_and_charges)))
      throw new InvoiceSaleMismatch(409, "ERPNext промени склада, данъците или настройките на фактурата.");
    return;
  }
  const change = sale.payment.method === "cash" ? sale.payment.receivedCents - sale.totalCents : 0;
  const cash = sale.payment.receivedCents;
  const card = sale.payment.method === "cash" ? 0 : sale.totalCents - cash;
  const paid = invoice.payments?.filter(row => row.amount !== 0);
  if (cents(invoice.change_amount ?? 0) !== change || cents(invoice.paid_amount) - change !== sale.totalCents ||
      !paid || paid.length !== Number(cash > 0) + Number(card > 0) ||
      (cash && !paid.some(row => row.type === "Cash" && cents(row.amount) === cash)) ||
      (card && !paid.some(row => row.type === "Bank" && cents(row.amount) === card)))
    throw new Failure(409, "Плащането в стария ERP документ не съвпада с опита.");
}
