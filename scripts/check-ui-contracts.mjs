import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const require=createRequire(import.meta.url);
// Modules are shared, so every component sees the same interface language.
const cache=new Map();
const resolve=name=>['.ts','.tsx','/index.ts'].map(end=>'src/'+name.slice(2)+end).find(path=>fs.existsSync(path));
function load(file,imports={}){
 if(cache.has(file)&&!Object.keys(imports).length)return cache.get(file);
 const source=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 const compiledModule={exports:{}};
 cache.set(file,compiledModule.exports);
 new Function('require','module','exports',source)(name=>name.endsWith('.css')?{}:imports[name]??(name.startsWith('@/')?load(resolve(name)):name.startsWith('./')&&file.includes('/i18n/')?load(file.replace(/[^/]+$/,name.slice(2)+'.ts')):require(name)),compiledModule,compiledModule.exports);
 return compiledModule.exports;
}
const i18n=load('src/lib/i18n/index.ts');
const model=load('src/lib/pos/model.ts');
const {PosHeader}=load('src/components/pos/pos-header.tsx',{
 '@/lib/pos/model':model,
 '../brand':{Brand:()=>null,Avatar:({name})=>React.createElement('span',{'data-avatar':name},'AB')},
 './ui':load('src/components/pos/ui.tsx'),
 './closing-guard':load('src/components/pos/closing-guard.ts'),
 './shift-timer':load('src/components/pos/shift-timer.tsx'),
});
for(const language of ['bg','en'])for(const role of ['cashier','manager']){
 i18n.setLanguage(language);
 const user={id:'operator',name:'Long Operator Full Name '.repeat(12),role,roles:Array.from({length:100},(_,i)=>'InternalRole'+i)};
 const html=renderToStaticMarkup(React.createElement(PosHeader,{user,profile:'Register',onHistory(){},onAction(){},onLogout(){},loggingOut:false,onFullscreen(){}}));
 assert.ok(html.includes(i18n.t(model.roleLabels[role])));
 assert.ok(html.includes(language==='en'?'Sign out':'Изход'));
 assert.ok(html.includes(user.name));
 assert.ok(!html.includes('InternalRole'));
 assert.ok(!/ERPNext|ERP/.test(html));
 assert.equal(user.roles.length,100);
}
i18n.setLanguage('bg');
const erp=load('src/server/erp.ts',{'server-only':{}});const {Failure}=erp;
const {publicError}=load('src/server/public-error.ts',{'./erp':erp});
const warnings=[];const warn=console.warn;console.warn=(...args)=>warnings.push(args);
try{
 for(const status of [400,401,403,409,422,429,503]){
  const result=publicError(new Failure(status,'ERPNext traceback password=example-credential <script>failure</script>'));
  assert.equal(result.status,status);
  assert.ok(!/ERP|traceback|credential|script/i.test(result.error));
  assert.ok(/[\u0400-\u04ff]/.test(result.error));
 }
 assert.ok(!JSON.stringify(warnings).includes('credential'));
 // A native ERPNext rejection keeps its exception class and validation text only.
 const native=await erp.erpRejection(new Response(JSON.stringify({exc_type:'ValidationError',
   exc:'["Traceback (most recent call last): password=example-credential"]',
   exception:'frappe.exceptions.ValidationError: Traceback password=example-credential',
   _server_messages:JSON.stringify([JSON.stringify({message:'Row #1: <b>Sales Invoice</b> is not created using POS'})])}),{status:417}));
 const shown=publicError(native);
 assert.equal(shown.status,422);
 assert.equal(shown.error,'ERPNext ValidationError: Row #1: Sales Invoice is not created using POS');
 assert.deepEqual({...shown.erp},{exception:'ValidationError',detail:'Row #1: Sales Invoice is not created using POS'});
 assert.ok(!/Traceback|credential|<b>/.test(JSON.stringify(shown)+JSON.stringify(warnings)));
 const missing=publicError(await erp.erpRejection(new Response(JSON.stringify({exc_type:'DoesNotExistError',_server_messages:JSON.stringify([JSON.stringify({message:'DocType POS Settings not found'})])}),{status:404})));
 assert.equal(missing.error,'ERPNext DoesNotExistError: DocType POS Settings not found');
 assert.equal(publicError(new erp.ErpRejection(503,'DoesNotExistError','DocType Sales Invoice Reference not found','Настройките на сървъра изискват корекция преди отваряне на смяна.')).error,
   'Настройките на сървъра изискват корекция преди отваряне на смяна. ERPNext DoesNotExistError: DocType Sales Invoice Reference not found');
 assert.equal(publicError(new Failure(409,'Смяната съдържа POS Invoice документи. Приключете я в ERPNext.')).error,'Смяната съдържа POS Invoice документи. Приключете я в ERPNext.');
}finally{console.warn=warn}
// Every server message the operator can see has an English version.
i18n.setLanguage('en');
for(const status of [400,401,403,404,409,413,422,429,503])assert.ok(!/[Ѐ-ӿ]/.test(i18n.serverMessage(publicError(new Failure(status,'x')).error)));
assert.equal(i18n.serverMessage('Въведете от 1 до 128 знака.'),'Enter 1 to 128 characters.');
assert.equal(i18n.serverMessage('Unrecognised upstream text'),'Unrecognised upstream text');
assert.equal(i18n.serverMessage('Смяната съдържа POS Invoice документи. Приключете я в ERPNext.'),'The shift contains POS Invoice documents. Close it in ERPNext.');
i18n.setLanguage('bg');
// Shift timer: counted from the recorded opening time, so a refresh keeps it exact.
const {elapsed}=load('src/components/pos/shift-timer.tsx');
const opened=Math.floor(Date.parse('2026-11-25T08:00:00')/1000);
assert.equal(elapsed('2026-11-25 08:00:00.123456',opened+3725),'01:02:05');
assert.equal(elapsed('2026-11-25 08:00:00',opened+125*3600),'125:00:00');
assert.equal(elapsed('2026-11-25 08:00:00',opened-60),'00:00:00');
assert.equal(elapsed('not a date',opened),null);
console.log('PASS user menu in both languages with long names/100 roles; public errors translated and sanitized.');

const {createDraftSaver,normalizeDraft}=load('src/components/pos/cart-recovery.ts',{'@/lib/pos/model':model});
const product={code:'I',name:'Item',unit:'Nos',barcode:'1',fractional:false,priceCents:100};
assert.equal(normalizeDraft([{product,quantity:-1}]),null);
assert.deepEqual(normalizeDraft([{product,quantity:1}]),[{product,quantity:1}]);
let releaseSave;const writes=[];const revisions=[];
const saver=createDraftSaver((lines,revision)=>{writes.push(lines[0].quantity);revisions.push(Number(revision));return writes.length===1?new Promise(resolve=>{releaseSave=resolve}):Promise.resolve()});
saver.enqueue([{product,quantity:1}]);await Promise.resolve();
for(let i=2;i<=1000;i++)saver.enqueue([{product,quantity:i}]);
const protectedSave=saver.protect([{product,quantity:500}]);releaseSave();await protectedSave;
assert.deepEqual(writes,[1,500]);assert.ok(revisions[1]>revisions[0]);
console.log('PASS bounded draft-save coalescing, final snapshot ordering and malformed draft validation.');
