import "server-only";
import type { Register } from "@/lib/terminal";
import { decimal, minor } from "@/lib/pos/decimal";
import { closingSupported } from "./entry-closing";
import { ErpRejection, expired, Failure, message, request } from "./erp";

// Shift opening and detection through the core POS Opening Entry only.
const posMethod = "erpnext.selling.page.point_of_sale.point_of_sale.";
const opening = "POS Opening Entry";
type Entry = { name: string; docstatus: number; status: string; user: string; pos_profile: string };
const configError = () => new Failure(503, "Настройките на касата изискват проверка.");
const stale = () => new Failure(409, "Смяната е променена или има друга активна смяна. Изберете касата отново.");
const denied = () => new Failure(403, "Нямате достъп до тази каса.");
export const OPENING_BLOCKED = "Настройките на сървъра изискват корекция преди отваряне на смяна.";
async function read<T>(sid: string, method: string, params: Record<string, string>) {
  return message<T>(await request("frappe.client." + method, { sid, params }));
}

export type OwnShift = { name: string; pos_profile: string };
// The installed check method reports own openings even to operators without list access.
export async function ownEntryShifts(sid: string, user: string): Promise<OwnShift[]> {
  return message<OwnShift[]>(await request(posMethod + "check_opening_entry", { sid, params: { user } }));
}
export async function registerEntries(sid: string, profile: string) {
  return read<{ name: string; user: string }[]>(sid, "get_list", {
    doctype: opening, filters: JSON.stringify({ docstatus: 1, status: "Open", pos_profile: profile }),
    fields: '["name","user","pos_profile"]', limit_page_length: "100",
  });
}
// Sum of the cash-type rows. An existing shift stays restorable with none or several of them.
export async function cashAmount(sid: string, rows: { mode: string; amount: string | number }[], precision: number) {
  let total = BigInt(0);
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.mode || seen.has(row.mode)) throw configError();
    seen.add(row.mode);
    const mode = await read<{ type: string }>(sid, "get_value", {
      doctype: "Mode of Payment", filters: JSON.stringify({ name: row.mode }), fieldname: '["type"]',
    });
    if (mode.type === "Cash") total += minor(row.amount, precision);
  }
  return decimal(total, precision);
}
async function openingResult<T>(response: Response) {
  if (response.ok || response.status === 401 || response.status === 429)
    return message<T>(response);
  const details = await response.json().catch(() => null);
  if (details?.exc_type === "CSRFTokenError")
    throw new Failure(403, "ERPNext отказа защитата на заявката. Влезте отново.");
  if (response.status === 403 || details?.exc_type === "PermissionError")
    throw new Failure(403, "Операторът няма право да създаде и потвърди смяна в ERPNext.");
  if (["ValidationError", "MandatoryError", "LinkValidationError"].includes(details?.exc_type))
    throw new Failure(422, "ERPNext отказа записа. Проверете POS профила, методите на плащане и задължителните полета.");
  throw new Failure(503, "ERPNext не успя да запише смяната. Проверете състоянието ѝ преди нов опит.");
}
export async function openEntry(sid: string, csrf: string, register: Register, amount: string): Promise<string> {
  const user = await message<string>(await request("frappe.auth.get_logged_user", { sid }));
  if (!user || user === "Guest") throw expired();
  for (const perm_type of ["read", "create", "submit"]) {
    const right = await read<{ has_permission: boolean | number }>(sid, "has_permission", { doctype: opening, docname: "", perm_type });
    if (!right.has_permission) throw denied();
  }
  const profile = await read<Register & { disabled: number; applicable_for_users: { user: string }[]; payments: { mode_of_payment: string }[] }>(sid, "get", { doctype: "POS Profile", name: register.name });
  if (profile.disabled || profile.name !== register.name || profile.company !== register.company ||
      !Array.isArray(profile.applicable_for_users) || (profile.applicable_for_users.length && !profile.applicable_for_users.some(r => r.user === user))) throw denied();
  const methods = profile.payments?.map(r => r.mode_of_payment);
  if (!methods?.length || methods.some(m => !m) || new Set(methods).size !== methods.length || !/^\d+(?:\.\d+)?$/.test(amount)) throw configError();
  const modes = await Promise.all(methods.map(async name => ({ name, ...await read<{ type: string }>(sid, "get_value", {
    doctype: "Mode of Payment", filters: JSON.stringify({ name }), fieldname: '["type"]',
  }) })));
  const cash = modes.filter(m => m.type === "Cash");
  if (cash.length !== 1) throw new Failure(422, "POS профилът трябва да има точно един касов метод на плащане.");
  // Never open a shift the server cannot close again. ERPNext's own reason is shown.
  const unsupported = await closingSupported(sid);
  if (unsupported) throw new ErpRejection(503, unsupported.exception, unsupported.detail, OPENING_BLOCKED);
  // Last check before the write: no open shift of this operator or on this register.
  if ((await ownEntryShifts(sid, user)).length || (await registerEntries(sid, register.name)).length) throw stale();
  const entry = await openingResult<Entry>(await request(posMethod + "create_opening_voucher", {
    sid, csrf, body: { pos_profile: register.name, company: register.company,
      balance_details: methods.map(mode_of_payment => ({ mode_of_payment, opening_amount: mode_of_payment === cash[0].name ? amount : "0" })) },
  }));
  if (!entry.name || entry.docstatus !== 1 || entry.status !== "Open" || entry.pos_profile !== register.name)
    throw new Failure(409, "ERPNext не потвърди отварянето на смяната.");
  return entry.name;
}
