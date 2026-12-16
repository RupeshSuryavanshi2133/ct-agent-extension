// 2026-10-15: a visit starts at WhatsApp's own "N unread messages" marker. The finder must take the
// real divider and never a post whose text happens to say the same words.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
(async()=>{
 const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();
  const load=async(html)=>{
   await page.setContent(html);
   await page.evaluate(()=>{window.chrome={runtime:{id:'t',onMessage:{addListener(){}}},storage:{local:{get:(d,cb)=>cb(d)},onChanged:{addListener(){}}}};});
   await page.addScriptTag({path:path.join(root,'reader-config.js')});await page.addScriptTag({path:path.join(root,'content.js')});
   return page.evaluate(()=>window.__emtWaCapture.unreadMarker()?.el?.textContent??null);
  };
  assert.equal(await load('<div id="main"><div class="message-in" data-id="x"><span>3 unread messages</span></div><div><span>12 unread messages</span></div></div>'),'12 unread messages','the divider, not the post');
  assert.equal(await load('<div id="main"><div class="message-in"><span>5 unread messages</span></div></div>'),null,'a post saying the words is not a marker');
  assert.equal(await load('<div id="main"><div><span>1 unread message</span></div></div>'),'1 unread message','singular');
  assert.equal(await load('<div id="main"><div><span>4 अपठित संदेश</span></div></div>'),'4 अपठित संदेश','Hindi WhatsApp');
  assert.equal(await load('<div id="side"><span>7 unread messages</span></div><div id="main"></div>'),null,'only inside the open chat');
  // the time of the message just ABOVE the marker — what autoread.js compares with the last one it read
  await load('<div id="main"><div>TODAY</div><div class="message-in" data-id="a"><div data-pre-plain-text="[3:00 pm, 15/10/2026] +91 98765 43210: "><span class="selectable-text">Pune to Nashik</span></div></div><div><span>2 unread messages</span></div><div class="message-in" data-id="b"><div data-pre-plain-text="[3:20 pm, 15/10/2026] +91 98765 43210: "><span class="selectable-text">Pune to Delhi</span></div></div></div>');
  const before=await page.evaluate(()=>window.__emtWaCapture.unreadMarker()?.lastBeforeAt);
  assert.equal(before,new Date('2026-10-15T15:00:00+05:30').toISOString(),'the 3:00 pm message above the marker, not the 3:20 one below');
  console.log('PASS: the unread marker is the divider in the open chat, singular/plural/Hindi, never a post that says the words.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
