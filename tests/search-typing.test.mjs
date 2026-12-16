import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const src = readFileSync(new URL('../autoread.js', import.meta.url), 'utf8');
const queryCode = src.slice(src.indexOf('  function searchQueries('), src.indexOf('  // The side-panel search box'));
const typingCode = src.slice(src.indexOf('  function editSearch('), src.indexOf('  const isOpen ='));
const changes = [], waits = [];
class Input {
  constructor() { this.stored = ''; }
  get value() { return this.stored; }
  set value(v) { this.stored = v; }
  focus() {}
  dispatchEvent(e) { changes.push({ value: this.value, type: e.inputType }); }
}
const box = new Input();
let ready = true;
const context = vm.createContext({
  Intl, Math: Object.assign(Object.create(Math), { random: () => 0.5 }), HTMLInputElement: Input,
  InputEvent: class { constructor(type, props) { Object.assign(this, props); } },
  outsideChat: () => true, visible: () => true, canContinue: () => true,
  sectionReady: () => ready, searchBox: () => box, searchText: (b) => b.value,
  setSearch: (b, value) => { b.value = value; changes.push({ value, type: 'reset' }); },
  pause: async (ms) => { waits.push(ms); return true; }, random: (min) => min,
});
vm.runInContext(readFileSync(new URL('../reader-config.js', import.meta.url), 'utf8'), context);
vm.runInContext('const settings = __emtReaderRules.sanitize(); const timing = key => Array.isArray(settings[key]) ? settings[key][0] : settings[key];', context);
vm.runInContext(queryCode + typingCode, context);
const type = (query, typo = false) => vm.runInContext(`typeSearch(searchBox(), ${JSON.stringify(query)}, 'group', { enabled: ${typo}, used: false })`, context);
const queries = vm.runInContext("searchQueries('🚩 Pune Transport Loads All India')", context);
assert.equal(queries[0], 'Pune Transport');
assert.equal(queries[1], 'Pune Transport Loads');
assert.equal(await type('Pune Transport'), true);
assert.equal(changes[0].value, 'P');
assert.ok(changes.every((change, i) => i === 0 || change.value.length - changes[i - 1].value.length === 1));
changes.length = 0;
assert.equal(await type('Pune Transport Loads'), true);
assert.equal(changes[0].value, 'Pune Transport ');
assert.equal(changes.length, ' Loads'.length, 'expansion only appends the next word');
box.value = ''; changes.length = 0;
assert.equal(await type('Pune', true), true);
assert.equal(changes[0].value, 'a');
assert.equal(changes[1].value, '');
assert.equal(changes[1].type, 'deleteContentBackward');
assert.equal(box.value, 'Pune');
box.value = ''; changes.length = 0;
assert.equal(await type('शिवाय ट्रान्सपोर्ट', true), true);
assert.ok(changes.every((change) => change.type !== 'deleteContentBackward'), 'Hindi never gets artificial typos');
ready = false; changes.length = 0;
assert.equal(await type('Other Group'), false);
assert.equal(changes.length, 0, 'no editing if the target section is inactive');
assert.ok(waits.includes(60));
console.log('PASS: short queries, character typing, appended words, corrected English typos, Hindi typing, and section guards.');

assert.equal(vm.runInContext("searchQueries('Pune Transport')[0]", context), 'Pune Transport');
assert.ok(vm.runInContext("searchQueries('One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve')", context).length <= 5,
  'long names have a bounded number of query expansions');
