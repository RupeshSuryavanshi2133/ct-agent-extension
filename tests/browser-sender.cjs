// sender.js on a synthetic WhatsApp page: types a reply letter by letter, presses Send, and reports
// SENT only when the outgoing bubble is seen. Never touches a person's draft; BUSY while another
// send (or a reading round) holds the page; UNCONFIRMED when Send was pressed but nothing appeared.
// Run: PLAYWRIGHT_MODULE=<path to playwright> node tests/browser-sender.cjs
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
(async()=>{
 const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 try {
  const page=await browser.newPage();
  await page.setContent('<div id="main"><header><span>Test Group</span><div>Neetu, +91 98765 43210</div></header><div id="pane"></div><footer><div contenteditable="true" role="textbox"></div><button aria-label="Send"><span data-icon="send"></span></button></footer></div>');
  await page.evaluate(()=>{
   const listeners=[];
   window.store={readerSettings:{typing:[1,3],navigation:[1,2],wordPauseChance:0}};
   window.chrome={runtime:{id:'test',onMessage:{addListener:fn=>listeners.push(fn)},sendMessage:async()=>({ok:true})},
     storage:{local:{get:async d=>({...d,...store}),set:async c=>Object.assign(store,c)},onChanged:{addListener(){}}}};
   window.__emtWaCapture={alive:()=>true,chatName:()=>document.querySelector('#main header span').textContent,headerLooksPersonal:()=>false,outgoingTexts:()=>[...document.querySelectorAll('.message-out')].map(e=>e.innerText)};
   window.swallowSend=false;window.sendClicks=0;
   document.querySelector('[data-icon="send"]').closest('button').addEventListener('click',()=>{
    sendClicks++;
    if(swallowSend) return;
    const box=document.querySelector('[role="textbox"]');
    const b=document.createElement('div');b.className='message-out';const sp=document.createElement('span');sp.className='selectable-text';sp.innerText=box.innerText;b.append(sp);
    document.querySelector('#pane').append(b);box.innerHTML='';
   });
   window.send=(command)=>new Promise(resolve=>{for(const fn of listeners){if(fn({type:'SEND_COMMAND',command},{},resolve)===true) return;} resolve({status:'NO_LISTENER'});});
  });
  for(const f of ['reader-config.js','autoread.js','sender.js']) await page.addScriptTag({path:path.join(root,f)});

  const r1=await page.evaluate(()=>send({chatName:'Test Group',text:'Noted sir, pickup aaj hoga. नमस्ते सर 🙏'}));
  assert.deepEqual(r1,{status:'SENT'});
  assert.equal(await page.locator('.message-out').last().innerText(),'Noted sir, pickup aaj hoga. नमस्ते सर 🙏','typed exactly, Hindi and emoji intact');
  assert.equal(await page.locator('[role="textbox"]').innerText(),'','the box is empty after sending');

  await page.evaluate(()=>{document.querySelector('[role="textbox"]').innerText='my own draft';});
  const r2=await page.evaluate(()=>send({chatName:'Test Group',text:'hello'}));
  assert.equal(r2.status,'FAILED'); assert.match(r2.error,/draft is never touched/);
  assert.equal(await page.locator('[role="textbox"]').innerText(),'my own draft','a person\'s draft is left exactly as it was');
  await page.evaluate(()=>{document.querySelector('[role="textbox"]').innerHTML='';store.readerSettings.typing=[25,25];});

  const [a,b]=await page.evaluate(()=>Promise.all([send({chatName:'Test Group',text:'first reply with some length'}),new Promise(r=>setTimeout(r,50)).then(()=>send({chatName:'Test Group',text:'second'}))]));
  assert.equal(a.status,'SENT'); assert.equal(b.status,'BUSY','one robot on the page at a time');
  await page.evaluate(()=>{store.readerSettings.typing=[1,3];});

  await page.evaluate(()=>{swallowSend=true;});
  const r4=await page.evaluate(()=>send({chatName:'Test Group',text:'lost one'}));
  assert.equal(r4.status,'UNCONFIRMED','Send pressed but no bubble seen — never reported as SENT');
  await page.evaluate(()=>{swallowSend=false;document.querySelector('[role="textbox"]').innerHTML='';});

  // WhatsApp swallowing the FIRST letter while it swaps the empty box's placeholder (seen live 2026-12-03).
  await page.evaluate(()=>{const box=document.querySelector('[role="textbox"]');window.swallowed=0;box.addEventListener('input',function once(){if(box.innerText.length===1&&!swallowed){swallowed++;box.innerHTML='';}});});
  const r6=await page.evaluate(()=>send({chatName:'Test Group',text:'AWB 312-49442433 booked'}));
  assert.equal(r6.status,'SENT','the swallowed first letter is typed again');
  assert.equal(await page.locator('.message-out').last().innerText(),'AWB 312-49442433 booked','nothing missing at the start');

  const clicksBefore=await page.evaluate(()=>sendClicks);
  const r5=await page.evaluate(()=>send({chatName:'Another Group',text:'wrong chat'}));
  assert.equal(r5.status,'FAILED','a chat that cannot be opened by exact name is not written to');
  assert.equal(await page.evaluate(()=>sendClicks),clicksBefore,'Send was never pressed for it');

  console.log('PASS: reply typed exactly (Hindi + emoji) and confirmed, a draft is never touched, BUSY while another send runs, UNCONFIRMED without a bubble, a chat it cannot open gets nothing.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
