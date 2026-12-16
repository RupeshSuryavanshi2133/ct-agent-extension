import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const src=readFileSync(new URL('../autoread.js',import.meta.url),'utf8');
const code=src.slice(src.indexOf('  async function refreshCapturedMemory'),src.indexOf('  function readingState'));
let acknowledged=true, reads=0;
const memory=new Map();
const context=vm.createContext({
 readMemory:memory,canContinue:()=>true,cap:()=>({drain:async()=>acknowledged}),
 chrome:{storage:{local:{get:async()=>{reads++;return {queue:{up:{h:'new-text'}},sent:{old:{h:'accepted-text'}}};}}}},
});
vm.runInContext(code,context);
assert.equal(await vm.runInContext('refreshCapturedMemory()',context),true);
assert.equal(memory.get('up'),'new-text');assert.equal(memory.get('old'),'accepted-text');
acknowledged=false;memory.clear();
assert.equal(await vm.runInContext('refreshCapturedMemory()',context),false);
assert.equal(memory.size,0);assert.equal(reads,1,'failed capture cannot switch to the fast path');
console.log('PASS: upward captures enable skimming only after queue acknowledgement; failed captures remain unconfirmed.');
