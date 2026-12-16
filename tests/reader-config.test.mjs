import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const context = vm.createContext({ Intl, Date });
vm.runInContext(readFileSync(new URL('../reader-config.js', import.meta.url), 'utf8'), context);
const r = context.__emtReaderRules;
const now = new Date('2026-10-13T10:00:00+05:30').getTime();
assert.equal(r.day('2026-10-12T18:29:59Z'), '2026-10-12');
assert.equal(r.day('2026-10-12T18:30:00Z'), '2026-10-13');
assert.equal(r.dateLabel('Today', null, now), '2026-10-13');
assert.equal(r.dateLabel('Yesterday', null, now), '2026-10-12');
assert.equal(r.dateLabel('13/10/2026'), '2026-10-13');
assert.equal(r.dateLabel('10/13/2026'), '2026-10-13');
assert.equal(r.dateLabel('10/11/2026'), null, 'ambiguous dates are not guessed');
assert.equal(r.dateLabel('10/11/2026', 'DMY'), '2026-11-10');
assert.equal(r.dateLabel('31/02/2026'), null);
assert.equal(r.stamped('2026-10-13', '11:11 PM'), '2026-10-13T17:41:00.000Z');
assert.equal(r.stamped('2026-10-13', '12:00 AM'), '2026-10-12T18:30:00.000Z');
assert.equal(r.stamped('2026-10-13', '12:00 PM'), '2026-10-13T06:30:00.000Z');
assert.equal(r.stamped(null, '11:11 PM'), null);
assert.equal(r.stamped('2026-10-13', '25:12'), null);
assert.equal(r.stamped('2026-10-13', '11:99 PM'), null);
assert.ok(r.preset('fast').typing[1] < r.defaults.typing[1]);
assert.ok(r.preset('relaxed').readingPerWord > r.defaults.readingPerWord);
assert.equal(r.preset('fast').searchBudget, r.defaults.searchBudget);
assert.equal(r.sanitize({ typoChance: 999 }).typoChance, 100);
assert.equal(r.sanitize({ typing: [300, 10] }).typing[0], 10);
assert.equal(r.sanitize({ readingCap: 'bad' }).readingCap, r.defaults.readingCap);
console.log('PASS: IST midnight/date rules, original 11:11 PM timestamp, unknown dates, validation, and speed presets.');

const superfast = r.preset('superfast');
assert.ok(superfast.typing[1] < r.preset('fast').typing[1]);
assert.ok(superfast.wheelViewport > r.defaults.wheelViewport);
assert.equal(superfast.readingPerWord, 0);
for (const key of ['searchBudget', 'visitBudget', 'renderWait', 'initialRenderWait', 'openWait', 'finalSearchWait']) {
  assert.equal(superfast[key], r.defaults[key], `Superfast preserves ${key}`);
}
assert.ok(superfast.bottomPause[0] >= 300);

assert.equal(r.sanitize({wheelViewport:100}).wheelViewport,40,'custom steps preserve viewport overlap');
