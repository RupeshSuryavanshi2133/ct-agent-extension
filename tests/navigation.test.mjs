import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';
const src = readFileSync(new URL('../autoread.js', import.meta.url), 'utf8');
const block = src.slice(src.indexOf('  const visible ='), src.indexOf('  // The list row'));
function setup({ missing = false, fails = false, delayed = false, icons = false, mixed = false, ambiguous = false, lostClick = false } = {}) {
  let active = 'Channels', pending = null, clicks = 0;
  function button(label) {
    return { isConnected: true, getClientRects: () => [1],
      getAttribute: (key) => key === 'aria-label' ? (icons ? null : `${label} (3)`)
        : key === 'aria-selected' ? String(!ambiguous && active === label) : null,
      querySelectorAll: () => icons ? [{ getAttribute: (key) => key === 'data-icon' ? (label === 'Chats' ? 'chat' : 'newsletter') : null }] : [],
      label };
  }
  const buttons = missing ? [button('Channels')] : [button('Chats'), button('Channels')];
  const ctx = vm.createContext({
    document: { querySelectorAll: (selector) => selector.startsWith('button') ? buttons : [{
      isConnected: true, getClientRects: () => [1], textContent: active,
    }, ...(mixed ? [{isConnected: true, getClientRects: () => [1], textContent: active === 'Channels' ? 'Chats' : 'Channels'}] : [])] },
    outsideChat: () => true, normName: (s) => String(s).toLowerCase(),
    canContinue: () => true, random: () => 250, OPEN_WAIT_MS: 6000,
    press: (nav) => { clicks++; if (!fails && !(lostClick && clicks === 1)) { if (delayed) pending = nav.label; else active = nav.label; } },
    pause: async () => true, timing: () => 250,
    waitFor: async (fn) => { const first = fn(); if (first) return first; if (pending) active = pending; return fn(); },
  });
  vm.runInContext(block, ctx);
  return { switchTo: (kind) => vm.runInContext(`switchSection('${kind}')`, ctx), active: () => active, clicks: () => clicks };
}
test('switches Channels to Chats and back, accepting unread counts', async () => {
  const h = setup(); assert.equal(await h.switchTo('group'), true); assert.equal(h.active(), 'Chats');
  assert.equal(await h.switchTo('channel'), true); assert.equal(h.active(), 'Channels');
});
test('waits for delayed section transition', async () => {
  const h = setup({ delayed: true }); assert.equal(await h.switchTo('group'), true); assert.equal(h.active(), 'Chats');
});
test('recognizes icon-only rail buttons', async () => {
  const h = setup({ icons: true }); assert.equal(await h.switchTo('group'), true);
});
test('missing or non-working navigation never reports success', async () => {
  for (const options of [{ missing: true }, { fails: true }]) {
    const h = setup(options); assert.equal(await h.switchTo('group'), false); assert.equal(h.active(), 'Channels');
  }
});

test('mixed Chats and Channels headings use the exclusively selected rail tab', async () => {
  const h = setup({mixed: true});
  assert.equal(await h.switchTo('channel'), true); assert.equal(h.clicks(), 0);
  assert.equal(await h.switchTo('group'), true); assert.equal(h.active(), 'Chats');
});
test('ambiguous headings without a selected tab never allow searching', async () => {
  const h = setup({mixed: true, ambiguous: true}); assert.equal(await h.switchTo('channel'), false);
});
test('retries one lost navigation click', async () => {
  const h = setup({lostClick: true}); assert.equal(await h.switchTo('group'), true); assert.equal(h.clicks(), 2);
});
