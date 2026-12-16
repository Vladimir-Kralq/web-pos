import assert from "node:assert/strict";
import { test } from "node:test";
import { loadTypeScript, mockSalesModules } from "./mock-sales-modules.mjs";

const mark='Nota POS '+'1'.repeat(64)+' · Shift A1';
const operator={user:'cashier',sid:'fake'};
const invoice=(name,extra)=>({name,owner:'cashier',remarks:mark,posting_date:'2026-11-25',posting_time:'09:10:11',
 currency:'EUR',grand_total:10,outstanding_amount:0,docstatus:1,...extra});
const rows=[invoice('MIXED-1'),invoice('CASH-1',{outstanding_amount:5}),invoice('DRAFT-1',{docstatus:0,outstanding_amount:10})];
const foreign=invoice('OTHER-1',{owner:'another'});
let sessionUser='cashier', calls=[], detailReads=0;
const erp={
 async read(method,params){
  calls.push([method,params]);
  if(method==='frappe.auth.get_logged_user')return sessionUser;
  assert.equal(method,'frappe.client.get_list');
  const filters=JSON.parse(params.filters);
  if(params.doctype==='Sales Invoice'){
   assert.ok(filters.some(row=>row[0]==='owner'&&row[2]==='cashier'));
   const name=filters.find(row=>row[0]==='name'&&row[1]==='=')?.[2];
   if(name==='OTHER-1')return [foreign]; // Even an incorrect upstream list cannot leak this document.
   return name?rows.filter(row=>row.name===name):[...rows,foreign];
  }
  if(params.doctype==='Payment Entry Reference'){
   assert.equal(params.parent,'Payment Entry');
   const names=filters.find(row=>row[0]==='reference_name')[2];
   assert.ok(!names.includes('OTHER-1'));
   return [
    {parent:'PE-CASH',reference_name:'MIXED-1',allocated_amount:2},
    {parent:'PE-CASH',reference_name:'MIXED-1',allocated_amount:3},
    {parent:'PE-CARD',reference_name:'MIXED-1',allocated_amount:5},
    {parent:'PE-PART',reference_name:'CASH-1',allocated_amount:5},
    {parent:'PE-VOID',reference_name:'CASH-1',allocated_amount:3},
    {parent:'PE-OTHER',reference_name:'OTHER-1',allocated_amount:500},
   ].filter(r=>names.includes(r.reference_name)||r.parent==='PE-OTHER');
  }
  if(params.doctype==='Payment Entry'){
   const names=filters.find(row=>row[0]==='name')[2];
   assert.ok(!names.includes('PE-OTHER'));
   return names.map(name=>({name,docstatus:name==='PE-VOID'?2:1,payment_type:'Receive',
     mode_of_payment:name==='PE-CARD'||name==='PE-VOID'?'Card':'Cash',
     remarks:mark+' · '+(name==='PE-CARD'||name==='PE-VOID'?'card':'cash'),paid_from_account_currency:'EUR'}));
  }
  if(params.doctype==='Mode of Payment')return [{name:'Cash',type:'Cash'},{name:'Card',type:'Bank'}];
  throw Error(params.doctype);
 },
 async get(type,name){
  detailReads++;
  assert.equal(type,'Sales Invoice');
  return {...rows.find(row=>row.name===name),items:[{item_code:'Coffee',qty:2,uom:'Nos',rate:5,amount:10}]};
 },
};
class Failure extends Error{constructor(status,message){super(message);this.status=status;}}
mockSalesModules((id, parent) => {
  if (id === "./sales-native" && parent.endsWith("/sales-history.ts"))
    return { salesErp: () => erp, cents: amount => Math.round(amount * 100) };
  if (id === "./erp" || id === "@/server/erp") return { Failure, expired: () => new Failure(401, "expired") };
  if (id === "@/server/session") return { current: async () => operator };
});
const { GET } = loadTypeScript("../../src/app/api/pos/history/route.ts");
const call = query => GET(new Request("http://localhost/api/pos/history?" + query));

test("sales history filters, payment allocations and operator isolation", async () => {
 const res=await call(''); assert.equal(res.status,200); assert.match(res.headers.get('cache-control'),/no-store/);
 const page=await res.json();
 assert.deepEqual(page.sales.map(i=>[i.document,i.method,i.status]),[['MIXED-1','mixed','paid'],['CASH-1','cash','partial'],['DRAFT-1',null,'draft']]);
 assert.equal((await (await call('method=mixed&from=2026-11-25&to=2026-11-25&q=MIX')).json()).sales.length,1);
 const filters=JSON.parse(calls.find(([m,p])=>m==='frappe.client.get_list'&&p.filters.includes('2026-11-25'))[1].filters);
 assert.ok(filters.some(row=>row[0]==='name'&&row[2]==='%MIX%'));
 assert.ok(filters.some(row=>row[0]==='posting_date'&&row[1]==='<='));
 assert.equal((await call('from=2026-02-31')).status,400);
 const detail=await (await call('document=MIXED-1')).json();
 assert.equal(detail.items[0].amountCents,1000);assert.equal(detail.payments[0].amountCents,500);
 assert.equal((await call('document=OTHER-1')).status,404);assert.equal(detailReads,1);
 sessionUser='another';assert.equal((await call('')).status,401);
});
