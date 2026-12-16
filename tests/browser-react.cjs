// sender.js REACT on a synthetic WhatsApp page: hover the message → React → "+" → search "ok" → 🆗,
// then it must SEE the reaction on the message. A missing step answers FAILED naming the step and
// the labels it saw. Run: PLAYWRIGHT_MODULE=<path to playwright> node tests/browser-react.cjs
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
(async()=>{
 const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();
  await page.setContent(`<div id="main"><header><span>Test Group</span><div>Neetu, +91 98765 43210</div></header><div id="pane">
    <div role="row"><div data-id="AWB1" class="msg"><div data-pre-plain-text="[3:25 pm, 3/12/2026] Rupesh: "><span class="selectable-text">MAA TO DEL 6E 698 AWB NO 99990015</span></div></div></div>
  </div><footer><div contenteditable="true" role="textbox"></div><button aria-label="Send"><span data-icon="send"></span></button></footer></div>`);
  await page.evaluate(()=>{
   const listeners=[];
   window.store={readerSettings:{typing:[1,3],navigation:[1,2],wordPauseChance:0}};
   window.chrome={runtime:{id:'test',onMessage:{addListener:fn=>listeners.push(fn)},sendMessage:async()=>({ok:true})},storage:{local:{get:async d=>({...d,...store}),set:async c=>Object.assign(store,c)},onChanged:{addListener(){}}}};
   window.__emtWaCapture={alive:()=>true,chatName:()=>document.querySelector('#main header span').textContent,headerLooksPersonal:()=>false,outgoingTexts:()=>[],
     findRow:(id,text)=>document.querySelector(`[data-id="${id}"]`)||[...document.querySelectorAll('.msg')].find(r=>r.innerText.includes(text||'\u0000'))||null};
   // WhatsApp-like behaviour: hover shows React; React shows the tray with "+"; "+" shows the picker; typing shows 🆗; picking adds the reaction.
   window.noReactButton=false;
   const row=document.querySelector('[role="row"]');
   row.addEventListener('mouseover',()=>{ if(noReactButton||row.querySelector('[aria-label="React"]')) return;
     const b=document.createElement('div'); b.setAttribute('role','button'); b.setAttribute('aria-label','React'); b.innerHTML='<span data-icon="react-outline"></span>'; row.append(b);
     b.addEventListener('click',()=>{ const tray=document.createElement('div'); tray.setAttribute('role','dialog'); tray.id='tray';
       tray.innerHTML='<div role="button" aria-label="👍"><img alt="👍"></div><div role="button" aria-label="More reactions"><span data-icon="plus"></span></div>'; document.body.append(tray);
       tray.querySelector('[aria-label="More reactions"]').addEventListener('click',()=>{ tray.remove(); const pk=document.createElement('div'); pk.setAttribute('role','dialog'); pk.id='picker';
         pk.innerHTML='<input placeholder="Search emoji"><div id="res"></div>'; document.body.append(pk);
         pk.querySelector('input').addEventListener('input',e=>{ if(e.target.value==='ok') pk.querySelector('#res').innerHTML='<span role="button" data-emoji="🆗"><img alt="🆗"></span>'; });
         pk.addEventListener('click',e=>{ if(e.target.closest('[data-emoji="🆗"]')){ pk.remove(); const r=document.createElement('div'); r.className='reactions'; r.innerHTML='<img alt="🆗">'; document.querySelector('.msg').append(r);} });
       });
     });
   });
   window.send=(command)=>new Promise(resolve=>{for(const fn of listeners){if(fn({type:'SEND_COMMAND',command},{},resolve)===true) return;} resolve({status:'NO_LISTENER'});});
  });
  for(const f of ['reader-config.js','autoread.js','sender.js']) await page.addScriptTag({path:path.join(root,f)});
  const cmd={type:'react',chatName:'Test Group',text:'🆗',target:{messageId:'AWB1',text:'MAA TO DEL 6E 698 AWB NO 99990015'}};
  const r1=await page.evaluate(c=>send(c),cmd);
  assert.deepEqual(r1,{status:'SENT',error:null},'reaction placed and seen');
  assert.equal(await page.locator('.msg .reactions img[alt="🆗"]').count(),1);
  // 👍 straight from the quick tray (no "+").
  await page.evaluate(()=>{const tray=()=>document.getElementById('tray');const orig=document.body.append.bind(document.body);
    document.querySelector('[aria-label="React"]').addEventListener('click',()=>setTimeout(()=>{const t=tray();if(t)t.querySelector('[aria-label="👍"]').addEventListener('click',()=>{t.remove();const r=document.createElement('div');r.className='reactions2';r.innerHTML='<img alt="👍">';document.querySelector('.msg').append(r);});},0));});
  const rq=await page.evaluate(c=>send({...c,text:'👍'}),cmd);
  assert.deepEqual(rq,{status:'SENT',error:null},'👍 picked straight from the tray');
  assert.equal(await page.locator('.msg .reactions2 img[alt="👍"]').count(),1);
  const r2=await page.evaluate(c=>send(c),cmd);
  assert.equal(r2.status,'SENT'); assert.equal(await page.locator('.msg .reactions img[alt="🆗"]').count(),1,'already reacted → nothing pressed again');
  await page.evaluate(()=>{document.querySelector('.reactions').remove();document.querySelector('[aria-label="React"]').remove();noReactButton=true;});
  const r3=await page.evaluate(c=>send(c),cmd);
  assert.equal(r3.status,'FAILED'); assert.match(r3.error,/step 2: React button not found/);
  const r4=await page.evaluate(c=>send({...c,target:{messageId:'NOPE',text:'something else'}}),cmd);
  assert.match(r4.error,/step 1/);
  console.log('PASS: 🆗 placed via hover → React → + → search → pick and confirmed; never twice; a missing step names itself.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
