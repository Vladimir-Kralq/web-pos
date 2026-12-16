// Fixture-only detection and opening through POS Opening Entry. No ERP configuration, no network.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function load(file, imports) {
  const out = { exports: {} };
  const code = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  new Function('require', 'module', 'exports', code)(name => {
    if (name === 'server-only') return {};
    if (Object.hasOwn(imports, name)) return imports[name];
    throw Error(name);
  }, out, out.exports);
  return out.exports;
}
// Real error classes from src/server/erp.ts.
const { Failure, ErpRejection, erpRejection } = load('../src/server/erp.ts', {});
let entries = [], occupants = [], entryRead = true, closable = true;
const writes = [], calls = [];
const entry = (name, pos_profile = 'A') => ({ name, pos_profile, user: 'op' });
const request = async (method, options = {}) => {
  calls.push(method + ' ' + (options.params?.doctype ?? ''));
  const p = options.params;
  let result;
  if (options.body) {
    writes.push({ method, body: options.body });
    result = { name: 'NEW', status: 'Open', docstatus: 1, pos_profile: 'A' };
  } else if (method === 'frappe.desk.form.load.getdoctype' && p.doctype === 'POS Closing Entry') {
    // As the dev server answered on 2026-11-26 after the POS Next uninstall.
    if (!closable) return new Response(JSON.stringify({ exc_type: 'DoesNotExistError', _server_messages: JSON.stringify([JSON.stringify({ message: 'DocType Sales Invoice Reference not found' })]) }), { status: 404 });
    return new Response(JSON.stringify({ docs: [{ name: 'POS Closing Entry' }] }));
  } else if (method === 'frappe.desk.form.load.getdoctype') return new Response(JSON.stringify({ docs: [{ name: 'POS Opening Entry Detail', fields: [{ fieldname: 'opening_amount', fieldtype: 'Currency', options: 'company:company_currency', precision: '2' }] }] }));
  else if (method.endsWith('.check_opening_entry')) result = entries;
  else if (method.endsWith('.get_invoices') || p?.doctype === 'POS Settings') throw Error('POS Settings must not be read');
  else if (method === 'frappe.client.get_time_zone') result = { time_zone: 'Europe/Sofia' };
  else if (method === 'frappe.auth.get_logged_user') result = 'op';
  else if (method === 'frappe.client.has_permission') result = { has_permission: p.perm_type !== 'read' || entryRead };
  else if (method === 'frappe.client.get_list') result = occupants;
  else if (method === 'frappe.client.get_value') result = { Company: { default_currency: 'EUR' }, Currency: { symbol: '€' }, 'Mode of Payment': { type: JSON.parse(p.filters).name === 'Card' ? 'Bank' : 'Cash' } }[p.doctype];
  else if (p.doctype === 'POS Profile') result = { name: p.name, disabled: 0, company: 'C', applicable_for_users: [], payments: [{ mode_of_payment: 'Cash' }, { mode_of_payment: 'Card' }] };
  else result = { name: p.name, user: 'op', pos_profile: 'A', status: 'Open', docstatus: 1, period_start_date: '2026-11-25 08:00:00',
    balance_details: [{ mode_of_payment: 'Cash', opening_amount: 20 }, { mode_of_payment: 'Card', opening_amount: 0 }] };
  return new Response(JSON.stringify({ message: result }));
};
const erp = { Failure, ErpRejection, erpRejection, expired: () => new Failure(401, 'expired'), deskCsrf: async () => 'csrf', request,
  message: async r => { if (!r.ok) throw new Failure(r.status, 'rejected'); return (await r.json()).message; } };
const money = load('../src/lib/pos/decimal.ts', {});
const closing = load('../src/server/entry-closing.ts', { './erp': erp, '@/lib/pos/decimal': money, '@/lib/terminal': load('../src/lib/terminal.ts', {}) });
const opening = load('../src/server/entry-opening.ts', { './erp': erp, '@/lib/pos/decimal': money, './entry-closing': closing });
const native = load('../src/server/native.ts', { './erp': erp, './entry-opening': opening, '@/lib/terminal': {} });
const till = (name = 'A') => native.nativeTill('sid', 'op', name);
const blocked = async name => { const t = await till(name); assert.equal(t.blocked, true); assert.equal(t.shift, null); };

let result = await till();
assert.equal(result.blocked, false); assert.equal(result.shift, null);
entries = [entry('OPEN')]; occupants = [{ user: 'op' }];
result = await till();
assert.deepEqual([result.shift.id, result.shift.amount], ['OPEN', '20.00']);
assert.equal(await native.ownOpenRegister('sid', 'op'), 'A');
entryRead = false; await blocked(); entryRead = true;
entries = [entry('OPEN'), entry('TWICE')]; await blocked();
entries = [entry('OPEN'), entry('OTHER', 'B')]; assert.equal(await native.ownOpenRegister('sid', 'op'), undefined);
entries = [entry('OTHER', 'B')]; occupants = []; await blocked();
entries = []; occupants = [{ user: 'someone' }]; await blocked();
occupants = [];

const open = () => opening.openEntry('sid', 'csrf', { name: 'A', company: 'C' }, '30.00');
// Opening stays refused while ERPNext cannot load POS Closing Entry, with its own reason.
closable = false;
await assert.rejects(open, e => e instanceof ErpRejection && e.status === 503 && e.exception === 'DoesNotExistError' &&
  e.detail === 'DocType Sales Invoice Reference not found' && e.context === opening.OPENING_BLOCKED);
closable = true; entries = [entry('OTHER', 'B')]; await assert.rejects(open, e => e.status === 409);
entries = []; occupants = [{ user: 'someone' }]; await assert.rejects(open, e => e.status === 409);
assert.equal(writes.length, 0);
occupants = [];
assert.equal(await open(), 'NEW');
assert.equal(writes.length, 1);
assert.equal(writes[0].method, 'erpnext.selling.page.point_of_sale.point_of_sale.create_opening_voucher');
assert.deepEqual(writes[0].body.balance_details, [{ mode_of_payment: 'Cash', opening_amount: '30.00' }, { mode_of_payment: 'Card', opening_amount: '0' }]);
assert.ok(!calls.some(call => /pos_next|Shift/.test(call)), 'Only core document types are used');
console.log('PASS core entries: detection, conflicts, restoration, guarded opening. No network.');
