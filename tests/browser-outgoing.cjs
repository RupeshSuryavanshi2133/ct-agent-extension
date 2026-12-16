// Which messages did THIS number send? WhatsApp dropped the `.message-out` class and the `true_` id
// prefix (seen live 2026-12-03: every reply came back UNCONFIRMED and the agent answered messages
// typed on its own number). content.js's isOutgoing() reads ticks, the bubble tail and the bubble's
// side of the chat instead. Run: PLAYWRIGHT_MODULE=<path to playwright> node tests/browser-outgoing.cjs
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const now=new Date(), day=`${now.getDate()}/${now.getMonth()+1}/${now.getFullYear()}`;
const pre=(t,who)=>`[${t}, ${day}] ${who}: `;
// Rows as WhatsApp draws them now: no direction class, bare ids, the bubble placed left or right.
const row=(id,side,inner,text,t,who)=>`<div data-id="${id}" class="row"><div class="wrap ${side}"><div class="bubble">${inner}<div data-pre-plain-text="${pre(t,who)}"><span class="selectable-text">${text}</span></div><span>${t}</span></div></div></div>`;
(async()=>{
 const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 try {
  const page=await browser.newPage({viewport:{width:1200,height:900}});
  await page.setContent(`<style>#main{width:900px;margin-left:300px}.wrap{display:flex;padding:2px 60px}.wrap.right{justify-content:flex-end}.bubble{max-width:65%;padding:6px}</style>
  <div id="main"><header><span data-testid="conversation-info-header-chat-title">Test Group</span></header><div data-id="date-marker"><span>Today</span></div>
  ${row('3EB0AAA1','right','<span data-icon="msg-dblcheck"></span>','Ticked reply','10:00 am','Orion Express')}
  ${row('A5BBB222','right','','Typed on the phone of this number, a fairly long line so the bubble is wide','10:01 am','Orion Express')}
  ${row('AC0CCC33','left','<div data-testid="quoted-message"><span data-icon="msg-dblcheck"></span>quoted</div>','Quoting our message','10:02 am','Rakesh Lucas')}
  ${row('AC0DDD44','left','','Please arrange pickup from Pune to Delhi today, we need a 32 ft vehicle urgently','10:03 am','Rakesh Lucas')}
  ${row('AC0EEE55','left','<span data-icon="tail-in"></span>','Tail in','10:04 am','Rakesh Lucas')}
  ${row('true_120363@g.us_3EB0FFF6','left','','Old-format own id','10:05 am','Orion Express')}
  </div>`);
  await page.evaluate(()=>{window.captured=[];window.chrome={runtime:{id:'test',sendMessage:async m=>{captured.push(m);return {ok:true};},onMessage:{addListener(){}}},storage:{local:{get:(d,cb)=>{const v={...d,capture:true,channelListOnly:false,chats:[{name:'Test Group',kind:'group'}]};if(cb)cb(v);return Promise.resolve(v);}},onChanged:{addListener(){}}}};});
  for(const f of ['reader-config.js','content.js']) await page.addScriptTag({path:path.join(root,f)});
  const r=await page.evaluate(async()=>{__emtWaCapture.scan();await __emtWaCapture.drain();return {records:captured.flatMap(m=>m.records||[]),out:__emtWaCapture.outgoingTexts()};});
  const fromMe=Object.fromEntries(r.records.map(x=>[x.text,!!x.fromMe]));
  assert.equal(r.records.length,6,'all six rows captured');
  assert.equal(fromMe['Ticked reply'],true,'a delivery tick = ours');
  assert.equal(fromMe['Typed on the phone of this number, a fairly long line so the bubble is wide'],true,'a bubble against the right edge = ours, with no class and no tick');
  assert.equal(fromMe['Quoting our message'],false,'a tick inside a QUOTED message does not make the row ours');
  assert.equal(fromMe['Please arrange pickup from Pune to Delhi today, we need a 32 ft vehicle urgently'],false,'a long incoming bubble on the left is not ours');
  assert.equal(fromMe['Tail in'],false);
  assert.equal(fromMe['Old-format own id'],true,'the old true_ id still counts');
  assert.deepEqual(r.out.sort(),['Old-format own id','Ticked reply','Typed on the phone of this number, a fairly long line so the bubble is wide'].sort(),'sender.js sees the same three');
  console.log('browser-outgoing: 8 checks passed');
 } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exit(1);});
