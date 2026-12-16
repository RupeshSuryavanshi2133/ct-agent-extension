import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const src = readFileSync(new URL('../autoread.js', import.meta.url), 'utf8');
const block = src.slice(src.indexOf('  let readMemory ='), src.indexOf('  async function round'));
let scans = 0, bottomPauses = 0;
const first = { id: 'a', h: 'one', words: 10, chars: 60 };
const later = { id: 'b', h: 'two', words: 100, chars: 600 };
const context = vm.createContext({
  random: (min) => min, canContinue: () => true, isOpen: () => true,
  cap: () => ({ scan: () => { scans++; return { view: bottomPauses ? [first, later] : [first] }; } }),
  pause: async (ms) => { if (ms >= 900) bottomPauses++; return true; },
  waitForMessages: async () => true, messagePane: () => null, MAX_STEPS: 160,
});
vm.runInContext(readFileSync(new URL('../reader-config.js', import.meta.url), 'utf8'), context);
vm.runInContext('const settings = __emtReaderRules.sanitize(); const timing = key => Array.isArray(settings[key]) ? settings[key][0] : settings[key];', context);
context.captureCurrent = async () => context.cap().scan();
vm.runInContext(block, context);
assert.ok(vm.runInContext('readingDelay({ fresh: [1], words: 200, longest: 1200 }) > readingDelay({ fresh: [1], words: 10, longest: 60 })', context));
assert.ok(vm.runInContext('readingDelay({ fresh: [], words: 0, longest: 0 }) < readingDelay({ fresh: [1], words: 10, longest: 60 })', context));
vm.runInContext("readMemory.set('a', 'one')", context);
assert.equal(vm.runInContext("readingState({ view: [{ id: 'a', h: 'one', words: 10, chars: 60 }] }).fresh.length", context), 0);
assert.equal(vm.runInContext("readingState({ view: [{ id: 'a', h: 'edited', words: 10, chars: 60 }] }).fresh.length", context), 1);
vm.runInContext('readMemory.clear()', context);
assert.equal(await vm.runInContext("readDown('listed chat')", context), true);
assert.equal(vm.runInContext("readMemory.get('b')", context), 'two', 'late messages are read before leaving a non-scrollable chat');
assert.ok(bottomPauses >= 2, 'bottom is checked again after late messages');
assert.ok(scans >= 4);
console.log('PASS: long posts pause longer, unchanged captures skim faster, edits are new, and late bottom messages are read.');
