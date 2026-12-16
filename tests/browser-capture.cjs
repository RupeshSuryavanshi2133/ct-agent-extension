const path=require('node:path');
const root=path.resolve(__dirname,'..');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs=require('fs');
(async()=>{
 const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 const page=await browser.newPage({viewport:{width:1000,height:900}});
 await page.setContent(`<style>.message-in{min-height:40px}#main{height:800px}</style><div id="main"><header><span data-testid="conversation-info-header-chat-title">Test Group</span></header><div data-id="date-marker"><span>Today</span></div>
 <div data-id="short@g.us"><div class="message-in"><span class="selectable-text">Hi</span><span>10:00 AM</span></div></div>
 <div class="message-in"><span class="selectable-text">ID-less normal text</span><span>10:01 AM</span></div>
 <div data-id="quote@g.us" class="message-in"><div data-testid="quoted-message"><span class="selectable-text">This is an old quoted load that is much longer than the new actual message body.</span></div><span class="selectable-text">New load</span><span>10:02 AM</span></div>
 <div data-id="more@g.us" class="message-in"><span class="selectable-text" id="body">Partial load text</span><span role="button" id="more">Read more</span><span>10:03 AM</span></div></div>`);
 await page.evaluate(()=>{
 window.captured=[];window.storageListeners=[];window.chrome={runtime:{id:'test',sendMessage:async msg=>{window.captured.push(msg);return {ok:true};},onMessage:{addListener(){}}},storage:{local:{get:(d,cb)=>{const value={...d,capture:true,channelListOnly:false,chats:[{name:'Test Group',kind:'group'}]};if(cb)cb(value);return Promise.resolve(value);}},onChanged:{addListener(fn){storageListeners.push(fn);}}}};
 document.querySelector('#more').onclick=()=>{document.querySelector('#body').textContent='Full load text with every line, destination, weight and phone number 9876543210';document.querySelector('#more').remove();};
 });
 await page.addScriptTag({path:path.join(root,'reader-config.js')});
 await page.addScriptTag({path:path.join(root,'content.js')});
 const first=await page.evaluate(async()=>{const s=window.__emtWaCapture.scan();await window.__emtWaCapture.drain();return {s,records:window.captured.flatMap(m=>m.records||[])};});
 if(first.s.taken!==4)throw Error('Missing or duplicated rows: '+JSON.stringify(first));
 if(!first.records.some(r=>r.text==='Hi'))throw Error('Short text skipped');
 if(!first.records.some(r=>r.text==='ID-less normal text'))throw Error('Mixed id-less row skipped');
 if(first.records.find(r=>r.id==='quote@g.us').text!=='New load')throw Error('Quoted text replaced body');
 if(!first.s.unresolved)throw Error('Truncated row not tracked');
 let source=fs.readFileSync(path.join(root,'autoread.js'),'utf8').replace('})();','window.testReader={captureCurrent};})();');
 await page.addScriptTag({content:source});
 const expanded=await page.evaluate(async()=>{const s=await window.testReader.captureCurrent('Test Group');return {s,records:window.captured.flatMap(m=>m.records||[])};});
 if(expanded.s.unresolved!==0)throw Error('Expanded row not resolved');
 if(!expanded.records.some(r=>r.id==='more@g.us'&&!r.truncated&&r.text.includes('9876543210')))throw Error('Full body not captured');
 const scope=await page.evaluate(async()=>{
  captured=[];
  const changes={channelListOnly:{newValue:true},channelSelection:{newValue:['Another Channel']}};
  for(const fn of storageListeners) fn(changes,'local');
  const excluded=__emtWaCapture.scan();await __emtWaCapture.drain();
  const before=captured.length;
  for(const fn of storageListeners) fn({chats:{newValue:[{name:'Test Channel',kind:'channel'}]},channelSelection:{newValue:['Test Channel']}},'local');
  document.querySelector('#main header span').textContent='Test Channel';
  const included=__emtWaCapture.scan();await __emtWaCapture.drain();
  return {excluded,before,included};
 });
 if(!scope.excluded.notListed||scope.before!==0||scope.included.taken!==4)throw Error('Capture scope filtering: '+JSON.stringify(scope));
 console.log('PASS: mixed layouts, short text, quoted replies, date markers inside data-id, and inline Read more expansion.');
 await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
