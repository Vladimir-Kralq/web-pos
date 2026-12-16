import { ownEntryShifts } from "./entry-opening";
import { minor, decimal } from "@/lib/pos/decimal";
import { closingSupported, entryClose, entryOpening, entrySummary, serverNow, shiftInvoices } from "./entry-closing";
import type { Till } from "@/lib/terminal";
import "server-only";
import { Failure, message, request } from "./erp";
import { workflow } from "./terminal";
import type { Session } from "./session";
const denied = () => new Failure(403, "Нямате достъп до тази справка.");
type Amount = string | number;
type Payment = {
    mode_of_payment: string;
    amount: Amount;
    account?: string;
    type?: string;
};
type Invoice = {
    name: string;
    doctype: string;
    pos_profile: string;
    posting_date: string;
    posting_time?: string;
    consolidated_invoice?: string;
    pos_closing_entry?: string;
    owner: string;
    status: string;
    grand_total: Amount;
    net_total: Amount;
    currency: string;
    customer?: string;
    total_taxes_and_charges?: Amount;
    is_return: number;
    change_amount?: Amount;
    account_for_change_amount?: string;
    payments?: Payment[];
    items?: {
        item_code: string;
        item_name: string;
        qty: Amount;
        rate: Amount;
        amount: Amount;
        uom: string;
    }[];
};
type Opening = {
    name: string;
    user: string;
    pos_profile: string;
    period_start_date: string;
    status: string;
    docstatus: number;
    balance_details: {
        mode_of_payment: string;
        opening_amount: Amount;
    }[];
};
export { minor, decimal } from "@/lib/pos/decimal";
function reader(s: Session) { return async <T>(method: string, params: Record<string, string>) => { const response = await request("frappe.client." + method, { sid: s.sid, params }); if (!response.ok)
    console.warn("Management read rejected", method, response.status); return message<T>(response); }; }
async function permission(s: Session, doctype: string, perm_type = "read") {
    try {
        return Boolean((await reader(s)<{
            has_permission: boolean | number;
        }>("has_permission", { doctype, docname: "", perm_type })).has_permission);
    }
    catch (error) {
        if (error instanceof Failure && error.status === 403)
            return false;
        throw error;
    }
}
function pageNumber(params: URLSearchParams) { const value = params.get("page") ?? "0"; if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > 10000)
    throw new Failure(400, "Невалидна страница."); return Number(value); }
function validDate(value: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value + "T00:00:00Z")) || new Date(value + "T00:00:00Z").toISOString().slice(0, 10) !== value)
        throw new Failure(400, "Невалидна дата.");
    return value;
}
function adjusted(doc: Invoice, precision: number) {
    if (!Array.isArray(doc.payments) || doc.grand_total === undefined || doc.net_total === undefined)
        throw denied();
    if(doc.change_amount===undefined || doc.payments.some(p=>typeof p.mode_of_payment!=="string" || p.amount===undefined))throw denied();
    const rows = (doc.payments || []).map(p => ({ ...p, units: minor(p.amount, precision) }));
    const account = rows.filter(p => p.account === doc.account_for_change_amount);
    const change = account.find(p => p.type === "Cash") || account[0] || rows.find(p => p.type === "Cash");
    if (change)
        change.units -= minor(doc.change_amount, precision);
    else if (minor(doc.change_amount, precision) !== BigInt(0))
        throw new Failure(503, "Разпределението на рестото изисква проверка.");
    return rows.map(p => ({ mode_of_payment: p.mode_of_payment, amount: decimal(p.units, precision) }));
}
async function allowedTypes(s: Session) {
    const types = ["POS Invoice", "Sales Invoice"];
    const rights = await Promise.all(types.map(t => permission(s, t)));
    return types.filter((_, i) => rights[i]);
}
async function documents(s: Session, register: string, params: URLSearchParams, types: string[]) {
    if (!types.length)
        throw denied();
    const get = reader(s);
    const filters: unknown[] = [["pos_profile", "=", register], ["docstatus", "=", 1], ["is_pos", "=", 1]];
    const from = params.get("from"), to = params.get("to");
    if (from)
        filters.push(["posting_date", ">=", validDate(from)]);
    if (to)
        filters.push(["posting_date", "<=", validDate(to)]);
    if (from && to && from > to)
        throw new Failure(400, "Началната дата е след крайната.");
    const q = params.get("q")?.trim();
    if (q) {
        if (q.length > 140)
            throw new Failure(400, "Твърде дълго търсене.");
        filters.push(["name", "like", "%" + q + "%"]);
    }
    const operator = params.get("operator")?.trim();
    if (operator) {
        if (operator.length > 254)
            throw new Failure(400, "Невалиден оператор.");
        filters.push(["owner", "=", operator]);
    }
    const payment = params.get("payment")?.trim();
    if (payment && payment.length > 140)
        throw new Failure(400, "Невалиден метод на плащане.");
    const docs: Invoice[] = [];
    for (const doctype of types) {
        const scoped = [...filters, ...(doctype === "Sales Invoice" ? [["is_created_using_pos", "=", 1], ["is_consolidated", "=", 0]] : [])];
        for (let start = 0;; start += 100) {
            const rows = await get<{
                name: string;
            }[]>("get_list", { doctype, filters: JSON.stringify(scoped), fields: '["name"]', order_by: "posting_date desc, name desc", limit_start: String(start), limit_page_length: "100" });
            // Each document read enforces document-level permissions before any values leave the server.
            const found: Invoice[] = [];
            for (let offset = 0; offset < rows.length; offset += 8)
                found.push(...await Promise.all(rows.slice(offset, offset + 8).map(async (row) => ({ ...await get<Invoice>("get", { doctype, name: row.name }), doctype }))));
            docs.push(...found.filter(d => d.pos_profile === register && (!payment || d.payments?.some(p => p.mode_of_payment === payment))));
            if (rows.length < 100)
                break;
        }
    }
    return docs.sort((a, b) => b.posting_date.localeCompare(a.posting_date) || b.name.localeCompare(a.name));
}
function totals(docs: Invoice[], precision: number) {
    let sales = BigInt(0), returns = BigInt(0), net = BigInt(0);
    const payments = new Map<string, bigint>();
    for (const doc of docs) {
        const amount = minor(doc.grand_total, precision);
        if (doc.is_return)
            returns += amount;
        else
            sales += amount;
        net += minor(doc.net_total, precision);
        for (const p of adjusted(doc, precision))
            payments.set(p.mode_of_payment, (payments.get(p.mode_of_payment) || BigInt(0)) + minor(p.amount, precision));
    }
    return { sales: decimal(sales, precision), returns: decimal(returns, precision), net: decimal(net, precision), turnover: decimal(sales + returns, precision), count: docs.length, payments: [...payments].map(([mode, amount]) => ({ mode, amount: decimal(amount, precision) })), precision };
}
type ClosingBlocker = ''|'disabled'|'permission'|'unavailable'|'schema_incompatible';
async function closingAccess(s:Session,till:Till|null):Promise<{canClose:boolean;closingBlocker:ClosingBlocker;closingDetail?:string}> {
    const blocked=(closingBlocker:ClosingBlocker,closingDetail?:string)=>({canClose:false,closingBlocker,...(closingDetail&&{closingDetail})});
    if(process.env.NOTA_ENABLE_SHIFT_CLOSING!=='true')return blocked('disabled');
    if(!till?.shift||till.blocked)return blocked('unavailable');
    const rights=await Promise.all(['read','create','submit'].map(type=>permission(s,'POS Closing Entry',type)));
    if(!rights.every(Boolean))return blocked('permission');
    try {
        await entryOpening(s,till);
        // ERPNext's own answer when it cannot load the POS Closing Entry form.
        const unsupported=await closingSupported(s.sid);
        if(unsupported)return blocked('schema_incompatible','ERPNext '+unsupported.exception+': '+unsupported.detail);
    } catch (error) {
        // A failed closing probe blocks closing only. It must not hide the
        // operator's other permitted views. Expired sessions still sign out.
        if (error instanceof Failure && error.status !== 401) return blocked('unavailable');
        throw error;
    }
    return {canClose:true,closingBlocker:''};
}
async function unresolvedOrders(s:Session,register:string,types:string[]) {
    for(const doctype of types) {
        const rows=await reader(s)<{name:string}[]>('get_list',{doctype,filters:JSON.stringify({pos_profile:register,owner:s.user,docstatus:0,...(doctype==='Sales Invoice'?{is_pos:1,is_created_using_pos:1}:{})}),fields:'["name"]',limit_page_length:'1'});
        if(rows.length)return true;
    }
    return false;
}
export async function management(s: Session, params: URLSearchParams) {
    const keys = new Set(["view", "register", "date", "from", "to", "q", "operator", "payment", "invoice", "page"]);
    for (const key of params.keys())
        if (!keys.has(key) || params.getAll(key).length !== 1)
            throw new Failure(400, "Невалидни параметри на справката.");
    if (!["health", "device", "fiscal", "capabilities", "shift", "reconciliation", "openShifts", "history", "report"].includes(params.get("view") || ""))
        throw new Failure(400, "Непозната справка.");
    for (const key of ["from", "to", "date"])
        if (params.has(key))
            validDate(params.get(key) || "");
    if (params.has("page"))
        pageNumber(params);
    const registerValue = params.get("register");
    if (registerValue !== null && (!registerValue || registerValue.length > 140 || /[\u0000-\u001f]/.test(registerValue)))
        throw new Failure(400, "Невалидна каса.");
    const requested = params.get("register") || undefined;
    const flow = await workflow({ ...s }, requested);
    const kind = params.get("view");
    if (kind === "health")
        return { connected: true, blocked: flow.till?.blocked ?? false, shift: flow.till?.shift?.id ?? null };
    if (kind === "device" || kind === "fiscal")
        return { configured: false, connected: false, message: "Няма свързано фискално устройство." };
    const types = await allowedTypes(s);
    const reportTypes = (await Promise.all(types.map(async (type) => await permission(s, type, "report") ? type : null))).filter((type): type is string => type !== null);
    const canOpening = await permission(s, "POS Opening Entry");
    if (kind === "capabilities")
        return { registers: flow.registers, canReconcile:canOpening, ...await closingAccess(s,flow.till), canReport: reportTypes.length > 0, canHistory: types.length > 0, canOpenShifts: canOpening };
    const register = requested || flow.till?.name;
    if (!register || !flow.registers.some(r => r.name === register))
        throw denied();
    const precision = flow.till?.precision;
    if (precision === undefined)
        throw new Failure(503, "Настройките на касата изискват проверка.");
    const get = reader(s);
    if (kind === "shift" || kind === "reconciliation") {
        if (!canOpening)
            throw denied();
        if (!flow.till?.shift || flow.till.blocked)
            throw new Failure(409, "Няма достъпна активна смяна.");
        const access=await closingAccess(s,flow.till);
        // Both supported invoice sources must be readable; never turn denied sales into a zero balance.
        if(!types.includes("POS Invoice") || !types.includes("Sales Invoice"))throw denied();
        // Preview and closing use the same direct selection of the shift's documents.
        const end = await serverNow(s.sid);
        const standard = await entryOpening(s, flow.till);
        const data = await shiftInvoices(s.sid, standard, end, precision);
        return { ...entrySummary(flow.till, standard, end, data), unresolvedOrders: await unresolvedOrders(s, register, types), ...access, operator: flow.name };
    }
    if (kind === "openShifts") {
        if (!canOpening)
            throw denied();
        const page = pageNumber(params);
        const rows = await get<Opening[]>("get_list", { doctype: "POS Opening Entry", filters: JSON.stringify({ pos_profile: register, docstatus: 1, status: "Open" }), fields: '["name","user","pos_profile","period_start_date","status"]', order_by: "period_start_date desc, name desc", limit_start: String(page * 25), limit_page_length: "26" });
        const entries = await Promise.all(rows.slice(0, 25).map(r => get<Opening>("get", { doctype: "POS Opening Entry", name: r.name })));
        return { rows: entries.map(d => ({ name: d.name, user: d.user, pos_profile: d.pos_profile, period_start_date: d.period_start_date, status: d.status, opening_balance: decimal(d.balance_details.reduce((sum, p) => sum + minor(p.opening_amount, precision), BigInt(0)), precision) })), hasMore: rows.length > 25, precision };
    }
    if (kind === "history" || kind === "report") {
        if (!types.length)
            throw denied();
        if (kind === "report") {
            if (!reportTypes.length)
                throw denied();
            const date = validDate(params.get("date") || "");
            const scoped = new URLSearchParams(params);
            scoped.set("from", date);
            scoped.set("to", date);
            return totals(await documents(s, register, scoped, reportTypes), precision);
        }
        const name = params.get("invoice");
        if (name) {
            if (name.length > 140)
                throw new Failure(400, "Невалиден документ.");
            // Resolve through permission-filtered lists; never probe an arbitrary raw document.
            let doc: Invoice | undefined;
            for (const doctype of types) {
                const listed = await get<{
                    name: string;
                }[]>("get_list", { doctype, filters: JSON.stringify({ name, pos_profile: register, docstatus: 1, is_pos: 1, ...(doctype === "Sales Invoice" ? { is_created_using_pos: 1, is_consolidated: 0 } : {}) }), fields: '["name"]', limit_page_length: "1" });
                if (listed.length) {
                    doc = { ...await get<Invoice>("get", { doctype, name }), doctype };
                    break;
                }
            }
            if (!doc || doc.pos_profile !== register)
                throw denied();
            return { invoice: { name: doc.name, posting_date: doc.posting_date, owner: doc.owner, status: doc.status, grand_total: decimal(minor(doc.grand_total, precision), precision), currency: doc.currency, customer: doc.customer, net_total: decimal(minor(doc.net_total, precision), precision), total_taxes_and_charges: doc.total_taxes_and_charges === undefined ? undefined : decimal(minor(doc.total_taxes_and_charges, precision), precision), is_return: doc.is_return, items: (doc.items || []).map(i => ({ item_code: i.item_code, item_name: i.item_name, qty: String(i.qty), rate: decimal(minor(i.rate, precision), precision), amount: decimal(minor(i.amount, precision), precision), uom: i.uom })), payments: adjusted(doc, precision) }, precision };
        }
        const from = params.get("from"), to = params.get("to");
        if (!from || !to)
            throw new Failure(400, "Изберете начална и крайна дата за историята.");
        const days = (Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86400000;
        if (days < 0 || days > 365)
            throw new Failure(400, "Изберете период до 366 дни с начална дата преди крайната.");
        const docs = await documents(s, register, params, types);
        const page = pageNumber(params);
        const shown = docs.slice(page * 25, page * 25 + 25);
        const rows = shown.map(d => ({ name: d.name, posting_date: d.posting_date, owner: d.owner, status: d.status, grand_total: decimal(minor(d.grand_total, precision), precision), currency: d.currency, is_return: d.is_return, payments: adjusted(d, precision) }));
        return { rows, hasMore: (page + 1) * 25 < docs.length, total: docs.length, totalAmount: decimal(docs.reduce((sum, d) => sum + minor(d.grand_total, precision), BigInt(0)), precision), pageTotal: decimal(shown.reduce((sum, d) => sum + minor(d.grand_total, precision), BigInt(0)), precision), precision };
    }
    throw new Failure(400, "Непозната справка.");
}
// Drops the closed shift from the session so the next screen is read from the server.
async function forgetShift(s: Session) {
    s.shift = undefined;
    try {
        // With a shift still open on another register, let it be selected and restored.
        if ((await ownEntryShifts(s.sid, s.user)).length)
            s.selected = undefined;
    }
    catch {
        // The closing is already confirmed. A failed lookup must not report it as failed.
        console.warn("Shift state refresh deferred");
    }
}
const pending = new Set<string>();
// An unclear failure may still complete on the server. Hold repeats until it can settle.
const unsettled = new Map<string, number>();
const held = (opening: string) => (unsettled.get(opening) ?? 0) > Date.now();
// Read-only: what actually happened to one of the operator's own shifts.
export async function closingStatus(s: Session, register: string, id: string): Promise<{ status: "closed" | "open" | "processing" | "unknown" }> {
    if (!register || register.length > 140 || !id || id.length > 140)
        throw new Failure(400, "Проверете данните за смяната.");
    // Rejects registers the operator may not use.
    await workflow({ ...s }, register);
    const get = reader(s);
    const list = <T>(doctype: string, filters: object, fields: string[]) =>
        get<T[]>("get_list", { doctype, filters: JSON.stringify(filters), fields: JSON.stringify(fields), limit_page_length: "1" });
    if (!await permission(s, "POS Opening Entry"))
        return { status: "unknown" };
    const [opening] = await list<{ status: string; docstatus: number; pos_closing_entry?: string }>("POS Opening Entry", { name: id, user: s.user, pos_profile: register }, ["name", "status", "docstatus", "pos_closing_entry"]);
    if (!opening)
        return { status: "unknown" };
    const link = opening.pos_closing_entry;
    if (opening.docstatus === 1 && opening.status === "Closed" && link) {
        const submitted = await list("POS Closing Entry", { name: link, pos_opening_entry: id, docstatus: 1 }, ["name"]);
        if (!submitted.length)
            return { status: "unknown" };
        if (s.shift === id)
            await forgetShift(s);
        return { status: "closed" };
    }
    if (opening.docstatus !== 1 || opening.status !== "Open")
        return { status: "unknown" };
    if (pending.has(s.user) || held(id) || (await list("POS Closing Entry", { pos_opening_entry: id, docstatus: ["!=", 2] }, ["name"])).length)
        return { status: "processing" };
    return { status: "open" };
}
export async function closeShift(s: Session, register: string, amounts: string, opening_id: string, confirm_discrepancy = "") {
    if (!register || register.length > 140 || !opening_id || opening_id.length > 140 || typeof amounts !== 'string' || amounts.length > 7000)
        throw new Failure(400, 'Проверете данните за смяната.');
    let actual: unknown;
    try {
        actual = JSON.parse(amounts);
    }
    catch {
        throw new Failure(400, 'Проверете действителните суми.');
    }
    if (!actual || Array.isArray(actual) || typeof actual !== 'object' || !Object.keys(actual).length || Object.keys(actual).length > 100 || Object.entries(actual).some(([mode, value]) => !mode || mode.length > 140 || typeof value !== 'string' || !/^\d{1,12}(?:\.\d{1,9})?$/.test(value)))
        throw new Failure(400, 'Проверете действителните суми.');
    const flow = await workflow({ ...s }, register);
    if (flow.till?.blocked || flow.till?.shift?.id !== opening_id)
        throw new Failure(409, "Активната смяна е променена. Обновете справката.");
    const access=await closingAccess(s,flow.till);
    if(!access.canClose)throw new Failure(access.closingBlocker==='permission'?403:409,'Активната смяна не може да бъде приключена с наличната услуга.');
    if (pending.has(s.user) || held(opening_id))
        throw new Failure(409, "Приключването вече се обработва. Изчакайте потвърждение.");
    pending.add(s.user);
    try {
        const till=flow.till,counted=actual as Record<string,string>;
        const result = await entryClose(s,till,counted,confirm_discrepancy,async()=>{
            const types=await allowedTypes(s);
            // Unreadable drafts are never treated as absent.
            if(!types.includes("POS Invoice")||!types.includes("Sales Invoice"))throw denied();
            return unresolvedOrders(s,till.name,types);
        });
        await forgetShift(s);
        return result;
    }
    catch (error) {
        if (!(error instanceof Failure) || error.status >= 500)
            unsettled.set(opening_id, Date.now() + 60000);
        throw error;
    }
    finally {
        pending.delete(s.user);
    }
}
