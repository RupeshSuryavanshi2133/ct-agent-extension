// 2026-10-15, the user's rule: every message is read — a post FORWARDED into a group (from a channel
// or another chat) included. Two shapes: a forwarded bubble with its own body, and a channel card
// whose body carries no selectable-text (the reader falls back to the row's text). The "Forwarded" /
// forward-count / "View channel" lines are chrome, not the post; the phone number must survive.
// ⚠ Synthetic DOM — WhatsApp's real forwarded markup was not available to copy.
const path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
(async()=>{
 const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:1000,height:900}});
  const pre='[10:05 am, 15/10/2026] +91 98765 43210: ';
  await page.setContent(`<div id="main"><header><span data-testid="conversation-info-header-chat-title">Pune Loads</span></header><div><span>Today</span></div>
   <div data-id="false_1203@g.us_AAA_919876543210@c.us" class="message-in"><div data-pre-plain-text="${pre}"><span>Forwarded</span><span class="selectable-text">Pune to Delhi 10 ton 20 ft 9876543210</span><span>10:05 am</span></div></div>
   <div data-id="false_1203@g.us_BBB_919876543210@c.us" class="message-in"><div data-pre-plain-text="[10:06 am, 15/10/2026] +91 98765 43210: "><span>Forwarded</span><div>Shivay Transport</div><div>Nashik to Surat 9 ton loading 10:30 am</div><div>8208672019</div><span>34</span><span>View channel</span><span>10:06 am</span></div></div></div>`);
  await page.evaluate(()=>{window.captured=[];window.chrome={runtime:{id:'t',sendMessage:async m=>{captured.push(m);return{ok:true};},onMessage:{addListener(){}}},storage:{local:{get:(d,cb)=>{const v={...d,capture:true,channelListOnly:true,chats:[{name:'Pune Loads',kind:'group'}],channelSelection:['Pune Loads']};if(cb)cb(v);return Promise.resolve(v);}},onChanged:{addListener(){}}}};});
  await page.addScriptTag({path:path.join(root,'reader-config.js')});await page.addScriptTag({path:path.join(root,'content.js')});
  const records=await page.evaluate(async()=>{__emtWaCapture.scan();await __emtWaCapture.drain();return captured.flatMap(m=>m.records||[]);});
  assert.equal(records.length,2,'both forwarded posts are read');
  const a=records.find(r=>r.id.includes('_AAA_')),b=records.find(r=>r.id.includes('_BBB_'));
  assert.equal(a.text,'Pune to Delhi 10 ton 20 ft 9876543210');
  assert.equal(a.senderPhone,'9876543210','the group member who forwarded it');
  assert.match(b.text,/Nashik to Surat 9 ton loading 10:30 am/,'a time that is part of the post stays');assert.match(b.text,/8208672019/,'the phone line survives');
  assert.doesNotMatch(b.text,/Forwarded|View channel|^34$/m,'forward chrome is not part of the post');
  console.log('PASS: forwarded posts in a group are read — own body or channel card — with the sender, without the forward chrome.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
