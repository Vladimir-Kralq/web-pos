// A small stand-in for ERPNext: the subset of its HTTP API that this POS uses, kept in memory.
// For demonstration only. It listens on loopback and forgets everything when it stops.
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { account, buildInvoice, company, createData, operators, round, stamp, taxRow, taxTemplate, ZONE } from './data.mjs';

class Fault extends Error { constructor(status, type, message) { super(message); this.status = status; this.type = type; } }
const invalid = message => new Fault(417, 'ValidationError', message);
const json = (value, fallback) => value ? JSON.parse(value) : fallback;
const normalise = filters => (Array.isArray(filters) ? filters : Object.entries(filters).map(([k, v]) => Array.isArray(v) ? [k, ...v] : [k, '=', v]));

function matches(doc, filter) {
  const [field, op, wanted] = filter.slice(-3), actual = doc[field], text = v => String(v ?? '').toLowerCase();
  switch (op) {
    case '=': return String(actual ?? '') === String(wanted ?? '');
    case '!=': return String(actual ?? '') !== String(wanted ?? '');
    case '>=': return actual >= wanted;
    case '<=': return actual <= wanted;
    case 'in': return wanted.includes(actual);
    case 'is': return (actual === undefined || actual === null || actual === '') === (wanted === 'not set');
    case 'like': return new RegExp(`^${text(wanted).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`, 's').test(text(actual));
    default: throw invalid(`Unsupported filter ${op}`);
  }
}

const fields = (names, extra = {}) => names.split(' ').map(fieldname => ({ fieldname, fieldtype: 'Data', ...extra[fieldname] }));
const tableOf = options => ({ fieldtype: 'Table', options });
const metadata = {
  'POS Profile': [{ name: 'POS Profile', fields: [] }],
  'POS Closing Entry': [{ name: 'POS Closing Entry', is_submittable: 1, fields: [] }],
  'POS Opening Entry': [{ name: 'POS Opening Entry', is_submittable: 1, fields: [] },
    { name: 'POS Opening Entry Detail', fields: [{ fieldname: 'opening_amount', fieldtype: 'Currency', precision: '2', options: 'company:company_currency' }] }],
  'Payment Entry': [{ name: 'Payment Entry', is_submittable: 1, fields: fields('remarks custom_remarks references mode_of_payment paid_from paid_to paid_amount received_amount') }],
  'Sales Invoice': [{ name: 'Sales Invoice', is_submittable: 1, fields: fields('is_pos company customer customer_name currency selling_price_list remarks grand_total outstanding_amount items taxes update_stock debit_to ' +
      'taxes_and_charges tax_category posting_date due_date conversion_rate plc_conversion_rate price_list_currency cost_center set_warehouse is_created_using_pos party_account_currency',
    { items: tableOf('Sales Invoice Item'), taxes: tableOf('Sales Taxes and Charges') }) },
  { name: 'Sales Invoice Item', fields: fields('item_code item_name description uom stock_uom qty warehouse rate price_list_rate conversion_factor income_account expense_account cost_center') },
  { name: 'Sales Taxes and Charges', fields: fields('charge_type account_head description rate tax_amount included_in_print_rate cost_center') }],
};

export function createErp() {
  const data = createData(), { table, put } = data, sessions = new Map();
  const get = (type, name) => { const doc = table(type).get(name); if (!doc) throw new Fault(404, 'DoesNotExistError', `${type} ${name} not found`); return doc; };
  const rows = type => type === 'Payment Entry Reference'
    ? [...table('Payment Entry').values()].flatMap(doc => (doc.references ?? []).map(row => ({ ...row, parent: doc.name, parenttype: 'Payment Entry' })))
    : [...table(type).values()];
  function list(q) {
    const filters = normalise(json(q.get('filters'), [])), order = (q.get('order_by') || 'modified desc').split(',').map(part => part.trim().split(/\s+/));
    const found = rows(q.get('doctype')).filter(doc => filters.every(f => matches(doc, f)));
    found.sort((a, b) => { for (const [key, dir] of order) if (a[key] !== b[key]) return (a[key] > b[key] ? 1 : -1) * (dir === 'desc' ? -1 : 1); return 0; });
    const start = Number(q.get('limit_start') || 0), length = Number(q.get('limit_page_length') ?? 20);
    return found.slice(start, length ? start + length : undefined).map(row => Object.fromEntries(json(q.get('fields'), ['name']).map(f => [f, row[f] ?? null])));
  }
  const openEntries = filter => rows('POS Opening Entry').filter(doc => doc.docstatus === 1 && doc.status === 'Open' && filter(doc));

  function openShift(body, user) {
    const profile = get('POS Profile', body.pos_profile);
    if (!profile.applicable_for_users.some(r => r.user === user)) throw new Fault(403, 'PermissionError', 'Not permitted');
    if (openEntries(doc => doc.user === user || doc.pos_profile === profile.name).length) throw invalid('A shift is already open');
    return put('POS Opening Entry', { name: data.numbered('SHIFT'), docstatus: 1, status: 'Open', user, pos_profile: profile.name, company, period_start_date: stamp(),
      pos_closing_entry: null, balance_details: body.balance_details.map(r => ({ mode_of_payment: r.mode_of_payment, opening_amount: Number(r.opening_amount) })) });
  }
  function searchItems(q) {
    const term = (q.get('search_term') || '').toLowerCase(), start = Number(q.get('start')), length = Number(q.get('page_length'));
    const found = rows('Item').filter(item => [item.name, item.item_name, ...item.barcodes.map(b => b.barcode)].some(v => v.toLowerCase().includes(term)));
    return { items: found.slice(start, start + length).map(item => ({ item_code: item.name })) };
  }
  function insert(doc, user) {
    const [date, time] = stamp().split(' '), base = { owner: user, docstatus: 0, creation: `${date} ${time}`, modified: randomBytes(6).toString('hex') };
    if (doc.doctype === 'Sales Invoice') {
      if (!doc.items?.length) throw new Fault(417, 'MandatoryError', 'items');
      for (const row of doc.items) get('Item', row.item_code);
      const invoice = buildInvoice(doc.items, { ...doc, ...base, name: data.invoiceName(), posting_time: time });
      // Totals and taxes always come from the ERP, never from the request.
      const totals = buildInvoice(doc.items, {});
      for (const key of ['items', 'taxes', 'net_total', 'grand_total', 'rounded_total', 'total_taxes_and_charges', 'total_qty']) invoice[key] = totals[key];
      invoice.outstanding_amount = invoice.grand_total;
      return put('Sales Invoice', invoice);
    }
    if (doc.doctype === 'Payment Entry') return put('Payment Entry', { unallocated_amount: 0, paid_from_account_currency: 'EUR', paid_to_account_currency: 'EUR', ...doc, ...base, name: data.paymentName() });
    if (doc.doctype === 'POS Closing Entry') {
      const opening = get('POS Opening Entry', doc.pos_opening_entry);
      if (opening.user !== user || opening.status !== 'Open') throw invalid('The shift is not open');
      return put('POS Closing Entry', { ...doc, ...base, name: data.numbered('CLOSE') });
    }
    throw invalid(`Cannot insert ${doc.doctype}`);
  }
  function submit({ doctype, name, modified }) {
    const doc = get(doctype, name);
    if (doc.docstatus !== 0 || doc.modified !== modified) throw invalid('The document has changed');
    if (doctype === 'Payment Entry') for (const ref of doc.references) {
      const invoice = get('Sales Invoice', ref.reference_name);
      if (ref.allocated_amount > invoice.outstanding_amount) throw invalid('Allocated amount exceeds the outstanding amount');
      invoice.outstanding_amount = round(invoice.outstanding_amount - ref.allocated_amount);
    }
    if (doctype === 'POS Closing Entry') Object.assign(get('POS Opening Entry', doc.pos_opening_entry), { status: 'Closed', pos_closing_entry: doc.name });
    doc.docstatus = 1;
    return doc;
  }
  function paymentFor(q) {
    const invoice = get('Sales Invoice', q.get('dn')), amount = Number(q.get('party_amount'));
    return { company: invoice.company, party_type: 'Customer', party: invoice.customer, payment_type: 'Receive', paid_from: invoice.debit_to, paid_to: get('Account', q.get('bank_account')).name,
      paid_from_account_currency: 'EUR', paid_to_account_currency: 'EUR', source_exchange_rate: 1, target_exchange_rate: 1, posting_date: stamp().slice(0, 10), reference_date: stamp().slice(0, 10),
      paid_amount: amount, received_amount: amount, references: [{ reference_doctype: 'Sales Invoice', reference_name: invoice.name, allocated_amount: invoice.outstanding_amount,
        total_amount: invoice.grand_total, outstanding_amount: invoice.outstanding_amount }] };
  }
  function itemDetails(args) {
    const item = get('Item', args.item_code), rate = get('Item Price', `${item.name}-PRICE`).price_list_rate;
    return { item_name: item.item_name, description: item.description, stock_uom: item.stock_uom, price_list_rate: rate, rate,
      income_account: account('Приходи'), expense_account: account('Себестойност'), cost_center: account('Основен') };
  }

  const pos = 'erpnext.selling.page.point_of_sale.point_of_sale.';
  const reads = {
    'frappe.auth.get_logged_user': (_, user) => user,
    'frappe.client.get': q => get(q.get('doctype'), q.get('name')),
    'frappe.client.get_list': q => list(q),
    'frappe.client.get_value': q => {
      const filters = normalise(json(q.get('filters'), {})), doc = rows(q.get('doctype')).find(d => filters.every(f => matches(d, f)));
      return Object.fromEntries(json(q.get('fieldname'), []).map(f => [f, doc?.[f] ?? null]));
    },
    'frappe.client.has_permission': () => ({ has_permission: true }),
    'frappe.client.get_time_zone': () => ({ time_zone: ZONE }),
    [pos + 'check_opening_entry']: (_, user) => openEntries(doc => doc.user === user).map(({ name, pos_profile }) => ({ name, pos_profile })),
    [pos + 'get_items']: q => searchItems(q),
    [pos + 'search_for_serial_or_batch_or_barcode_number']: q => {
      const item = rows('Item').find(i => i.barcodes.some(b => b.barcode === q.get('search_value')));
      return item ? { item_code: item.name } : {};
    },
    'erpnext.accounts.party.get_party_details': () => ({ customer_name: 'Клиент на дребно', debit_to: account('Клиенти'), party_account_currency: 'EUR', due_date: stamp().slice(0, 10), taxes_and_charges: taxTemplate }),
    'erpnext.controllers.accounts_controller.get_taxes_and_charges': () => [taxRow],
    'erpnext.stock.get_item_details.get_item_details': q => itemDetails(json(q.get('args'))),
    'erpnext.accounts.doctype.payment_entry.payment_entry.get_payment_entry': q => paymentFor(q),
  };
  const writes = {
    [pos + 'create_opening_voucher']: openShift,
    'frappe.client.insert': (body, user) => insert(body.doc, user),
    'frappe.client.submit': body => submit(body.doc),
  };

  return http.createServer(async (req, res) => {
    const reply = (status, body, type = 'application/json; charset=utf-8', headers = {}) => { res.writeHead(status, { 'Content-Type': type, ...headers }); res.end(body); };
    const send = (value, status = 200, headers) => reply(status, JSON.stringify(value), undefined, headers);
    try {
      let raw = '';
      for await (const chunk of req) { raw += chunk; if (raw.length > 1e6) throw new Fault(413, 'ValidationError', 'Too large'); }
      const body = json(raw, {}), url = new URL(req.url, 'http://demo'), path = decodeURIComponent(url.pathname), method = path.replace('/api/method/', '');
      if (method === 'login') {
        const operator = operators.find(o => o.name === body.usr && o.password === body.pwd);
        if (!operator) return send({ exc_type: 'AuthenticationError', message: 'Invalid login credentials' }, 401);
        const sid = randomBytes(16).toString('hex');
        sessions.set(sid, { user: operator.name, csrf: randomBytes(16).toString('hex') });
        return send({ message: 'Logged In' }, 200, { 'Set-Cookie': `sid=${sid}; HttpOnly; Path=/; SameSite=Lax` });
      }
      const sid = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie ?? '')?.[1], session = sessions.get(sid);
      if (method === 'logout') { sessions.delete(sid); return send({ message: 'Logged Out' }); }
      if (!session) return send({ exc_type: 'AuthenticationError' }, 401);
      if (path === '/desk') return reply(200, `<script>\nfrappe.boot = ${JSON.stringify({ time_zone: { system: ZONE } })};\nfrappe.csrf_token = "${session.csrf}";\n</script>`, 'text/html; charset=utf-8');
      if (req.method === 'POST' && req.headers['x-frappe-csrf-token'] !== session.csrf) return send({ exc_type: 'CSRFTokenError' }, 403);
      if (method === 'frappe.desk.form.load.getdoctype') return send({ docs: metadata[url.searchParams.get('doctype')] ?? [] });
      if (req.method === 'GET' && Object.hasOwn(reads, method)) return send({ message: reads[method](url.searchParams, session.user) });
      if (req.method === 'POST' && Object.hasOwn(writes, method)) return send({ message: writes[method](body, session.user) });
      if (req.method === 'POST' && path.startsWith('/api/resource/')) return send({ data: insert({ ...body, doctype: path.slice('/api/resource/'.length) }, session.user) });
      throw new Fault(404, 'DoesNotExistError', 'Not found');
    } catch (error) {
      if (!(error instanceof Fault)) console.error('[demo ERP]', req.method, req.url.slice(0, 200), error);
      const message = error instanceof Fault ? error.message : 'Server error';
      if (!res.headersSent) send({ exc_type: error.type ?? 'ServerError', _server_messages: JSON.stringify([JSON.stringify({ message })]) }, error.status ?? 500);
    }
  });
}
