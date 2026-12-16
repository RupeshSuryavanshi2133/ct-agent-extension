const path=require('node:path');
const root=path.resolve(__dirname,'..');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs=require('fs');
const superfast=process.env.READER_PRESET==='superfast';
(async()=>{
 const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 const page=await browser.newPage({viewport:{width:1000,height:800}});
 await page.setContent('<style>#main{height:700px}#pane{height:300px;width:700px;overflow-y:scroll}#space{height:6000px;position:relative}.message-in{position:absolute;height:60px;width:650px}</style><div id="main"><header><span data-testid="conversation-info-header-chat-title">Test Group</span></header><div id="pane"><div id="space"></div></div></div>');
 await page.evaluate(()=>{
 window.captured=[];window.chrome={runtime:{id:'test',sendMessage:async msg=>{await new Promise(r=>setTimeout(r,5));window.captured.push(msg);return {ok:true};},onMessage:{addListener(){}}},storage:{local:{get:(d,cb)=>{const value={...d,capture:true,channelListOnly:false,chats:[{name:'Test Group',kind:'group'}]};if(cb)cb(value);return Promise.resolve(value);}},onChanged:{addListener(){}}}};
 });
 await page.addScriptTag({path:path.join(root,'reader-config.js')});
 await page.evaluate(()=>{
 const today=globalThis.__emtReaderRules.day();const [year,month,day]=today.split('-');
 const pane=document.querySelector('#pane'),space=document.querySelector('#space');
 function render(){
  const start=Math.max(0,Math.floor(pane.scrollTop/60)-2),end=Math.min(100,start+10);
  space.innerHTML=Array.from({length:end-start},(_,offset)=>{
   const i=start+offset,stamp=`${String(10+Math.floor(i/60)).padStart(2,'0')}:${String(i%60).padStart(2,'0')}`;
   return `<div class="message-in" ${i%2===0?`data-id="msg-${i}@g.us"`:''} style="top:${i*60}px"><div data-pre-plain-text="[${stamp}, ${day}/${month}/${year}] Sender: "><span class="selectable-text">Message ${i}</span></div><span>${stamp}</span></div>`;
  }).join('');pane.removeAttribute('aria-busy');
 }
 let timer;pane.addEventListener('scroll',()=>{pane.setAttribute('aria-busy','true');clearTimeout(timer);timer=setTimeout(render,80);});render();
 });
 await page.addScriptTag({path:path.join(root,'content.js')});
 const testSettings=superfast ? "rules.preset('superfast')" : "rules.sanitize({renderPoll:50,renderWait:2000,readingBase:0,readingPerWord:0,longPostBonus:0,readingCap:0,skimPause:[0,0],bottomPause:[0,0],wheelPause:[0,0],readingBreak:[0,0],newPixels:[150,150],knownPixels:[150,150]})";
 const source=fs.readFileSync(path.join(root,'autoread.js'),'utf8').replace('})();',`settings=${testSettings};MAX_STEPS=1000;window.testReader={readDown,seekStart,refreshCapturedMemory,waitForMessages};})();`);
 await page.addScriptTag({content:source});
 if (superfast) {
  const upward=await page.evaluate(async()=>{
    document.querySelector('#pane').scrollTop=5700;
    await new Promise(resolve=>setTimeout(resolve,150));
    const state={};
    const complete=await testReader.seekStart({name:'Test Group'},state,true);
    await __emtWaCapture.drain();
    return {complete,boundaryKnown:state.boundaryKnown,count:new Set(captured.flatMap(m=>(m.records||[]).map(r=>r.text))).size};
  });
  if (!upward.complete || !upward.boundaryKnown || upward.count!==100) throw Error('Upward Superfast coverage: '+JSON.stringify(upward));
  console.log('PASS: Superfast upward scan captures all 100 messages and confirms the day boundary.');
 }
 const result=await page.evaluate(async()=>{const seen=new Set();const scan=window.__emtWaCapture.scan;window.__emtWaCapture.scan=()=>{const s=scan();for(const row of s.entries||[])seen.add(row.id);return s;};const complete=await window.testReader.readDown('Test Group');await window.__emtWaCapture.drain();return {complete,seen:seen.size,texts:[...new Set(window.captured.flatMap(msg=>(msg.records||[]).map(row=>row.text)))],scan:window.__emtWaCapture.scan()};});
 if(!result.complete||result.texts.length!==100||result.seen!==100)throw Error(JSON.stringify({complete:result.complete,count:result.texts.length,missing:Array.from({length:100},(_,i)=>`Message ${i}`).filter(text=>!result.texts.includes(text)),scan:result.scan}));
 console.log('PASS: '+(superfast?'Superfast':'Default-step')+' downward scan: all 100 mixed-layout messages captured with delayed rendering and queue acknowledgement.');
 await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
