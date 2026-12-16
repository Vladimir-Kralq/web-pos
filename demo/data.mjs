// Invented data for the demo ERP. Every company, person, barcode and amount is fictional.
import { createHash } from 'node:crypto';

export const ZONE = 'Europe/Sofia';
export const operators = [
  { name: 'demo@example.com', full_name: 'Мария Демо', password: 'demo' },
  { name: 'ivan@example.com', full_name: 'Иван Пример', password: 'demo' },
];
export const registers = ['Каса 1', 'Каса 2'];
export const company = 'Нота Демо ООД';
const currency = 'EUR';
export const account = label => `${label} - НД`;
export const taxTemplate = account('ДДС 20%');
export const round = n => Math.round((n + Number.EPSILON) * 100) / 100;
const roles = ['Sales User', 'POS Operator'];

// Local date and time in the demo ERP's time zone: "2026-12-16 18:30:00".
export const stamp = (date = new Date()) => new Intl.DateTimeFormat('sv-SE', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(date);

// code, name, price with VAT, unit, barcode (prefix 200 is for in-store use)
const items = [
  ['KAF-1001', 'Кафе на зърна, 1 кг', 22.08, 'Nos', '2000000010014'],
  ['KAF-1002', 'Кафе мляно, 250 г', 6.24, 'Nos', '2000000010021'],
  ['CHA-2001', 'Чай от лайка, 20 пакетчета', 2.52, 'Nos', '2000000020013'],
  ['CHA-2002', 'Зелен чай, 20 пакетчета', 3.12, 'Nos', '2000000020020'],
  ['VOD-3001', 'Минерална вода, 0,5 л', 0.54, 'Nos', '2000000030012'],
  ['SOK-3002', 'Портокалов сок, 1 л', 2.82, 'Nos', '2000000030029'],
  ['ZAH-4001', 'Захар на пакетчета, 1 кг', 3.48, 'Nos', '2000000040011'],
  ['SHO-4002', 'Шоколад с лешници, 100 г', 1.98, 'Nos', '2000000040028'],
  ['YAB-5001', 'Ябълки, насипни', 2.4, 'Kg', ''],
  ['CUP-6001', 'Картонени чаши, 50 бр.', 4.2, 'Nos', ''],
];

export function buildInvoice(lines, extra) {
  const gross = round(lines.reduce((sum, row) => sum + round(row.qty * row.rate), 0)), net = round(gross / 1.2);
  return { doctype: 'Sales Invoice', company, customer: 'Клиент на дребно', currency, party_account_currency: currency, debit_to: account('Клиенти'),
    selling_price_list: 'Цени на дребно', taxes_and_charges: taxTemplate, is_pos: 0, is_created_using_pos: 0, update_stock: 1, is_return: 0,
    items: lines.map(row => ({ ...row, amount: round(row.qty * row.rate) })), total_qty: lines.reduce((sum, row) => sum + row.qty, 0),
    taxes: [{ ...taxRow, tax_amount: round(gross - net), tax_amount_after_discount_amount: round(gross - net) }],
    net_total: net, total_taxes_and_charges: round(gross - net), grand_total: gross, rounded_total: gross, ...extra };
}
export const taxRow = { charge_type: 'On Net Total', account_head: account('ДДС продажби'), description: 'ДДС 20%', rate: 20, included_in_print_rate: 1, cost_center: account('Основен') };

export function createData() {
  const store = new Map();
  const table = type => store.get(type) ?? store.set(type, new Map()).get(type);
  const put = (type, doc) => { const row = { doctype: type, modified: stamp(), ...doc }; table(type).set(doc.name, row); return row; };

  put('Company', { name: company, default_currency: currency, default_income_account: account('Приходи'), default_expense_account: account('Себестойност'), cost_center: account('Основен') });
  put('Currency', { name: currency, symbol: '€', number_format: '#.###,##' });
  for (const label of ['Клиенти', 'Каса', 'Картови плащания', 'Приходи', 'Себестойност', 'ДДС продажби']) {
    put('Account', { name: account(label), company, account_currency: currency, account_type: label === 'Каса' ? 'Cash' : label === 'Картови плащания' ? 'Bank' : '', disabled: 0, is_group: 0 });
  }
  put('Sales Taxes and Charges Template', { name: taxTemplate, company, disabled: 0, taxes: [taxRow] });
  for (const [name, type, label] of [['Cash', 'Cash', 'Каса'], ['Card', 'Bank', 'Картови плащания']]) {
    put('Mode of Payment', { name, type, enabled: 1, accounts: [{ company, default_account: account(label) }] });
  }
  put('Price List', { name: 'Цени на дребно', enabled: 1, selling: 1, currency });
  put('UOM', { name: 'Nos', enabled: 1, must_be_whole_number: 1 });
  put('UOM', { name: 'Kg', enabled: 1, must_be_whole_number: 0 });
  for (const { name, full_name } of operators) put('User', { name, full_name, enabled: 1, roles: roles.map(role => ({ role })) });
  registers.forEach((name, i) => put('POS Profile', { name, company, customer: 'Клиент на дребно', currency, warehouse: account('Магазин'), disabled: 0,
    selling_price_list: 'Цени на дребно', taxes_and_charges: taxTemplate, cost_center: account('Основен'),
    applicable_for_users: operators.slice(0, i ? 1 : 2).map(o => ({ user: o.name })), payments: [{ mode_of_payment: 'Cash' }, { mode_of_payment: 'Card' }] }));
  for (const [name, item_name, price, stock_uom, barcode] of items) {
    put('Item', { name, item_code: name, item_name, description: item_name, stock_uom, sales_uom: stock_uom, disabled: 0, is_sales_item: 1, has_variants: 0, is_fixed_asset: 0, is_stock_item: 1,
      uoms: [{ uom: stock_uom, conversion_factor: 1 }], barcodes: barcode ? [{ barcode, uom: stock_uom }] : [] });
    put('Item Price', { name: `${name}-PRICE`, item_code: name, uom: stock_uom, currency, price_list: 'Цени на дребно', selling: 1, price_list_rate: price });
  }

  // Earlier sales for the history screen.
  const catalog = [...table('Item').values()], priceOf = code => table('Item Price').get(`${code}-PRICE`).price_list_rate;
  let seed = 7, invoices = 0, payments = 0;
  const next = n => (seed = (seed * 48271) % 2147483647) % n;
  const year = stamp().slice(0, 4);
  const invoiceName = () => `SINV-${year}-${String(++invoices).padStart(5, '0')}`, paymentName = () => `PAY-${year}-${String(++payments).padStart(5, '0')}`;
  for (let i = 0; i < 18; i++) {
    const [date, time] = stamp(new Date(Date.now() - (18 - i) * 7 * 3600_000)).split(' ');
    const chosen = [...new Set(Array.from({ length: 1 + next(4) }, () => catalog[next(catalog.length)]))];
    const remarks = `Nota POS ${createHash('sha256').update('demo-' + i).digest('hex')} · Shift DEMO`;
    const invoice = put('Sales Invoice', buildInvoice(chosen.map(item => ({ item_code: item.name, item_name: item.item_name, uom: item.stock_uom, qty: 1 + next(3), rate: priceOf(item.name), warehouse: account('Магазин') })),
      { name: invoiceName(), owner: operators[0].name, creation: `${date} ${time}`, posting_date: date, posting_time: time, docstatus: 1, outstanding_amount: 0, remarks }));
    const card = next(2) === 1;
    put('Payment Entry', { name: paymentName(), owner: operators[0].name, docstatus: 1, payment_type: 'Receive', mode_of_payment: card ? 'Card' : 'Cash',
      remarks: `${remarks} · ${card ? 'card' : 'cash'}`, paid_from_account_currency: currency, paid_amount: invoice.grand_total,
      references: [{ reference_doctype: 'Sales Invoice', reference_name: invoice.name, allocated_amount: invoice.grand_total }] });
  }
  const counters = new Map();
  return { table, put, invoiceName, paymentName, numbered: prefix => { counters.set(prefix, (counters.get(prefix) ?? 0) + 1); return `${prefix}-${year}-${String(counters.get(prefix)).padStart(4, '0')}`; } };
}
