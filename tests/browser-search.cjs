// Synthetic DOM: exercises native contenteditable editing and replacement.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '..');
(async () => {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.setContent('<header><h1>Channels</h1></header><section id="side"></section><div id="main"><div contenteditable="true" aria-label="Search">DO NOT EDIT</div></div>');
    await page.addScriptTag({ path: path.join(root, 'reader-config.js') });
    await page.evaluate(() => { window.chrome = { runtime: { id: 'test' } }; });
    const src = fs.readFileSync(process.env.READER_SOURCE || path.join(root, 'autoread.js'), 'utf8');
    await page.addScriptTag({ content: src.slice(0, src.indexOf('  const isOpen =')) + `
      window.testSearch = { ready: sectionReady, type: (q, typo = false) => typeSearch(searchBox(), q, 'channel', {enabled: typo, used: false}),
        setup() { cancelled = false; operationDeadline = Date.now() + 12000;
          settings = {...settings, typing: [2,2], typoPause: [2,2], correctionPause: [2,2], wordPauseChance: 0}; },
        stop() { cancelled = true; }, budget(ms) { operationDeadline = Date.now() + ms; } };
    })();` });
    await page.evaluate(() => {
      document.querySelector('header').insertAdjacentHTML('beforeend', '<nav><button aria-label="Chats" aria-selected="false"><span>Chats</span></button><button aria-label="Channels" aria-selected="true">Channels</button></nav>');
    });
    assert.equal(await page.evaluate(() => testSearch.ready('Channels')), true, 'Chats text in navigation must not block the Channels panel');
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<h2 id="stale">Chats</h2>'));
    assert.equal(await page.evaluate(() => testSearch.ready('Channels')), true, 'mixed headings resolve using the selected rail button');
    assert.equal(await page.evaluate(() => testSearch.ready('Chats')), false, 'never search the inactive section');
    await page.evaluate(() => {
      for (const button of document.querySelectorAll('nav button')) button.removeAttribute('aria-selected');
      document.querySelector('[aria-label="Channels"]').insertAdjacentHTML('beforeend', '<span data-icon="newsletter-filled"></span>');
    });
    assert.equal(await page.evaluate(() => testSearch.ready('Channels')), true, 'filled active channel icon resolves mixed headings when ARIA selection is absent');
    await page.evaluate(() => { document.querySelector('#stale').remove(); document.querySelector('nav').remove(); });
    console.log('PASS: actual DOM with simultaneous Channels/Chats labels and selected navigation');
    async function run(mode, query, typo = false) {
      return page.evaluate(async ({ mode, query, typo }) => {
        testSearch.setup();
        document.querySelector('h1').textContent = 'Channels';
        const side = document.querySelector('#side');
        side.innerHTML = '<div role="textbox" contenteditable="true" aria-label="Search"></div>';
        const changes = [];
        const pending = [];
        let count = 0;
        side.oninput = e => {
          count++;
          const old = e.target;
          changes.push({ text: old.textContent, type: e.inputType });
          if (mode === 'stop') testSearch.stop();
          if (mode === 'wrong-section') document.querySelector('h1').textContent = 'Chats';
          const replacement = old.cloneNode(true);
          if (mode === 'spaces') replacement.textContent = old.textContent.replace(/ /g, '\u00a0');
          if (mode === 'unicode') replacement.textContent = old.textContent.normalize('NFD');
          if (mode === 'drop-once' && count === 1 || mode === 'drop-always') replacement.textContent = '';
          if (mode === 'delay') {
            const content = replacement.textContent;
            replacement.textContent = '';
            pending.push(setTimeout(() => { replacement.textContent = content; }, 100));
          }
          old.replaceWith(replacement);
          if (mode === 'missing') {
            replacement.remove();
            pending.push(setTimeout(() => side.append(replacement), 70));
          }
        };
        if (mode === 'deadline') testSearch.budget(1);
        const start = performance.now();
        const ok = await testSearch.type(query, typo);
        pending.forEach(clearTimeout);
        return { ok, changes, elapsed: performance.now() - start, value: side.textContent,
          composer: document.querySelector('#main [contenteditable]').textContent };
      }, { mode, query, typo });
    }
    const cases = [
      ['replace', 'आदिनाथ कार्गो'], ['spaces', 'शिवाय ट्रान्सपोर्ट सर्विस पुणे'],
      ['unicode', 'क़ार्गो पुणे'], ['delay', 'आशीर्वाद ट्रान्सपोर्ट'],
      ['missing', 'आरंभ ट्रान्सपोर्ट'], ['drop-once', 'आदिनाथ कार्गो'],
      ['replace', 'Pune Transport', true], ['spaces', '🚩 शिवाय 𝚂𝙷𝙸𝚅𝙰𝚈'],
    ];
    for (const [mode, query, typo] of cases) {
      const result = await run(mode, query, typo);
      assert.equal(result.ok, true, `${mode}: stopped at ${JSON.stringify(result.value)}`);
      assert.equal(result.value.normalize('NFC').replace(/\u00a0/g, ' '), query.normalize('NFC'));
      assert.equal(result.composer, 'DO NOT EDIT');
      if (!typo) assert.equal(result.changes[0].text.normalize('NFC'), [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(query)][0].segment.normalize('NFC'));
      console.log(`PASS: ${mode} / ${query}`);
    }
    for (const mode of ['stop', 'wrong-section', 'deadline', 'drop-always']) {
      const result = await run(mode, 'आदिनाथ कार्गो');
      assert.equal(result.ok, false, mode);
      assert.equal(result.composer, 'DO NOT EDIT');
      assert.ok(result.elapsed < 4000, `${mode}: bounded exit`);
      if (mode === 'stop' || mode === 'wrong-section') assert.equal(result.changes.length, 1);
      console.log(`PASS: ${mode} exits without touching composer`);
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
