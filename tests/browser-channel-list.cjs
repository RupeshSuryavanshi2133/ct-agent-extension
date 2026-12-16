const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
(async()=>{
 const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 try {
  const page=await browser.newPage();
  await page.setContent('<style>#list{height:210px;overflow-y:auto;width:400px}#space{height:1400px;position:relative}.row{height:70px;position:absolute;width:100%}#main{height:200px;overflow:auto}</style><header><h1>Channels</h1></header><aside id="side"><input type="search" aria-label="Search"><div id="list"><div id="space"></div></div></aside><div id="main"><header>Original</header><div style="height:900px">Message pane</div><div contenteditable="true">DO NOT EDIT</div></div>');
  await page.evaluate(()=>{
   window.chrome={runtime:{id:'test',onMessage:{addListener(){}}},storage:{onChanged:{addListener(){}}}};
   window.__emtWaCapture={alive:()=>true,chatName:()=>document.querySelector('#main header').textContent};
   window.clicks=[];window.searchEdits=0;
   document.querySelector('input').addEventListener('input',()=>searchEdits++);
   const list=document.querySelector('#list'),space=document.querySelector('#space');
   window.renderList=()=>{
    const start=Math.floor(list.scrollTop/70);
    space.innerHTML=Array.from({length:Math.min(5,20-start)},(_,j)=>{
     const i=start+j;
     return `<div class="row" role="listitem" style="top:${i*70}px"><span title="Channel ${i}" data-name="Channel ${i}">Channel ${i}</span><span title="Channel 12">Channel 12</span></div>`;
    }).join('');
    for(const name of space.querySelectorAll('[data-name]')) name.addEventListener('click',()=>{
     clicks.push(name.dataset.name);document.querySelector('#main header').textContent=name.dataset.name;
    });
   };
   let timer;list.addEventListener('scroll',()=>{clearTimeout(timer);timer=setTimeout(renderList,30);});renderList();
  });
  await page.addScriptTag({path:path.join(root,'reader-config.js')});
  const source=fs.readFileSync(path.join(root,'autoread.js'),'utf8').replace('})();',`window.listTest={openChat,stop:()=>{cancelled=true;},reset:()=>{cancelled=false;operationDeadline=Date.now()+5000;settings={...rules.sanitize(),sidebarPause:70,sidebarSteps:20,openWait:100,searchPoll:20};OPEN_WAIT_MS=100;}};})();`);
  await page.addScriptTag({content:source});
  const result=await page.evaluate(async()=>{listTest.reset();return listTest.openChat({name:'Channel 12',kind:'channel'});});
  assert.equal(result,true);
  assert.deepEqual(await page.evaluate(()=>clicks),['Channel 12'],'preview text never matches; inner span handles the click');
  assert.equal(await page.evaluate(()=>searchEdits),0);
  assert.equal(await page.locator('#main').evaluate(e=>e.scrollTop),0,'only sidebar scrolls during navigation');
  assert.equal(await page.locator('#main [contenteditable]').textContent(),'DO NOT EDIT');
  const missing=await page.evaluate(async()=>{listTest.reset();try{await listTest.openChat({name:'Missing',kind:'channel'});}catch(e){return e.message;}});
  assert.match(missing,/not found within sidebar scan limit/);
  assert.equal(await page.evaluate(()=>searchEdits),0,'no search fallback on failure');
  const previous=await page.evaluate(async()=>{listTest.reset();document.querySelector('input').value='old search';try{await listTest.openChat({name:'Channel 1',kind:'channel'});}catch(e){return e.message;}});
  assert.match(previous,/Clear the Channels search box manually/);
  assert.equal(await page.locator('input').inputValue(),'old search','does not edit existing search');
  const stopped=await page.evaluate(async()=>{document.querySelector('input').value='';listTest.reset();setTimeout(listTest.stop,10);return listTest.openChat({name:'Channel 1',kind:'channel'});});
  assert.equal(stopped,false);
  // A group is looked for in the CHATS list, never in the Channels list: this page has no Chats
  // section, so it fails on navigation and clicks nothing here.
  const groupHere=await page.evaluate(async()=>{listTest.reset();try{await listTest.openChat({name:'Channel 3',kind:'group'});}catch(e){return e.message;}});
  assert.match(groupHere,/Could not switch to Chats/);
  const wrongKind=await page.evaluate(async()=>{listTest.reset();try{await listTest.openChat({name:'Channel 3',kind:'person'});}catch(e){return e.message;}});
  assert.match(wrongKind,/reads only selected groups and channels/);
  const duplicate=await page.evaluate(async()=>{
   listTest.reset();document.querySelector('#space').innerHTML='<div role="row"><span title="Twin">Twin</span></div><div role="row"><span title="Twin">Twin</span></div>';
   try{await listTest.openChat({name:'Twin',kind:'channel'});}catch(e){return e.message;}
  });
  assert.match(duplicate,/Multiple channels/);
  assert.deepEqual(await page.evaluate(()=>clicks),['Channel 12']);
  console.log('PASS: virtualized sidebar lookup, inner-name click, preview exclusion, zero search edits, missing/duplicate channels, existing search, Stop, a group never looked for in Channels, other kinds refused.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
