import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../background.js',import.meta.url),'utf8');
let accepted=[];
const state={capture:true,queue:{},sent:{},order:null,chats:[{name:'Allowed',kind:'channel'},{name:'Other',kind:'channel'},{name:'Group',kind:'group'}],channelListOnly:true,channelSelection:['Allowed']};
const ctx=vm.createContext({Date,Intl,scopeReady:Promise.resolve(),locked:fn=>fn(),get:async()=>state,set:async()=>{},learnOrder:()=>null,
 enqueue:(q,s,rows)=>{accepted=rows;return {queue:{},queued:rows.length};}});
vm.runInContext(readFileSync(new URL('../reader-config.js',import.meta.url),'utf8'),ctx);
vm.runInContext('const readerRules=__emtReaderRules;'+source.slice(source.indexOf('async function onCaptured('),source.indexOf('let flushTimer')),ctx);
ctx.rows=state.chats.map(c=>({channel:c.name,sentAt:new Date().toISOString()}));
assert.equal(await vm.runInContext('onCaptured(rows)',ctx),1);
assert.equal(accepted[0].channel,'Allowed');
state.channelSelection=[];assert.equal(await vm.runInContext('onCaptured(rows)',ctx),0,'stale captures excluded after deselection');
state.channelListOnly=false;assert.equal(await vm.runInContext('onCaptured(rows)',ctx),3);
state.capture=false;assert.equal(await vm.runInContext('onCaptured(rows)',ctx),0);
console.log('PASS: worker rejects unselected/stale captures, honors legacy mode and Capture OFF');
for (const existingMode of [undefined,false,true]) {
 const old={auto:true,capture:true,chats:state.chats,queue:{saved:{text:'keep'}},auth:{token:'test'},...(existingMode===undefined?{}:{channelListOnly:existingMode})};
 const migration=vm.createContext({locked:fn=>fn(),get:async()=>old,set:async patch=>Object.assign(old,patch)});
 vm.runInContext(source.slice(source.indexOf('const scopeReady ='),source.indexOf('const today ='))+'globalThis.done=scopeReady;',migration);
 await migration.done;
 assert.equal(old.channelListOnly,existingMode??true);
 assert.equal(old.auto,existingMode!==undefined);
 assert.equal(old.capture,existingMode!==undefined);
 assert.equal(old.queue.saved.text,'keep');
 assert.equal(old.auth.token,'test');
}
console.log('PASS: first-upgrade manual restart preserves queue/auth; later saved mode is respected');
