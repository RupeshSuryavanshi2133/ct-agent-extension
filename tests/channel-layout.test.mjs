import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const src = readFileSync(new URL('../autoread.js', import.meta.url), 'utf8');
const block = src.slice(src.indexOf('  const visible ='), src.indexOf('  async function switchSection'));
let title = 'Channels', selected = false;
const nav = {
  isConnected: true, getClientRects: () => [1],
  getAttribute: (key) => key === 'data-state' && selected ? 'active' : null,
  querySelectorAll: () => [{ getAttribute: (key) => key === 'data-icon' ? 'newsletter-outline' : null }],
};
const context = vm.createContext({
  document: { querySelectorAll: (selector) => selector.startsWith('button') ? [nav] :
    title ? [{ isConnected: true, getClientRects: () => [1], textContent: title }] : [] },
  outsideChat: () => true, normName: (s) => String(s).trim().toLowerCase(),
});
vm.runInContext(block, context);
assert.equal(vm.runInContext("railButton('Channels')", context), nav);
assert.equal(vm.runInContext("sectionReady('Channels')", context), true, 'plain header title works without aria-selected');
assert.equal(vm.runInContext("sectionReady('Chats')", context), false, 'Channels cannot be mistaken for Chats');
title = ''; assert.equal(vm.runInContext("sectionReady('Channels')", context), false);
selected = true; assert.equal(vm.runInContext("sectionReady('Channels')", context), true, 'data-state active supported');
for (const label of ['Channels', 'Channels (3 unread)', 'Channels, 2 unread', 'Channels tab', 'Channels 3 unread']) {
  assert.equal(vm.runInContext(`navLabelMatches(${JSON.stringify(label)}, 'Channels')`, context), true, label);
}
assert.equal(vm.runInContext("navLabelMatches('Find channels', 'Channels')", context), false);
console.log('PASS: plain panel headers, outline icons, active-state attributes, unread labels, and wrong-panel rejection.');
