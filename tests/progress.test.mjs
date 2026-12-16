import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const state = { queue: {}, sent: {}, readerSettings: {}, readerProgress: null, channelListOnly: false };
let failed = 'Group 5', stopAt = null, calls = [], current = null;
const window = { __emtWaCapture: { alive: () => true, chatName: () => current, beginVisit() {}, beginRead() {}, scan: () => ({ entries: [], unknownDate:0, unknownTime:0 }), drain: async () => true }, visits: [] };
const context = vm.createContext({
  window, Date, Intl, setTimeout,
  chrome: { runtime: { id:'test', onMessage: { addListener() {} }, sendMessage: async (msg) => {
    if (msg.type === 'AUTO_PROGRESS') state.readerProgress = structuredClone(msg.progress);
    return { ok: true };
  } }, storage: { local: { get: async () => structuredClone(state) }, onChanged: { addListener() {} } } },
  visit: async (chat) => { calls.push(chat.name); current = chat.name; if (chat.name === failed) throw new Error('search stuck'); return true; },
  stopHere: (name) => name === stopAt,
});
vm.runInContext(readFileSync(new URL('../reader-config.js', import.meta.url),'utf8'), context);
let source = readFileSync(new URL('../autoread.js', import.meta.url),'utf8');
source = source.replace('})();', `
  pause = async () => !cancelled;
  openChat = async chat => visit(chat);
  waitForMessages = async () => true;
  seekStart = async (chat, state) => { state.boundaryKnown = true; return true; };
  readDown = async name => { if (stopHere(name)) cancelled = true; return !cancelled; };
  window.test = { round };
})();`);
vm.runInContext(source, context);
const chats = Array.from({ length: 50 }, (_,i) => ({ name:`Group ${i+1}`, kind:'group' }));
state.chats = chats;
const result = await window.test.round(chats);
assert.equal(result.read.length,49);
assert.equal(calls.length,51);
assert.equal(calls[50],'Group 5','failed group retries after the other groups');
assert.equal(state.readerProgress.items['group:group 5'].status,'failed');
assert.equal(state.readerProgress.pending.length,0);
assert.equal(state.readerProgress.running,false);
failed = null; calls = []; stopAt = 'Group 9';
await window.test.round(chats);
assert.equal(state.readerProgress.pending[0],'group:group 9');
assert.equal(state.readerProgress.items['group:group 8'].status,'complete');
stopAt = null; calls=[];
await window.test.round(chats);
assert.equal(calls[0],'Group 9','resume starts at the pending group, not group 1');
assert.equal(calls.length,42);
assert.equal(Object.values(state.readerProgress.items).filter(x=>x.status==='complete').length,50);
console.log('PASS: 50-group fairness, bounded retry, Stop progress preservation, and resume from group 9.');
// An incomplete pass must never replace a confirmed anchor with the latest loaded row.
const today = context.__emtReaderRules.day();
state.readerProgress.pending=['group:group 1'];
state.readerProgress.items['group:group 1'].anchor='confirmed-old';
state.readerProgress.items['group:group 1'].attempts=0;
window.__emtWaCapture.scan=()=>({entries:[{id:'unsafe-new',day:today,sentAt:new Date().toISOString()}],unknownDate:1,unknownTime:0,unresolved:1});
state.chats = [chats[0]];
await window.test.round([chats[0]]);
assert.equal(state.readerProgress.items['group:group 1'].anchor,'confirmed-old');
assert.equal(state.readerProgress.items['group:group 1'].status,'failed');
console.log('PASS: unresolved text blocks completion and cannot advance the confirmed anchor.');

state.chats=Array.from({length:45},(_,i)=>({name:`Channel ${i}`,kind:'channel'}));
state.channelListOnly=true;state.channelSelection=state.chats.map(c=>c.name);
state.readerProgress=null;calls=[];
window.__emtWaCapture.scan=()=>({entries:[],unknownDate:0,unknownTime:0});
const limited=await window.test.round(chats);
assert.equal(limited.read.length,40,'worker input cannot exceed the stored selected scope');
assert.equal(state.readerProgress.total,40);
assert.equal(calls.some(name=>name.startsWith('Group')),false);
console.log('PASS: rounds enforce the current 40-channel selection even with stale group input');

// 2026-10-14: a hidden WhatsApp tab (minimised / another desktop / covered) failed every group with
// "messages kept changing and never settled" — Chrome had paused the tab. A hidden tab now starts no
// round, and a tab hidden mid-round ends it with the group left PENDING, never failed.
{
  state.channelListOnly=false; state.chats=chats.slice(0,3); state.readerProgress=null; calls=[]; failed=null; stopAt=null;
  context.document={visibilityState:'hidden'};
  const hidden=await window.test.round(state.chats);
  assert.match(hidden.error??'',/hidden/,'a hidden tab starts no round and says why');
  assert.equal(calls.length,0,'no group is opened while hidden');
  assert.equal(state.readerProgress,null,'no group is marked anything while hidden');
  context.document={visibilityState:'visible'};
  const realVisit=context.visit;
  context.visit=async (chat)=>{ calls.push(chat.name); current=chat.name; context.document.visibilityState='hidden'; throw new Error('messages never settled'); };
  const mid=await window.test.round(state.chats);
  context.visit=realVisit; context.document={visibilityState:'visible'};
  assert.match(mid.error??'',/hidden/,'hidden mid-round ends the round with the hidden reason');
  assert.equal(calls.length,1,'no further group is attempted once hidden');
  const first=Object.values(state.readerProgress.items).find(item=>item.name===state.chats[0].name);
  assert.equal(first.status,'pending','the group hidden mid-visit is pending, not failed');
  assert.equal(first.attempts??0,0,'the hidden visit does not use up an attempt');
  console.log('PASS: a hidden WhatsApp tab starts no round, and hidden mid-round leaves the group pending.');
}
