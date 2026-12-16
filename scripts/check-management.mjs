// Isolated management integration tests. ERP calls are in-memory stubs; no network or writes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const erpModule={exports:{}};
vm.runInNewContext(ts.transpileModule(readFileSync(new URL("../src/server/erp.ts",import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,{module:erpModule,exports:erpModule.exports,require:()=>({}),JSON,String});
const {Failure,ErpRejection,erpRejection,expired}=erpModule.exports;
const env = {};
const decimalModule={exports:{}};
const moneySource=ts.transpileModule(readFileSync(new URL("../src/lib/pos/decimal.ts",import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
new Function("exports",moneySource)(decimalModule.exports);
const calls = [];
const warnings = [];
let denyRead = false, denyReport = false, denyOpening = false, denyClosing = false;
let optionalStatus = 200, closeHold = null, unresolved = false;
let siteCapability={canClose:true,closingGuardVersion:2};
let reconciliationRows=[{mode:"Cash",expected:"10.20",opening:"10.00"}];
const opening = {company:"C",name:"O",user:"cashier",pos_profile:"R",period_start_date:"2026-11-25 08:00:00",status:"Open",docstatus:1,balance_details:[{mode_of_payment:"Cash",opening_amount:"10.00"}]};
const invoice = (name, total, overrides = {}) => ({name,doctype:"POS Invoice",pos_profile:"R",posting_date:"2026-11-25",posting_time:"09:00:00",consolidated_invoice:"",pos_closing_entry:"",owner:"cashier",status:"Paid",docstatus:1,is_pos:1,is_return:0,is_created_using_pos:1,is_consolidated:0,grand_total:total,net_total:total,currency:"EUR",customer:"Walk-in",total_taxes_and_charges:"0.00",total_qty:1,taxes:[],change_amount:"0.00",payments:[{mode_of_payment:"Cash",amount:total,account:"cash-account",type:"Cash",secret:"payment-secret"}],items:[{item_code:"I",item_name:"Item",qty:1,rate:total,amount:total,uom:"Nos",secret:"item-secret"}],secret:"invoice-secret",...overrides});
let docs = [invoice("P-1","0.30",{change_amount:"0.10",account_for_change_amount:"cash-account",payments:[{mode_of_payment:"Cash",amount:"0.40",account:"cash-account",type:"Cash",secret:"payment-secret"}]}),invoice("P-return","-0.10",{is_return:1}),invoice("S-direct","0.20",{doctype:"Sales Invoice"}),invoice("S-consolidated","999.00",{doctype:"Sales Invoice",is_consolidated:1,is_created_using_pos:0}),invoice("P-other","100.00",{pos_profile:"OTHER"})];
const filtersMatch = (doc, filters) => {
  const list = Array.isArray(filters) ? filters : Object.entries(filters).map(([key,value]) => [key,"=",value]);
  return list.every(([key,op,value]) => op === "=" ? doc[key] === value : op === ">=" ? doc[key] >= value : op === "<=" ? doc[key] <= value : op === "like" ? String(doc[key]).includes(String(value).replaceAll("%","")) : op === "is" ? (value === "set") === Boolean(doc[key]) : false);
};
const response = (value, status = 200) => ({ok:status>=200&&status<300,status,value,clone:()=>({json:async()=>value})});
// The POS Closing Entry form as the server answers getdoctype: "missing" is the dev server
// on 2026-11-26 (core child table deleted by the POS Next uninstall).
let closingForm="missing", insertRejection=null, closingDoc=null, remainingShifts=[];
const notFound=message=>response({exc_type:"DoesNotExistError",_server_messages:JSON.stringify([JSON.stringify({message})])},404);
const request = async (method, options = {}) => {
  const p=options.params??{};calls.push({method,...options});
  if(method.endsWith(".capabilities"))return response(siteCapability,optionalStatus);
  if(method.endsWith(".shift_summary"))return response({id:"O",precision:2,unresolvedOrders:unresolved,rows:reconciliationRows});
  if(method.endsWith(".has_permission"))return response({has_permission:p.perm_type==="report"?!denyReport:p.doctype==="POS Opening Entry"?!denyOpening:p.doctype==="POS Closing Entry"?!denyClosing:!denyRead});
  if(method.endsWith(".get_time_zone"))return response({time_zone:"Europe/Sofia"});
  if(method.endsWith(".get_invoices"))throw new Error("POS Settings must not be read through get_invoices");
  if(method==="frappe.desk.form.load.getdoctype"&&p.doctype==="POS Closing Entry")
    return closingForm==="ok"?response({docs:[{name:"POS Closing Entry"}]}):closingForm==="error"?response({exc_type:"InternalError"},500):notFound("DocType Sales Invoice Reference not found");
  if(method==="frappe.auth.get_logged_user")return response("cashier");
  if(method==="frappe.client.insert"&&insertRejection)return insertRejection;
  if(method==="frappe.client.insert"){closingDoc={...options.body.doc,name:"CLOSE-1",docstatus:0};return response(closingDoc);}
  if(method==="frappe.client.submit"){closingDoc={...options.body.doc,docstatus:1};opening.status="Closed";opening.pos_closing_entry=closingDoc.name;return response(closingDoc);}
  if(p.doctype==="POS Closing Entry"&&method.endsWith(".get_list"))return response(closingDoc?[{name:closingDoc.name}]:[]);
  if(p.doctype==="POS Closing Entry"&&method.endsWith(".get"))return response(closingDoc);
  if(method.endsWith(".get_list")) {
    const source=p.doctype==="POS Opening Entry"?[opening]:docs.filter(d=>d.doctype===p.doctype);
    const rows=source.filter(d=>filtersMatch(d,JSON.parse(p.filters??"{}")));
    return response(rows.slice(Number(p.limit_start??0),Number(p.limit_start??0)+Number(p.limit_page_length??20)).map(d=>p.doctype==="POS Opening Entry"?d:{name:d.name}));
  }
  if(method.endsWith(".get") && p.doctype==="POS Profile")return response({payments:[{mode_of_payment:"Cash"},{mode_of_payment:"Card"}]});
  if(method.endsWith(".get")) {
    const doc=p.doctype==="POS Opening Entry"?opening:docs.find(d=>d.doctype===p.doctype&&d.name===p.name);
    if(!doc)throw new Failure(403,"denied");return response(doc);
  }
  if(method.endsWith(".close_shift")) {if(closeHold)await closeHold;return response({id:"C",status:"Submitted",confirmed:true});}
  throw new Error("Unexpected stubbed ERP method: "+method);
};
const compile=file=>ts.transpileModule(readFileSync(new URL(file,import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
const erpStub={Failure,ErpRejection,erpRejection,expired,request,deskCsrf:async()=>"session-csrf",message:async r=>{if(!r.ok)throw new Failure(r.status,"upstream");return r.value;}};
const terminalModule={exports:{}};
new Function("exports",compile("../src/lib/terminal.ts"))(terminalModule.exports);
const entryModule={exports:{}};
vm.runInNewContext(compile("../src/server/entry-closing.ts"),{module:entryModule,exports:entryModule.exports,require:name=>({"server-only":{},"@/lib/pos/decimal":decimalModule.exports,"@/lib/terminal":terminalModule.exports,"./erp":erpStub})[name],Date,Intl});
const sandboxModule={exports:{}};
const source=ts.transpileModule(readFileSync(new URL("../src/server/register-management.ts",import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
vm.runInNewContext(source,{module:sandboxModule,exports:sandboxModule.exports,require:name=>{
  if(name==="server-only")return {};
  if(name==="@/lib/pos/decimal")return decimalModule.exports;
  if(name==="./entry-opening")return {ownEntryShifts:async()=>remainingShifts};
  if(name==="./erp")return erpStub;
  if(name==="./entry-closing")return entryModule.exports;
  if(name==="./terminal")return {workflow:async(s,register)=>{s.selected=register??"R";s.shift="O";return {name:"Cashier Full Name",registers:[{name:"R",company:"C"},{name:"OTHER",company:"C"}],till:{name:s.selected,precision:2,blocked:false,shift:{id:"O",amount:"10.00"}}};}};
  throw new Error("Unexpected import: "+name);
},console:{warn:(...args)=>warnings.push(args)},process:{env},URLSearchParams,Date,Intl});
const management=sandboxModule.exports.management;
const s={sid:"stub",user:"cashier",selected:"R",shift:"original"};
const query=(values={})=>new URLSearchParams({register:"R",...values});
const history=(values={})=>management(s,query({view:"history",from:"2026-11-25",to:"2026-11-25",...values}));
const rejected=(task,status)=>assert.rejects(task,error=>error.status===status);
const {minor,decimal,closeShift}=sandboxModule.exports;
assert.equal(decimal(minor("900719925474.19",2)+minor("0.01",2),2),"900719925474.20");
assert.equal(decimal(minor("-1.005",2),2),"-1.01");
assert.equal(decimal(minor("0.30000000000000004",2),2),"0.30");
assert.equal(decimal(minor("1e-7",9),9),"0.000000100");
await management(s,query({view:"health",register:"OTHER"}));
assert.equal(s.selected,"R");assert.equal(s.shift,"original");
const result=await history();assert.equal(result.total,3);assert.equal(result.totalAmount,"0.40");assert.equal(result.pageTotal,"0.40");assert.equal(result.rows.find(r=>r.name==="P-1").payments[0].amount,"0.30");
const report=await management(s,query({view:"report",date:"2026-11-25"}));assert.equal(report.sales,"0.50");assert.equal(report.returns,"-0.10");assert.equal(report.turnover,"0.40");assert.equal(report.payments[0].amount,"0.40");
assert.equal((await history({payment:"Card"})).total,0);
assert.equal((await history({operator:"other-user"})).total,0);
const preview=await history({invoice:"P-1"});assert.equal(preview.invoice.net_total,"0.30");assert.equal(preview.invoice.customer,"Walk-in");assert.equal(JSON.stringify(preview).includes("secret"),false);
await rejected(()=>history({invoice:"S-consolidated"}),403);
const summary=await management(s,query({view:"reconciliation"}));assert.equal(summary.rows.find(r=>r.mode==="Cash").expected,"10.40");assert.equal(summary.operator,"Cashier Full Name");assert.equal(summary.canClose,false);
assert.ok(calls.some(c=>c.method==="frappe.client.get_time_zone"));
const savedDocs=docs;
docs=[...docs,invoice('before-opening','100.00',{posting_time:'07:59:59'}),invoice('already-closed','100.00',{consolidated_invoice:'closed'}),invoice('other-operator','100.00',{owner:'someone-else'})];
const scopedSummary=await management(s,query({view:'reconciliation'}));assert.equal(scopedSummary.turnover,'0.40');
docs=[];
const emptyShift=await management(s,query({view:'reconciliation'}));
assert.equal(emptyShift.count,0);assert.equal(emptyShift.sales,'0.00');assert.equal(emptyShift.returns,'0.00');assert.equal(emptyShift.turnover,'0.00');
assert.equal(emptyShift.rows.find(r=>r.mode==='Cash').opening,'10.00');assert.equal(emptyShift.rows.find(r=>r.mode==='Cash').expected,'10.00');// Rows follow ERPNext's closing form: opening balances plus methods actually paid.
assert.equal(emptyShift.rows.map(r=>r.mode).join(),'Cash');
docs=savedDocs;

env.NOTA_ENABLE_SHIFT_CLOSING='true';
// The server cannot load POS Closing Entry: closing is blocked with ERPNext's own answer,
// every other permitted view stays available and My Shift still reads the documents.
const missingForm=await management(s,query({view:'capabilities'}));
assert.equal(missingForm.canClose,false);assert.equal(missingForm.closingBlocker,'schema_incompatible');
assert.equal(missingForm.closingDetail,'ERPNext DoesNotExistError: DocType Sales Invoice Reference not found');
for(const key of ['canReconcile','canHistory','canReport','canOpenShifts'])assert.equal(missingForm[key],true,key);
assert.equal((await management(s,query({view:'reconciliation'}))).closingDetail,missingForm.closingDetail);
await rejected(()=>closeShift(s,'R',JSON.stringify({Cash:'10.00'}),'O'),409);
// Any other answer to the form request also blocks only closing.
closingForm='error';
const failedProbe=await management(s,query({view:'capabilities'}));
assert.equal(failedProbe.canClose,false);assert.match(failedProbe.closingDetail,/^ERPNext InternalError: /);
for(const key of ['canReconcile','canHistory','canReport','canOpenShifts'])assert.equal(failedProbe[key],true,key);
await rejected(()=>closeShift(s,'R',JSON.stringify({Cash:'10.00'}),'O'),409);
closingForm='missing';
// The application itself never asks for POS Settings.
assert.ok(!calls.some(c=>/get_invoices|get_single_value/.test(c.method)||c.params?.doctype==='POS Settings'));
assert.ok(!calls.some(c=>c.body),'A blocked legacy closing must not write');
denyRead=true;await rejected(()=>history(),403);await rejected(()=>management(s,query({view:'reconciliation'})),403);denyRead=false;
denyReport=true;await rejected(()=>management(s,query({view:'report',date:'2026-11-25'})),403);denyReport=false;
denyOpening=true;await rejected(()=>management(s,query({view:'openShifts'})),403);denyOpening=false;
for(const values of [{page:'1.2'},{page:'-1'},{from:'2026-02-30'},{from:'2025-01-01'},{from:''},{unknown:'x'}])await rejected(()=>history(values),400);
await rejected(()=>closeShift(s,'R','{}','O'),400);
docs=Array.from({length:30},(_,i)=>invoice('P-'+i,'0.01'));
const nextPage=await history({page:'1'});assert.equal(nextPage.rows.length,5);assert.equal(nextPage.totalAmount,'0.30');
// Legacy closing through the standard document once the server supports it, with zero sales.
closingForm='ok';docs=[];
// POS Invoices in the shift: the application refuses before any write.
docs=[invoice('P-in-shift','1.00')];
await assert.rejects(()=>closeShift(s,'R',JSON.stringify({Cash:'11.00'}),'O'),error=>error.status===409&&/POS Invoice/.test(error.message));
docs=[];
// ERPNext rejects the closing: its exact answer is reported, nothing is submitted, retry allowed.
insertRejection=notFound("DocType POS Settings not found");
await assert.rejects(()=>closeShift(s,'R',JSON.stringify({Cash:'10.00'}),'O'),error=>error instanceof ErpRejection&&error.status===422&&error.exception==='DoesNotExistError'&&error.detail==='DocType POS Settings not found');
assert.deepEqual(calls.filter(c=>c.body).map(c=>c.method),['frappe.client.insert']);
insertRejection=null;calls.length=0;
assert.equal((await management(s,query({view:'capabilities'}))).canClose,true);
const legacy=await management(s,query({view:'reconciliation'}));
assert.equal(legacy.count,0);assert.equal(legacy.canClose,true);assert.equal(legacy.rows[0].expected,'10.00');
await rejected(()=>closeShift(s,'R',JSON.stringify({Cash:'9.00'}),'O'),400);
assert.ok(!calls.some(c=>c.body));
assert.equal((await closeShift(s,'R',JSON.stringify({Cash:'9.00'}),'O','yes')).confirmed,true);
assert.equal(s.shift,undefined);assert.equal(s.selected,'R'); // the same register shows opening
assert.deepEqual(calls.filter(c=>c.body).map(c=>c.method),['frappe.client.insert','frappe.client.submit']);
assert.ok(calls.filter(c=>c.body).every(c=>c.csrf==='session-csrf'&&c.sid==='stub'));
assert.equal(closingDoc.pos_opening_entry,'O');assert.equal(closingDoc.payment_reconciliation[0].difference,'-1.00');assert.equal(closingDoc.grand_total,'0.00');
await rejected(()=>closeShift(s,'R',JSON.stringify({Cash:'10.00'}),'O'),409);
// Status reconciliation reports only what the server confirms.
const {closingStatus}=sandboxModule.exports;
s.shift='O';remainingShifts=[{name:'ELSEWHERE',pos_profile:'OTHER'}];
assert.equal((await closingStatus(s,'R','O')).status,'closed');
assert.equal(s.shift,undefined);assert.equal(s.selected,undefined); // restore the remaining shift
Object.assign(opening,{status:'Open',pos_closing_entry:''});
assert.equal((await closingStatus(s,'R','O')).status,'processing'); // a closing record exists
closingDoc=null;
assert.equal((await closingStatus(s,'R','O')).status,'open');
assert.equal((await closingStatus(s,'R','MISSING')).status,'unknown');
assert.ok(!calls.some(c=>/nota_terminal|pos_next|Shift/.test(c.method+(c.params?.doctype??''))));
console.log('PASS management: exact totals, permissions, zero sales, legacy blocked and standard closing, no custom-module calls and pagination.');
