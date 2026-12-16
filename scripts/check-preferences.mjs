// Operator preferences and interface translations. No network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
const require = createRequire(import.meta.url);
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const out = { exports: {} };
  cache.set(file, out.exports);
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  new Function('require', 'module', 'exports', code)(name => name.startsWith('@/') ? load('src/' + name.slice(2) + (name === '@/lib/i18n' ? '/index.ts' : '.ts')) : name.startsWith('./') ? load(file.replace(/[^/]+$/, name.slice(2) + '.ts')) : require(name), out, out.exports);
  return out.exports;
}
const { normalize, defaults } = load('src/components/pos/preferences.ts');
assert.deepEqual(normalize({}), defaults);
assert.equal(defaults.language, 'bg');
assert.equal(normalize({ language: 'en' }).language, 'en');
assert.equal(normalize({ language: 'de' }).language, 'bg');
assert.equal(normalize({ scale: 150, idle: 15, theme: 'dark', cart: 'right' }).scale, 150);
assert.equal(normalize({ scale: 999, idle: -1, theme: 'invalid', cart: 'invalid' }).scale, 100);
assert.equal(normalize({ scale: 999, idle: -1 }).idle, 0);
assert.equal(normalize({ search: false }).search, false);

const i18n = load('src/lib/i18n/index.ts');
const { bg } = load('src/lib/i18n/bg.ts'), { en } = load('src/lib/i18n/en.ts');
const placeholders = text => [...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join();
assert.deepEqual(Object.keys(en).sort(), Object.keys(bg).sort());
for (const key of Object.keys(bg)) {
  assert.ok(en[key].trim() && !/[Ѐ-ӿ]/.test(en[key]), 'English text for ' + key);
  assert.equal(placeholders(en[key]), placeholders(bg[key]), 'placeholders of ' + key);
}
let changes = 0;
const stop = i18n.subscribeLanguage(() => changes++);
assert.equal(i18n.getLanguage(), 'bg');
assert.equal(i18n.t('opening.submit'), 'Отвори смяна');
i18n.setLanguage('en');
assert.equal(i18n.t('opening.submit'), 'Open shift');
assert.equal(i18n.t('closing.transactions', { count: 3 }), 'Transactions: 3');
assert.deepEqual(i18n.separators(), { decimal: '.', group: ',' });
assert.equal(load('src/lib/pos/model.ts').money(123456), '1,234.56');
i18n.setLanguage('en');
assert.equal(changes, 1);
i18n.setLanguage('bg');
assert.equal(load('src/lib/pos/model.ts').money(12345678).replace(/\s/g, ' '), '123 456,78');
stop();
console.log('PASS preferences and translations: per-operator language, complete English dictionary, placeholders, formats.');
