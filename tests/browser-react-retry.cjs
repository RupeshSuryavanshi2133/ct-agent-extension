// sender.js REACT when WhatsApp does not play along (0.3.12, from the 👍 that failed 8–18 December 2026):
//   A  the message is redrawn right after the hover — its React button belongs to the new copy;
//   B  a hover while the list is still moving shows nothing;
//   C  the chat opened at its unread line, the message is BELOW what is loaded;
//   D  the message is redrawn when the 👍 lands on it (it must not read "not seen");
//   E  no React button ever: FAILED, saying how often it tried, in bounded time.
// In every case 👍 is pressed at most ONCE: a second press would take it off again.
// The REAL reader-config.js, content.js, autoread.js and sender.js on a synthetic page.
// Run: PLAYWRIGHT_MODULE=<path to playwright> node tests/browser-react-retry.cjs
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
async function scene(browser,mode){
  const page=await browser.newPage({viewport:{width:1000,height:800}});
  await page.setContent(`<style>#main{height:700px}#pane{height:300px;width:700px;overflow-y:scroll}.message-in{height:60px;width:650px;box-sizing:border-box}</style>
   <div id="main"><header><span data-testid="conversation-info-header-chat-title">Paf orion group</span></header><div id="pane"></div>
   <footer><div contenteditable="true" role="textbox"></div></footer></div>`);
  await page.evaluate(()=>{
   const listeners=[];
   window.store={capture:false,order:'DMY',channelListOnly:false,chats:[{name:'Paf orion group',kind:'group'}],readerSettings:{navigation:[1,2],wheelPause:[0,0],searchPoll:50,typing:[1,2]}};
   window.chrome={runtime:{id:'test',onMessage:{addListener:fn=>listeners.push(fn)},sendMessage:async()=>({ok:true})},
     storage:{local:{get:(d,cb)=>{const v={...d,...store};if(cb)cb(v);return Promise.resolve(v);},set:async c=>Object.assign(store,c)},onChanged:{addListener(){}}}};
   window.send=(command)=>new Promise(resolve=>{for(const fn of listeners){if(fn({type:'SEND_COMMAND',command},{},resolve)===true) return;} resolve({status:'NO_LISTENER'});});
  });
  await page.addScriptTag({path:path.join(root,'reader-config.js')});
  await page.evaluate((mode)=>{
   const today=globalThis.__emtReaderRules.day(),[y,m,d]=today.split('-'),pane=document.querySelector('#pane'),N=60,T=mode==='C'?57:30;
   const stamp=i=>{const t=6*60+i*3;return `${String(Math.floor(t/60)).padStart(2,'0')}:${String(t%60).padStart(2,'0')}`;};
   const text=i=>i===T?'MAA TO PNQ 6E 183 17pc 144wt orion express Logistics to Pobc':`Message ${i}`;
   const html=i=>`<div role="row"><div class="message-in" data-id="msg-${i}@g.us"><div data-pre-plain-text="[${stamp(i)}, ${+d}/${+m}/${y}] POBC: "><span class="selectable-text">${text(i)}</span></div><span>${stamp(i)}</span></div></div>`;
   window.S={presses:0,redraws:0,hovers:0}; let to=mode==='C'?40:N, reacted=false, lastScroll=0;
   pane.innerHTML=Array.from({length:to},(_,i)=>html(i)).join('');
   pane.scrollTop=mode==='C'?600:pane.scrollHeight;
   pane.addEventListener('scroll',()=>{ lastScroll=performance.now();
     if(mode==='C'&&to<N&&pane.scrollTop+pane.clientHeight>=pane.scrollHeight-4){const from=to;to=Math.min(N,to+10);setTimeout(()=>pane.insertAdjacentHTML('beforeend',Array.from({length:to-from},(_,k)=>html(from+k)).join('')),150);} });
   const redraw=(row)=>{const c=row.cloneNode(true);c.querySelector('[aria-label="React"]')?.remove();row.replaceWith(c);S.redraws++;return c;};
   const isT=row=>!!row.querySelector(`[data-id="msg-${T}@g.us"]`);
   pane.addEventListener('mouseover',e=>{const row=e.target.closest('[role="row"]');if(!row||row.querySelector('[aria-label="React"]'))return; if(isT(row)) S.hovers++;
     if(mode==='E') return;
     if(mode==='B'&&performance.now()-lastScroll<900) return;
     if(mode==='A'&&!S.redraws&&isT(row)){ setTimeout(()=>redraw(row),60); return; }
     const b=document.createElement('div');b.setAttribute('role','button');b.setAttribute('aria-label','React');row.append(b);
     b.addEventListener('click',()=>{const tray=document.createElement('div');tray.setAttribute('role','dialog');tray.innerHTML='<div role="button" aria-label="👍"><img alt="👍"></div>';document.body.append(tray);
       tray.querySelector('[aria-label="👍"]').addEventListener('click',()=>{S.presses++;tray.remove();reacted=!reacted;
         const put=r=>{if(reacted){const x=document.createElement('div');x.className='reactions';x.innerHTML='<img alt="👍">';r.querySelector('.message-in').append(x);}else r.querySelector('.reactions')?.remove();};
         if(mode==='D') setTimeout(()=>put(redraw(row)),60); else put(row); });});
   });
   window.at=i=>globalThis.__emtReaderRules.stamped(today,stamp(i)); window.T=T;
   window.atNewest=()=>pane.scrollTop+pane.clientHeight>=pane.scrollHeight-4;
  },mode);
  for(const f of ['content.js','autoread.js','sender.js']) await page.addScriptTag({path:path.join(root,f)});
  const t0=Date.now();
  const r=await page.evaluate(()=>send({type:'react',chatName:'Paf orion group',text:'👍',target:{messageId:`msg-${T}@g.us`,text:'MAA TO PNQ 6E 183 17pc 144wt orion express Logistics to Pobc',sentAt:at(T)}}));
  const s=await page.evaluate(()=>({...S,on:document.querySelectorAll(`[data-id="msg-${T}@g.us"] .reactions`).length,all:document.querySelectorAll('.reactions').length,newest:atNewest()}));
  await page.close();
  return {mode,r,s,ms:Date.now()-t0};
}
(async()=>{
 const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 try{
  const got=await Promise.all(['A','B','C','D','E'].map(m=>scene(browser,m)));
  for(const g of got) console.log(g.mode,JSON.stringify(g.r),JSON.stringify(g.s),`${g.ms} ms`);
  const bad=[]; const check=(m,f)=>{const g=got.find(x=>x.mode===m);try{f(g);}catch(e){bad.push(`${m}: ${e.message.split('\n')[0]}`);}};
  for(const m of ['A','B','C','D']) check(m,({r,s})=>{assert.equal(r.status,'SENT','the 👍 is placed');assert.equal(s.presses,1,'pressed once');assert.equal(s.on,1,'on the AWB message');assert.equal(s.all,1,'on no other');});
  check('A',({r})=>assert.match(r.error,/try [2-4]/,'SENT says it took more than one try'));
  check('C',({r})=>assert.equal(r.error,null));
  check('E',({r,s,ms})=>{assert.equal(r.status,'FAILED');assert.match(r.error,/^step 2: React button not found after 4 tries/);assert.equal(s.presses,0);assert.ok(s.hovers>=4);assert.ok(ms<30000,`took ${ms}`);});
  if(bad.length) throw new Error(`\n  ${bad.join('\n  ')}`);
  console.log('PASS: 👍 placed once when the message is redrawn, when the list is still moving, when it is below what is loaded; no React button → FAILED after 4 tries.');
 }finally{await browser.close();}
})().catch(e=>{console.error('FAIL',e.message);process.exitCode=1;});
