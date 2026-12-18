// sender.js at the TOP of what WhatsApp has loaded (0.3.13): after a refresh of the tab the 👍 of 18 December 04:56 was
// "not found — reached the start of the loaded chat after 19 screens", three times. Older messages can come
//   F  without the view moving (the list grows, scrollTop stays 0);
//   G  slowly (7 s);
//   H  only on a NEW arrival at the top (the first one is ignored);
//   Z  never: the chat really starts there — said with the oldest time loaded and the button WhatsApp shows.
// Run: PLAYWRIGHT_MODULE=<path to playwright> node tests/browser-react-top.cjs
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
async function scene(browser,mode){
  const page=await browser.newPage({viewport:{width:1000,height:800}});
  await page.setContent(`<style>#main{height:700px}#pane{height:300px;width:700px;overflow-y:scroll;overflow-anchor:none}.message-in{height:60px;width:650px;box-sizing:border-box}</style>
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
   const today=globalThis.__emtReaderRules.day(),[y,m,d]=today.split('-'),pane=document.querySelector('#pane'),N=60,T=5;
   const stamp=i=>{const t=6*60+i*3;return `${String(Math.floor(t/60)).padStart(2,'0')}:${String(t%60).padStart(2,'0')}`;};
   const text=i=>i===T?'Maa to pnq 6e 607 awb no 30369710 Pc 2 Wt 18 Orion exp log to pobc':`Message ${i}`;
   const html=i=>`<div role="row"><div class="message-in" data-id="msg-${i}@g.us"><div data-pre-plain-text="[${stamp(i)}, ${+d}/${+m}/${y}] POBC: "><span class="selectable-text">${text(i)}</span></div><span>${stamp(i)}</span></div></div>`;
   let from=30,busy=false,arrivals=0,wasTop=false; window.S={presses:0};
   pane.innerHTML=(mode==='Z'?'<div role="button" id="older">Use WhatsApp on your phone to see older messages.</div>':'')+Array.from({length:30},(_,k)=>html(30+k)).join('');
   pane.scrollTop=pane.scrollHeight;
   pane.addEventListener('scroll',()=>{const top=pane.scrollTop<=4; const arrived=top&&!wasTop; wasTop=top;
     if(!arrived||busy||from===0||mode==='Z') return; arrivals++; if(mode==='H'&&arrivals%2===1) return;
     busy=true; setTimeout(()=>{const a=Math.max(0,from-15);pane.insertAdjacentHTML('afterbegin',Array.from({length:from-a},(_,k)=>html(a+k)).join(''));
       if(mode!=='F') pane.scrollTop+=(from-a)*60; from=a; busy=false;},mode==='G'?7000:200);});
   pane.addEventListener('mouseover',e=>{const row=e.target.closest('[role="row"]');if(!row||row.querySelector('[aria-label="React"]'))return;
     const b=document.createElement('div');b.setAttribute('role','button');b.setAttribute('aria-label','React');row.append(b);
     b.addEventListener('click',()=>{const tray=document.createElement('div');tray.setAttribute('role','dialog');tray.innerHTML='<div role="button" aria-label="👍"><img alt="👍"></div>';document.body.append(tray);
       tray.querySelector('[aria-label="👍"]').addEventListener('click',()=>{S.presses++;tray.remove();const x=document.createElement('div');x.className='reactions';x.innerHTML='<img alt="👍">';row.querySelector('.message-in').append(x);});});});
   window.at=i=>globalThis.__emtReaderRules.stamped(today,stamp(i)); window.T=T;
  },mode);
  for(const f of ['content.js','autoread.js','sender.js']) await page.addScriptTag({path:path.join(root,f)});
  const t0=Date.now();
  const r=await page.evaluate(()=>send({type:'react',chatName:'Paf orion group',text:'👍',target:{messageId:`msg-${T}@g.us`,text:'Maa to pnq 6e 607 awb no 30369710 Pc 2 Wt 18 Orion exp log to pobc',sentAt:at(T)}}));
  const s=await page.evaluate(()=>({...S,on:document.querySelectorAll(`[data-id="msg-${T}@g.us"] .reactions`).length,all:document.querySelectorAll('.reactions').length}));
  await page.close();
  return {mode,r,s,ms:Date.now()-t0};
}
(async()=>{
 const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 try{
  const got=await Promise.all(['F','G','H','Z'].map(m=>scene(browser,m)));
  for(const g of got) console.log(g.mode,JSON.stringify(g.r),JSON.stringify(g.s),`${g.ms} ms`);
  const bad=[]; const check=(m,f)=>{const g=got.find(x=>x.mode===m);try{f(g);}catch(e){bad.push(`${m}: ${e.message.split('\n')[0]}`);}};
  for(const m of ['F','G','H']) check(m,({r,s})=>{assert.equal(r.status,'SENT','the 👍 is placed');assert.deepEqual(s,{presses:1,on:1,all:1});});
  check('Z',({r,s,ms})=>{assert.equal(r.status,'FAILED');assert.match(r.error,/reached the start of the loaded chat after \d+ screens \(oldest loaded 07:30; WhatsApp shows "Use WhatsApp on your phone to see older messages\."\)/);assert.equal(s.presses,0);assert.ok(ms<45000,`took ${ms}`);});
  if(bad.length) throw new Error(`\n  ${bad.join('\n  ')}`);
  console.log('PASS: older messages are waited for when they come without moving the view, slowly, or only on a new arrival at the top; a real start of the chat says what it saw.');
 }finally{await browser.close();}
})().catch(e=>{console.error('FAIL',e.message);process.exitCode=1;});
