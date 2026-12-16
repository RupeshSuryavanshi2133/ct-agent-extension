const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
(async () => {
 const browser = await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 try {
  const page = await browser.newPage();
  const errors=[]; page.on('pageerror', e=>errors.push(e.message));
  await page.route('http://extension.test/**', route=>{
   const name = new URL(route.request().url()).pathname.slice(1);
   const file = path.join(root,name);
   if (!fs.existsSync(file)) return route.fulfill({status:404,body:''});
   return route.fulfill({body:fs.readFileSync(file),contentType:name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html'});
  });
  await page.addInitScript(()=>{
   const listeners=[];window.store=JSON.parse(localStorage.getItem('mockStorage')||'null')||{dailyScan:false,chats:[...Array.from({length:42},(_,i)=>({name:'Channel '+i,kind:'channel'})),{name:'Group A',kind:'group'}]};
   window.chrome={storage:{local:{get:async defaults=>({...defaults,...store}),set:async change=>{Object.assign(store,change);localStorage.setItem('mockStorage',JSON.stringify(store));listeners.forEach(fn=>fn({},'local'));}},onChanged:{addListener:fn=>listeners.push(fn)}},runtime:{sendMessage:async()=>({ok:true})}};
  });
  await page.goto('http://extension.test/options.html');
  // Groups are selectable too (2026-10-15): 42 channels + 1 group = 43 checkboxes, one shared limit of 40.
  await page.waitForFunction(()=>document.querySelectorAll('#list input[type=checkbox]').length===43);
  assert.equal(await page.locator('#channelListOnly').isChecked(),true);
  await page.getByRole('checkbox',{name:'Read group Group A',exact:true}).check();
  await page.waitForFunction(()=>store.channelSelection?.includes('Group A'));
  for(let i=0;i<39;i++) {
    await page.getByRole('checkbox',{name:'Read channel Channel '+i,exact:true}).check();
    await page.waitForFunction(n=>store.channelSelection?.length===n,i+2);
  }
  assert.equal(await page.getByRole('checkbox',{name:'Read channel Channel 39',exact:true}).isDisabled(),true,'the group counts toward the limit of 40');
  assert.equal(await page.locator('#list tr').count(),43,'unselected chats are preserved');
  await page.getByRole('checkbox',{name:'Read channel Channel 0',exact:true}).uncheck();
  await page.waitForFunction(()=>store.channelSelection.length===39);
  await page.getByRole('checkbox',{name:'Read channel Channel 39',exact:true}).check();
  await page.waitForFunction(()=>store.channelSelection.includes('Channel 39'));
  await page.reload();
  await page.waitForFunction(()=>document.querySelectorAll('#list input[type=checkbox]').length===43);
  assert.equal(await page.getByRole('checkbox',{name:'Read channel Channel 39',exact:true}).isChecked(),true,'selection survives reload');
  assert.equal(await page.getByRole('checkbox',{name:'Read group Group A',exact:true}).isChecked(),true,'the group stays selected');
  assert.equal(await page.locator('#channelListOnly').isChecked(),true);
  await page.locator('#timingSuperfast').click();
  await page.waitForFunction(()=>store.readerSettings?.wheelViewport===40);
  assert.equal(await page.locator('#timing-readingPerWord-0').inputValue(),'0');
  assert.equal(await page.locator('#timing-renderWait-0').inputValue(),'1800');
  assert.equal(await page.evaluate(()=>store.dailyScan),false,'preset preserves the chosen daily-scan setting');
  await page.locator('#timing-wheelPause-0').fill('12');
  await page.locator('#saveTimings').click();
  await page.waitForFunction(()=>store.readerSettings.wheelPause[0]===12);
  await page.locator('#timingDefault').click();
  await page.waitForFunction(()=>store.readerSettings.wheelViewport===15);
  assert.deepEqual(errors,[]);
  console.log('PASS: persisted group + channel selection and the shared 40 limit; Superfast button persists and displays settings, custom edits save, Default restores, daily-scan choice preserved.');
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
