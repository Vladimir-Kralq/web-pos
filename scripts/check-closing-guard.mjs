// The browser warning exists only while a closing outcome is pending or unknown. No network.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const listeners = new Set();
let warned;
const window = {
  addEventListener: (type, fn) => { assert.equal(type, 'beforeunload'); listeners.add(fn); },
  removeEventListener: (type, fn) => listeners.delete(fn),
  location: { replace: () => { warned = listeners.size > 0; } },
};
const out = { exports: {} };
const code = ts.transpileModule(readFileSync(new URL('../src/components/pos/closing-guard.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
new Function('window', 'module', 'exports', code)(window, out, out.exports);
const { guardClosing, closingUnresolved, releaseClosing, closingInFlight, leave } = out.exports;

guardClosing(); guardClosing();
assert.equal(listeners.size, 1); assert.equal(closingInFlight(), true);
closingUnresolved();
assert.equal(listeners.size, 1); assert.equal(closingInFlight(), false);
leave('/');
assert.equal(warned, false); assert.equal(listeners.size, 0);
guardClosing(); releaseClosing();
assert.equal(listeners.size, 0); assert.equal(closingInFlight(), false);
console.log('PASS closing guard: warns while pending or unknown; application navigation never warns.');
