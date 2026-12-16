import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
let onMessage;
const context = vm.createContext({
  setTimeout, Date, console,
  window: { __emtWaCapture: { alive: () => true } },
  chrome: { runtime: { id: 'test', sendMessage: async () => ({ ok:true }), onMessage: { addListener(fn) { onMessage = fn; } } },
    storage: { local: { get: async () => ({ queue: {}, sent: {} }) }, onChanged: { addListener() {} } } },
});
let source = readFileSync(new URL('../autoread.js', import.meta.url), 'utf8');
source = source.replace('})();', 'window.testReader = { pause, round, canContinue }; })();');
vm.runInContext(readFileSync(new URL('../reader-config.js', import.meta.url), 'utf8'), context);
vm.runInContext(source, context);
const reader = context.window.testReader;
const waiting = reader.pause(5000);
onMessage({ type: 'STOP_AUTO' }, null, (r) => assert.equal(r.stopped, true));
assert.equal(await waiting, false, 'Stop cancels a long pause');
assert.equal(reader.canContinue(), false);
await reader.round([]);
assert.equal(reader.canContinue(), true, 'a new requested round can restart');
const background = readFileSync(new URL('../background.js', import.meta.url), 'utf8');
const stopCode = background.slice(background.indexOf('async function stopAuto()'), background.indexOf('// ── capture → queue'));
let values = { auto: true, capture: true, queue: { keep: { id: 'keep' } } }, cleared = false, notified = 0;
const bg = vm.createContext({
  Date, autoGeneration: 0,
  set: async (v) => Object.assign(values, v),
  setStatus: async (v) => { values.status = v; },
  chrome: { alarms: { clear: async (name) => { assert.equal(name, 'autoRound'); cleared = true; } },
    tabs: { query: async () => [{ id: 1 }, { id: 2 }], sendMessage: async (id, msg) => {
      assert.equal(msg.type, 'STOP_AUTO'); notified++; if (id === 2) throw Error('unreachable');
    } } },
});
vm.runInContext(stopCode, bg);
const result = await vm.runInContext('stopAuto()', bg);
assert.equal(values.auto, false); assert.equal(values.capture, false);
assert.equal(cleared, true); assert.equal(notified, 2); assert.equal(result.unreachable, 1);
assert.equal(values.queue.keep.id, 'keep'); assert.equal(values.status.autoRunningSince, null);
console.log('PASS: Stop cancels pauses, restart works, schedule/capture turn off, every tab is notified, queue stays intact.');
