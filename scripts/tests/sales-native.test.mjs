import assert from "node:assert/strict";
import { test } from "node:test";
import { loadTypeScript, mockSalesModules } from "./mock-sales-modules.mjs";

class Failure extends Error { constructor(status,message){super(message);this.status=status;} }
const invoiceFields=['is_pos','company','pos_profile','customer','currency','selling_price_list','remarks','grand_total','outstanding_amount','update_stock','debit_to','taxes_and_charges'];
const fields=names=>names.split(' ').map(fieldname=>({fieldname,fieldtype:'Data'}));
const profile={name:'POS',company:'Example',customer:'Walk-in',currency:'EUR',warehouse:'WH',selling_price_list:'List',
 taxes_and_charges:'VAT', disable_rounded_total:1,payments:[{mode_of_payment:'Cash'}]};
const docMap={
 'Company':{default_currency:'EUR',default_income_account:'Sales',cost_center:'Main'},
 'Sales Taxes and Charges Template':{company:'Example'},
 'POS Profile':profile,'Price List':{enabled:1,selling:1,currency:'EUR'},
 'Mode of Payment':{name:'Cash',type:'Cash',enabled:1,accounts:[{company:'Example',default_account:'Cash account'}]},
 'Account':{company:'Example',account_currency:'EUR'},
 'Item':{name:'Coffee',is_stock_item:1,item_name:'Coffee',description:'Coffee item',is_sales_item:1,stock_uom:'Nos'},'UOM':{name:'Nos',must_be_whole_number:1,enabled:1},
};
let behavior='missing', methods=[], catalogPrice=250;
const ok=value=>Response.json({message:value});
const request=async(method,{params,body})=>{
 assert.equal(body,undefined); methods.push(method);
 switch(method) {
 case 'frappe.auth.get_logged_user':return ok('cashier');
 case 'frappe.client.get':return ok(docMap[params.doctype]);
 case 'frappe.client.get_single_value':
  if(behavior==='sales')return ok('Sales Invoice');
  return Response.json({exc_type:'ValidationError',_server_messages:JSON.stringify([JSON.stringify({message:behavior==='unrelated'?'Unrelated validation error':'Field <b>invoice_type</b> does not exist on POS Settings'})])},{status:behavior==='403'?403:417});
 case 'frappe.desk.form.load.getdoctype':{
  if(params.doctype==='Payment Entry')return Response.json({docs:[{name:'Payment Entry',is_submittable:1,
    fields:fields('remarks custom_remarks references mode_of_payment paid_from paid_to paid_amount received_amount')}]});
  const type='Sales Invoice';
  assert.equal(params.doctype,type);
  return Response.json({docs:[
   {name:type,is_submittable:behavior==='unsubmittable'?0:1,fields:[
    ...invoiceFields.map(fieldname=>({fieldname,fieldtype:'Data'})),
    {fieldname:'naming_series',fieldtype:'Select',options:'ACC-PSINV-.YYYY.-',reqd:1},
    ...fields('posting_date due_date conversion_rate price_list_currency plc_conversion_rate debit_to'),...(type==='Sales Invoice'?fields('is_created_using_pos'):[]),
    ...['items','payments','taxes'].map(fieldname=>({fieldname,fieldtype:'Table',options:fieldname+'-child'}))]},
   {name:'items-child',fields:[...fields('item_code uom qty warehouse rate price_list_rate conversion_factor'), ...fields('item_name description income_account cost_center').map(field=>({...field,reqd:1}))]},
   {name:'payments-child',fields:fields(behavior==='no-payment-type'?'mode_of_payment account amount':'mode_of_payment account amount type')},
   {name:'taxes-child',fields:fields('charge_type account_head rate tax_amount included_in_print_rate')},
  ]});}
 case 'erpnext.accounts.party.get_party_details':return ok({debit_to:'Debtors'});
 case 'erpnext.controllers.accounts_controller.get_taxes_and_charges':return ok([{charge_type:'On Net Total',account_head:'VAT',rate:20,tax_amount:0,included_in_print_rate:1}]);
 case 'frappe.client.has_permission':return ok({has_permission:behavior!=='denied-right'});
 case 'erpnext.selling.page.point_of_sale.point_of_sale.get_items':return ok({items:[{item_code:'Coffee'}]});
 case 'frappe.client.get_list':return ok([{uom:'Nos',price_list_rate:2.5}]);
 case 'erpnext.stock.get_item_details.get_item_details':
  assert.equal(params.args,params.ctx); assert.equal(JSON.parse(params.args).item_code,'Coffee');
  return ok({rate:3.75,price_list_rate:4});
 default:throw Error(method);
 }
};
mockSalesModules((id, parent) => {
  if (!parent.endsWith("/src/server/sales-native.ts")) return;
  if (id === "./erp") return { Failure, request, erpOrigin: () => "https://local.invalid" };
  if (id === "./catalog") return {
    readCatalog: async (_sid, _profile, query, scan) => {
      assert.equal(query, "123");
      assert.equal(scan, true);
      return { item: { code: "Coffee", unit: "Nos", priceCents: catalogPrice } };
    },
  };
});
const { prepareNativeSale } = loadTypeScript("../../src/server/sales-native.ts");
const session={sid:'test',user:'cashier'};
const sale={profile:'POS',shift:'SHIFT',currency:'EUR',totalCents:250,lines:[{code:'Coffee',unit:'Nos',priceCents:250,quantityMilli:1000,barcode:'123'}],payment:{method:'cash',receivedCents:250}};
test("standard Sales Invoice schema, stock, tax template and ERP rates", async () => {
 globalThis.fetch=async()=>new Response('frappe.boot = {"time_zone":{"system":"UTC"}};\nfrappe.csrf_token = "csrf";');
 const data=await prepareNativeSale(session,{...sale,shift:'LOCAL',payment:{method:'cash',receivedCents:500}},'marker');
 assert.equal(data.doc.doctype,'Sales Invoice');
 assert.equal(data.doc.is_pos,0); assert.equal(data.doc.update_stock,1);assert.equal(data.doc.is_created_using_pos,0);
 assert.equal(data.doc.items[0].rate,2.5);assert.equal(data.doc.taxes[0].included_in_print_rate,1);
 assert.equal(data.payments[0].cents,250);assert.equal(data.doc.payments,undefined);
 assert.ok(!methods.includes('frappe.client.get_single_value'));
 assert.ok(!methods.includes('erpnext.selling.page.point_of_sale.point_of_sale.check_opening_entry'));
 const quote = await prepareNativeSale(session, sale, "marker", true);
 assert.equal(quote.doc.items[0].rate, 3.75);
 assert.equal(quote.doc.items[0].price_list_rate, 4);
 behavior = "denied-right";
 await assert.rejects(prepareNativeSale(session, sale, "marker", true), { status: 403 });
});
