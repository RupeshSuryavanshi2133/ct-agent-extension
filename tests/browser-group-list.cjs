// Search OFF mode for GROUPS (2026-10-15): a group is opened from the CHATS list by scrolling and
// clicking its exact name — never by typing — and a chat that turns out to be a person's is not read.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
(async()=>{
 const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 try {
  const page=await browser.newPage();
  await page.setContent('<style>#list{height:210px;overflow-y:auto;width:400px}#space{height:2100px;position:relative}.row{height:70px;position:absolute;width:100%}#main{height:200px;overflow:auto}</style><header><h1>Chats</h1></header><aside id="side"><input type="search" aria-label="Search"><div id="list"><div id="space"></div></div></aside><div id="main"><header><span>Original</span></header><div style="height:900px">Message pane</div><div contenteditable="true">DO NOT EDIT</div></div>');
  await page.evaluate(()=>{
   window.chrome={runtime:{id:'test',onMessage:{addListener(){}}},storage:{onChanged:{addListener(){}}}};
   // The Chats list mixes groups and PEOPLE. "Ramesh" is a person; "Pune Loads 2" a group far down.
   const names=Array.from({length:30},(_,i)=>i===4?'Ramesh':`Pune Loads ${i}`);
   const personal=new Set(['Ramesh']);
   const header=()=>document.querySelector('#main header');
   window.__emtWaCapture={alive:()=>true,chatName:()=>header().querySelector('span').textContent,
     headerLooksPersonal:()=>header().innerText.split('\n').slice(1).some(l=>/^(online|last seen\b.*)$/i.test(l.trim()))};
   window.clicks=[];window.searchEdits=0;
   document.querySelector('input').addEventListener('input',()=>searchEdits++);
   const list=document.querySelector('#list'),space=document.querySelector('#space');
   window.renderList=()=>{
    const start=Math.floor(list.scrollTop/70);
    space.innerHTML=Array.from({length:Math.min(5,names.length-start)},(_,j)=>{
     const i=start+j,n=names[i];
     // the preview names ANOTHER group — it must never be the match
     return `<div class="row" role="listitem" style="top:${i*70}px"><span title="${n}" data-name="${n}">${n}</span><span title="Pune Loads 20: truck chahiye">Pune Loads 20: truck chahiye</span></div>`;
    }).join('');
    for(const el of space.querySelectorAll('[data-name]')) el.addEventListener('click',()=>{
     clicks.push(el.dataset.name);
     header().innerHTML=`<span>${el.dataset.name}</span>`+(personal.has(el.dataset.name)?'<div>last seen today at 10:02</div>':'<div>Neetu, +91 98765 43210</div>');
    });
   };
   let timer;list.addEventListener('scroll',()=>{clearTimeout(timer);timer=setTimeout(renderList,30);});renderList();
  });
  await page.addScriptTag({path:path.join(root,'reader-config.js')});
  const source=fs.readFileSync(path.join(root,'autoread.js'),'utf8').replace('})();',`window.listTest={openChat,reset:()=>{cancelled=false;operationDeadline=Date.now()+8000;settings={...rules.sanitize(),sidebarPause:70,sidebarSteps:30,openWait:100,searchPoll:20};OPEN_WAIT_MS=150;}};})();`);
  await page.addScriptTag({content:source});

  const opened=await page.evaluate(async()=>{listTest.reset();return listTest.openChat({name:'Pune Loads 20',kind:'group'});});
  assert.equal(opened,true,'the group far down the Chats list is found by scrolling');
  assert.deepEqual(await page.evaluate(()=>clicks),['Pune Loads 20'],'the name span was clicked, never a preview naming the group');
  assert.equal(await page.evaluate(()=>searchEdits),0,'nothing typed into search');
  assert.equal(await page.locator('#main [contenteditable]').textContent(),'DO NOT EDIT');

  const person=await page.evaluate(async()=>{listTest.reset();document.querySelector('#list').scrollTop=0;try{await listTest.openChat({name:'Ramesh',kind:'group'});return 'opened';}catch(e){return e.message;}});
  assert.match(person,/opened a personal chat, not a group — it was not read/);

  const missing=await page.evaluate(async()=>{listTest.reset();try{await listTest.openChat({name:'Gujarat Trucks',kind:'group'});}catch(e){return e.message;}});
  assert.match(missing,/Group not found within sidebar scan limit.*filter is All/);
  assert.equal(await page.evaluate(()=>searchEdits),0,'no search fallback on failure');

  const previous=await page.evaluate(async()=>{listTest.reset();document.querySelector('input').value='old';try{await listTest.openChat({name:'Pune Loads 1',kind:'group'});}catch(e){return e.message;}});
  assert.match(previous,/Clear the Chats search box manually/);
  console.log('PASS: a group opens from the Chats list by scrolling, preview text never matches, no typing, a person\'s chat is refused, a missing group says where to look, an existing search is left alone.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
