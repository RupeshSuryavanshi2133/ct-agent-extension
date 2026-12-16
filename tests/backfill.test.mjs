import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const src=readFileSync(new URL('../autoread.js',import.meta.url),'utf8');
const block=src.slice(src.indexOf('  async function seekStart'),src.indexOf('  async function round'));
let snapshot, moves=[], initialTop=500;
const pane={isConnected:true,scrollTop:500,clientHeight:200,getBoundingClientRect:()=>({top:0}),scrollBy:({top})=>{moves.push(top);pane.scrollTop=Math.max(0,pane.scrollTop+top);}};
const ctx=vm.createContext({
 canContinue:()=>true,isOpen:()=>true,note:()=>false,MAX_STEPS:5,dailyScan:true, settings:{overlap:1},timing:()=>1,pause:async()=>true,waitForMessages:async()=>true,
 captureCurrent:async()=>snapshot,hasOverlap:()=>true,messagePane:()=>pane,cap:()=>({scan:()=>snapshot,todayStart:()=>({getBoundingClientRect:()=>({top:-200})}),entryElement:()=>({getBoundingClientRect:()=>({top:-100})})}),
});
vm.runInContext(block,ctx);
async function seek(state){ctx.state=state;return vm.runInContext("seekStart({name:'Group'},state)",ctx);}
snapshot={olderLoaded:true,entries:[]};
const first={};assert.equal(await seek(first),true);assert.equal(first.boundaryKnown,true);assert.equal(moves[0],-220,'first visit moves to today boundary above unread position');
moves=[];pane.scrollTop=500;snapshot={olderLoaded:false,entries:[{id:'anchor'}]};
assert.equal(await seek({boundaryKnown:true,anchor:'anchor'}),true);assert.equal(moves[0],-120,'later visits position at saved anchor');assert.equal(moves.length,1,'the next round goes straight to the saved anchor — no extra screen above it');
moves=[];pane.scrollTop=0;snapshot={olderLoaded:false,unknownDate:1,entries:[]};
assert.equal(await seek({}),false,'unknown date at top cannot be called a complete today boundary');
pane.scrollTop=5000;snapshot={olderLoaded:false,entries:[]};
assert.equal(await seek({}),false,'bounded backfill does not claim completion');
ctx.dailyScan=false;
pane.scrollTop=5000;moves=[];snapshot={olderLoaded:false,entries:[]};
const offState={};
assert.equal(await seek(offState),true);assert.equal(moves.length,0,'daily scan OFF does not backfill a first visit');
assert.equal(offState.boundaryKnown,undefined,'OFF cannot claim midnight coverage');
// Unread mode (2026-10-14): a saved message out of reach is GIVEN UP, not failed — failing kept the
// stale anchor and failed the same group every round for good.
const lost={anchor:'missing',resumeAnchor:'missing'};
assert.equal(await seek(lost),true,'unread mode reads on when the saved message is out of reach');assert.equal(moves.length,5,'search is still bounded by the step limit');
assert.equal(lost.anchor,undefined,'the stale anchor is dropped');assert.equal(lost.resumeAnchor,undefined);assert.equal(lost.anchorLost,true,'the skip is recorded');
pane.scrollTop=0;const top={anchor:'missing'};assert.equal(await seek(top),true,'top of loaded history without the saved message reads on from there');assert.equal(top.anchorLost,true);
ctx.dailyScan=true;pane.scrollTop=5000;moves=[];
assert.equal(await seek({anchor:'missing'}),false,'MIDNIGHT mode still refuses to skip a backlog');ctx.dailyScan=false;
moves=[];pane.scrollTop=500;snapshot={olderLoaded:false,entries:[{id:'saved'}]};
assert.equal(await seek({anchor:'saved'}),true);assert.equal(moves[0],-120,'OFF still positions at an available saved anchor');
// 2026-10-15 (the user's rule): unread mode starts from WhatsApp's unread marker, else from the
// last-read TIME — it does not scroll up through the day looking for an id that never matches.
let marker=null;
ctx.cap=()=>({scan:()=>snapshot,todayStart:()=>null,unreadMarker:()=>marker,entryElement:(id)=>({getBoundingClientRect:()=>({top:id==='at-300'?-60:-100})})});
ctx.dailyScan=false;
marker={el:{getBoundingClientRect:()=>({top:40})},lastBeforeAt:'2026-10-15T09:30:00Z'};moves=[];pane.scrollTop=500;snapshot={entries:[{id:'later',sentAt:'2026-10-15T10:00:00Z'}]};
const fromMarker={anchor:'never-matches',anchorAt:'2026-10-15T09:30:00Z'};
assert.equal(await seek(fromMarker),true);assert.deepEqual(moves,[20],'one move: to the unread marker, nothing upward');
assert.equal(fromMarker.startedFrom,'unread');assert.equal(fromMarker.anchor,'never-matches','the saved message is kept');
// The phone read the group at 9:40 and moved the marker on: the message just above it (9:40) is NEWER
// than the last one we read (9:30) — starting at the marker would skip 9:30–9:40. The time decides.
marker={el:{getBoundingClientRect:()=>({top:40})},lastBeforeAt:'2026-10-15T09:40:00Z'};moves=[];pane.scrollTop=500;
snapshot={entries:[{id:'at-300',sentAt:'2026-10-15T09:30:00Z'},{id:'phone-read',sentAt:'2026-10-15T09:40:00Z'}]};
const phoneRead={anchor:'id-changed',anchorAt:'2026-10-15T09:30:00Z'};
assert.equal(await seek(phoneRead),true);assert.equal(phoneRead.startedFrom,'time','a marker the phone moved on is not trusted');assert.deepEqual(moves,[-80],'starts at the 9:30 message');
marker={el:{getBoundingClientRect:()=>({top:40})},lastBeforeAt:null};moves=[];pane.scrollTop=500;
const unknownAbove={anchor:'id-changed',anchorAt:'2026-10-15T09:30:00Z'};
assert.equal(await seek(unknownAbove),true);assert.equal(unknownAbove.startedFrom,'time','nothing known above the marker → the time decides');
marker=null;moves=[];pane.scrollTop=500;
snapshot={entries:[{id:'before',sentAt:'2026-10-15T09:20:00Z'},{id:'at-300',sentAt:'2026-10-15T09:30:00Z'},{id:'after',sentAt:'2026-10-15T09:45:00Z'}]};
const byTime={anchor:'id-changed',anchorAt:'2026-10-15T09:30:00Z'};
assert.equal(await seek(byTime),true);assert.deepEqual(moves,[-80],'goes to the message at the last-read time, not up through the day');
assert.equal(byTime.startedFrom,'time');assert.equal(byTime.anchorLost,undefined,'not a lost anchor');
moves=[];pane.scrollTop=500;snapshot={entries:[{id:'after',sentAt:'2026-10-15T09:45:00Z'}]};
let calls=0;const realCapture=ctx.captureCurrent;
ctx.captureCurrent=async()=>(++calls===1?snapshot:{entries:[{id:'at-300',sentAt:'2026-10-15T09:30:00Z'},{id:'after',sentAt:'2026-10-15T09:45:00Z'}]});
const upToTime={anchor:'id-changed',anchorAt:'2026-10-15T09:30:00Z'};
assert.equal(await seek(upToTime),true);assert.equal(moves.length,2,'only scrolls up until the last-read time is on screen, then stops');assert.equal(upToTime.startedFrom,'time');
ctx.captureCurrent=realCapture;
const resumed={anchor:'a',anchorAt:'2026-10-15T08:00:00Z',resumeAnchor:'b',resumeAnchorAt:'2026-10-15T09:30:00Z'};
moves=[];pane.scrollTop=500;snapshot={entries:[{id:'at-300',sentAt:'2026-10-15T09:30:00Z'}]};
assert.equal(await seek(resumed),true);assert.equal(resumed.startedFrom,'time','the newer resume point and ITS time are used');
console.log('PASS: midnight backfill positioning, saved-anchor overlap, unknown-date rejection, and bounded visits.');
