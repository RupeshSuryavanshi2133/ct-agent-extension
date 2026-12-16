// sender.js REACT on an OLDER message (2026-12-08): a memo booked hours after its AWB was posted has
// to find that message above what WhatsApp keeps loaded. Synthetic WhatsApp page with the REAL
// reader-config.js, content.js, autoread.js and sender.js: 100 messages, only the newest 30 loaded,
// 30 older ones arrive each time the list is scrolled to its top (as WhatsApp does).
// Run: PLAYWRIGHT_MODULE=<path to playwright> node tests/browser-react-scroll.cjs
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
(async()=>{
 const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:1000,height:800}});
  await page.setContent(`<style>#main{height:700px}#pane{height:300px;width:700px;overflow-y:scroll}.message-in{height:60px;width:650px;box-sizing:border-box}</style>
   <div id="main"><header><span data-testid="conversation-info-header-chat-title">Paf orion group</span></header><div id="pane"></div>
   <footer><div contenteditable="true" role="textbox"></div></footer></div>`);
  await page.evaluate(()=>{
   const listeners=[];
   window.store={capture:false,order:'DMY',channelListOnly:false,chats:[{name:'Paf orion group',kind:'group'}],
     readerSettings:{navigation:[1,2],wheelPause:[0,0],searchPoll:50,typing:[1,2]}};
   window.chrome={runtime:{id:'test',onMessage:{addListener:fn=>listeners.push(fn)},sendMessage:async()=>({ok:true})},
     storage:{local:{get:(d,cb)=>{const v={...d,...store};if(cb)cb(v);return Promise.resolve(v);},set:async c=>Object.assign(store,c)},onChanged:{addListener(){}}}};
   window.send=(command)=>new Promise(resolve=>{for(const fn of listeners){if(fn({type:'SEND_COMMAND',command},{},resolve)===true) return;} resolve({status:'NO_LISTENER'});});
  });
  await page.addScriptTag({path:path.join(root,'reader-config.js')});
  await page.evaluate(()=>{
   const today=globalThis.__emtReaderRules.day(),[y,m,d]=today.split('-');
   const pane=document.querySelector('#pane');
   const stamp=i=>{const t=6*60+i*3;return `${String(Math.floor(t/60)).padStart(2,'0')}:${String(t%60).padStart(2,'0')}`;};   // message i at 06:00 + 3i min
   const text=i=>i===5?'Maa to del 6e937 awb 49749766 Box:4 Wt:66 Orion express to pobc':`Message ${i}`;
   const html=i=>`<div role="row"><div class="message-in" data-id="msg-${i}@g.us"><div data-pre-plain-text="[${stamp(i)}, ${+d}/${+m}/${y}] POBC: "><span class="selectable-text">${text(i)}</span></div><span>${stamp(i)}</span></div></div>`;
   window.loadedFrom=70;
   pane.innerHTML=Array.from({length:30},(_,k)=>html(70+k)).join('');
   pane.scrollTop=pane.scrollHeight;
   window.loads=0;
   let busy=false;
   pane.addEventListener('scroll',()=>{   // at the top: WhatsApp loads 30 older messages and keeps the view where it was
     if(pane.scrollTop>4||busy||loadedFrom===0) return;
     busy=true;
     setTimeout(()=>{const from=Math.max(0,loadedFrom-30);pane.insertAdjacentHTML('afterbegin',Array.from({length:loadedFrom-from},(_,k)=>html(from+k)).join(''));
       pane.scrollTop+= (loadedFrom-from)*60; loadedFrom=from; loads++; busy=false;},250);
   });
   // Hover shows React; React shows the quick tray; 👍 puts the reaction on that message.
   pane.addEventListener('mouseover',e=>{const row=e.target.closest('[role="row"]');if(!row||row.querySelector('[aria-label="React"]'))return;
     const b=document.createElement('div');b.setAttribute('role','button');b.setAttribute('aria-label','React');row.append(b);
     b.addEventListener('click',()=>{const tray=document.createElement('div');tray.setAttribute('role','dialog');
       tray.innerHTML='<div role="button" aria-label="👍"><img alt="👍"></div>';document.body.append(tray);
       tray.querySelector('[aria-label="👍"]').addEventListener('click',()=>{tray.remove();const r=document.createElement('div');r.className='reactions';r.innerHTML='<img alt="👍">';row.querySelector('.message-in').append(r);});});
   });
   window.atNewest=()=>pane.scrollTop+pane.clientHeight>=pane.scrollHeight-4;
   window.at=hhmm=>globalThis.__emtReaderRules.stamped(today,hhmm);
  });
  for(const f of ['content.js','autoread.js','sender.js']) await page.addScriptTag({path:path.join(root,f)});

  // 1. The AWB message (06:15) is not loaded — scroll up, find it, 👍 it, go back to the newest message.
  const target={messageId:'msg-5@g.us',text:'Maa to del 6e937 awb 49749766 Box:4 Wt:66 Orion express to pobc'};
  const r1=await page.evaluate(t=>send({type:'react',chatName:'Paf orion group',text:'👍',target:{...t,sentAt:at('06:15')}}),target);
  assert.deepEqual(r1,{status:'SENT',error:null},'the older AWB message is found and reacted to');
  assert.equal(await page.locator('[data-id="msg-5@g.us"] .reactions img[alt="👍"]').count(),1,'👍 on the AWB message itself');
  assert.equal(await page.locator('.reactions').count(),1,'on no other message');
  assert.ok(await page.evaluate(()=>loads)>=2,'older messages had to be loaded to reach it');
  assert.ok(await page.evaluate(()=>atNewest()),'the chat is left at its newest message');

  // 2. Asked again: already there, never twice.
  const r2=await page.evaluate(t=>send({type:'react',chatName:'Paf orion group',text:'👍',target:{...t,sentAt:at('06:15')}}),target);
  assert.equal(r2.status,'SENT');
  assert.equal(await page.locator('[data-id="msg-5@g.us"] .reactions').count(),1,'not reacted twice');

  // 3. A message that is not in the chat, posted 08:00: stop once the loaded messages are older than that.
  const t3=Date.now();
  const r3=await page.evaluate(()=>send({type:'react',chatName:'Paf orion group',text:'👍',target:{messageId:'nope@g.us',text:'MAA TO DEL AWB 99999999',sentAt:at('08:00')}}));
  assert.equal(r3.status,'FAILED');
  assert.match(r3.error,/^step 1: .*scrolled up past 08:00/,'says it went past the message time');
  assert.ok(Date.now()-t3<40000,'stops at the time, does not scroll the whole budget');
  assert.ok(await page.evaluate(()=>atNewest()),'left at the newest message after a miss too');

  // 4. No time known and not in the chat: stop at the start of the chat.
  const r4=await page.evaluate(()=>send({type:'react',chatName:'Paf orion group',text:'👍',target:{messageId:'nope@g.us',text:'MAA TO DEL AWB 99999999'}}));
  assert.equal(r4.status,'FAILED');
  assert.match(r4.error,/^step 1: .*reached the start of the loaded chat/);
  assert.equal(await page.evaluate(()=>loadedFrom),0,'it went all the way back');
  assert.ok(await page.evaluate(()=>atNewest()));
  console.log('PASS: an older AWB message is found by scrolling up (loading older messages), 👍 placed once, the chat put back at its newest message; a missing one stops at its time or at the start.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
