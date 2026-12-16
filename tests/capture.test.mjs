// Pure. Run: node tests/capture.test.mjs
// The capture extension reads the open group / channel, queues what it read and sends it raw to
// the server. These pin: a personal chat never leaves the browser, an open chat is not sent on
// every scan, an edit IS sent again, nothing is lost to a failed send, and the extension never
// reaches into WhatsApp's own page.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { normName, isListed, addChat, addMany, removeChat, clampEvery, roundSummary, AUTO_EVERY_DEFAULT } from '../lib/chats.js';
import { friendlyError, isPersonalId, sentAtOf, toIngest, enqueue, nextBatch, markSent, forServer, learnOrder, isAuthError, KEEP_DAYS, SENT_MEMORY_DAYS, hash, MAX_BATCH_BYTES, byteSize, isTodayRow } from '../lib/capture.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (f) => readFileSync(join(ROOT, f), 'utf8');
const noComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log(`  ok   ${name}`); } catch (e) { console.error(`  FAIL ${name}\n       ${e.message}`); process.exitCode = 1; } };

const GROUP = 'false_120363000000000001@g.us_3EB0AAA_919000000001@c.us';
const CHANNEL = 'false_120363000000000002@newsletter_1234';
const PERSON = 'false_919000000001@c.us_3EB0BBB';
const LID = 'true_12345678901234@lid_3EB0CCC';
const NOW = new Date(2026, 9, 12, 15, 0).getTime();
const rec = (id, text, time = '1:08 PM, 10/12/2026', extra = {}) => ({ id, channel: 'Pune Loads', text, time, seenAt: new Date(NOW).toISOString(), ...extra });

// The backend's pure rules, read from the backend project (codee/ControlTowerBackend, beside
// "Control Tower Agent"). CT_BACKEND_DIR points elsewhere when it is checked out somewhere else.
const SERVER_RULES_FILE = join(process.env.CT_BACKEND_DIR || join(ROOT, '..', '..', 'ControlTowerBackend'), 'src', 'rules.js');
const SERVER_RULES = existsSync(SERVER_RULES_FILE) ? await import(pathToFileURL(SERVER_RULES_FILE).href) : null;

const NEW_FORMAT = '3EB0A1B2C3D4E5F60718293A4B5C6D7E';   // 2026-10-12: WhatsApp's id no longer names the chat
const NEW_FORMAT_22 = 'ABCDEFGHIJKLMNOPQRSTUV';

test('a person\'s id is never sent; a group, a channel, the NEW bare id and a hash id are', () => {
  assert.equal(isPersonalId(PERSON), true);
  assert.equal(isPersonalId(LID), true);
  for (const id of [GROUP, CHANNEL, NEW_FORMAT, NEW_FORMAT_22, 'h_abc123']) assert.equal(isPersonalId(id), false, id);
});

test('content.js applies the SAME personal-id rule to every row, and does not require a group id', () => {
  const src = noComments(read('content.js'));
  const m = src.match(/const PERSONAL_ID = (\(id\) => .*?);\n/);
  assert.ok(m, 'PERSONAL_ID not found');
  const fn = new Function(`return ${m[1]}`)();
  for (const id of [GROUP, CHANNEL, PERSON, LID, NEW_FORMAT, NEW_FORMAT_22]) assert.equal(fn(id), isPersonalId(id), id);
  assert.match(src, /if \(did && PERSONAL_ID\(did\)\)/, 'the rule must gate every row');
  assert.doesNotMatch(src, /@g\\\.us\|@newsletter\/\.test\(id\)\)\s*\{\s*\w+\+\+;\s*continue/, 'a group id must not be REQUIRED — WhatsApp no longer always gives one');
});

test('content.js does not read a chat whose header reads like a person\'s', () => {
  const src = noComments(read('content.js'));
  const m = src.match(/const PERSONAL_HEADER = (\/.*?\/[a-z]*);/);
  assert.ok(m, 'PERSONAL_HEADER not found');
  const rx = new Function(`return ${m[1]}`)();
  for (const l of ['online', 'typing…', 'last seen today at 5:02 pm', 'click here for contact info', 'recording audio…']) assert.equal(rx.test(l), true, l);
  for (const l of ['Neetu, +91 816 003 9784, +91 99700 41745', 'Neetu is typing…', 'click here for group info', 'Channel · 1,203 followers']) assert.equal(rx.test(l), false, l);
  assert.match(src, /if \(headerLooksPersonal\(\)\)/);
});

test('enqueue: a personal message is never queued, whatever else is in the batch; the new bare id is', () => {
  const r = enqueue({}, {}, [rec(GROUP, 'Pune to Delhi 10 ton'), rec(PERSON, 'hi, call me'), rec(LID, 'my bank otp is 1234'), rec(NEW_FORMAT, 'Nagpur to Raipur 5 ton')], 'MDY', NOW);
  assert.deepEqual(Object.keys(r.queue).sort(), [GROUP, NEW_FORMAT].sort());
  assert.equal(r.personal, 2);
});

test('enqueue: an open chat is not queued again on every scan; an EDITED message is', () => {
  const a = enqueue({}, {}, [rec(GROUP, 'Pune to Delhi 10 ton')], 'MDY', NOW);
  const again = enqueue(a.queue, {}, [rec(GROUP, 'Pune to Delhi 10 ton')], 'MDY', NOW);
  assert.equal(again.queued, 0);
  const sent = markSent(a.queue, {}, nextBatch(a.queue), NOW);
  assert.equal(Object.keys(sent.queue).length, 0);
  assert.equal(enqueue(sent.queue, sent.sent, [rec(GROUP, 'Pune to Delhi 10 ton')], 'MDY', NOW).queued, 0, 'sent and unchanged');
  const edited = enqueue(sent.queue, sent.sent, [rec(GROUP, 'Pune to Delhi 12 ton')], 'MDY', NOW);
  assert.equal(edited.queued, 1);
  assert.equal(edited.queue[GROUP].text, 'Pune to Delhi 12 ton');
});

test('enqueue: a message older than the server keeps it is not sent; one with no date still is', () => {
  const old = new Date(NOW - (KEEP_DAYS + 2) * 86400000);
  const oldTime = `1:08 PM, ${old.getMonth() + 1}/${old.getDate()}/${old.getFullYear()}`;
  const r = enqueue({}, {}, [rec(GROUP, 'old load Pune Delhi', oldTime), rec(CHANNEL, 'no date Pune Delhi', '1:08 PM')], 'MDY', NOW);
  assert.equal(r.old, 1);
  assert.deepEqual(Object.keys(r.queue), [CHANNEL]);
});

test('sentAt: a dated row is the local instant it was sent; a time-only row is left to the server', () => {
  assert.equal(sentAtOf(rec(GROUP, 'x', '1:08 PM, 10/12/2026'), 'MDY'), new Date(2026, 9, 12, 13, 8).toISOString());
  assert.equal(sentAtOf(rec(GROUP, 'x', '12:05 AM, 12/10/2026'), 'DMY'), new Date(2026, 9, 12, 0, 5).toISOString());
  assert.equal(sentAtOf(rec(GROUP, 'x', '13:08, 12/10/2026'), 'DMY'), new Date(2026, 9, 12, 13, 8).toISOString());
  assert.equal(sentAtOf(rec(GROUP, 'x', '1:08 PM'), 'MDY'), null);
  assert.equal(sentAtOf(rec(GROUP, 'x', null), 'MDY'), null);
});

test('the date order is learned from an unambiguous row and then kept', () => {
  assert.equal(learnOrder(null, [{ time: '1:08 PM, 10/25/2026' }]), 'MDY');
  assert.equal(learnOrder(null, [{ time: '1:08 PM, 25/10/2026' }]), 'DMY');
  assert.equal(learnOrder('DMY', [{ time: '1:08 PM, 10/10/2026' }]), 'DMY', 'an ambiguous batch keeps what was learned');
});

test('a failed send keeps everything queued; a newer text that arrived meanwhile is not dropped by the older send', () => {
  const a = enqueue({}, {}, [rec(GROUP, 'v1 Pune Delhi'), rec(CHANNEL, 'Nagpur to Raipur')], 'MDY', NOW);
  const batch = nextBatch(a.queue);
  const meanwhile = enqueue(a.queue, {}, [rec(GROUP, 'v2 Pune Delhi')], 'MDY', NOW);
  const after = markSent(meanwhile.queue, {}, batch, NOW);
  assert.deepEqual(Object.keys(after.queue), [GROUP]);
  assert.equal(after.queue[GROUP].text, 'v2 Pune Delhi');
  // and a failed send is simply not marked: the queue the background reads next is unchanged
  assert.equal(Object.keys(a.queue).length, 2);
});

test('the sent memory forgets after a few days (an id sent again is harmless — the server keeps one copy)', () => {
  const old = { [GROUP]: { h: 'x', at: NOW - (SENT_MEMORY_DAYS + 1) * 86400000 }, [CHANNEL]: { h: 'y', at: NOW - 3600000 } };
  const r = markSent({}, old, [], NOW);
  assert.deepEqual(Object.keys(r.sent), [CHANNEL]);
});

test('nextBatch sends the oldest capture first and respects the batch size', () => {
  const q = {
    a: { id: 'a', seenAt: '2026-10-12T10:00:00Z', h: '1' },
    b: { id: 'b', seenAt: '2026-10-12T09:00:00Z', h: '2' },
    c: { id: 'c', seenAt: '2026-10-12T11:00:00Z', h: '3' },
  };
  assert.deepEqual(nextBatch(q, 2).map((x) => x.id), ['b', 'a']);
});

test('what goes to the server is exactly the backend\'s MESSAGE_FIELDS — no bookkeeping field', () => {
  const [m] = forServer(nextBatch(enqueue({}, {}, [rec(GROUP, 'Pune to Delhi', undefined, { sender: '+91 90000 00001', senderPhone: '9000000001', truncated: true })], 'MDY', NOW).queue));
  assert.deepEqual(Object.keys(m).sort(), ['channel', 'fileName', 'fromMe', 'id', 'seenAt', 'sender', 'senderPhone', 'sentAt', 'text', 'time', 'truncated']);
  assert.equal(m.truncated, true);
  assert.equal(toIngest(rec(GROUP, 'x')).id, GROUP);
  // the backend's own list — from the ControlTowerBackend project
  assert.ok(SERVER_RULES, `${SERVER_RULES_FILE} must exist (set CT_BACKEND_DIR)`);
  const { MESSAGE_FIELDS, isPersonalId: serverPersonal, hash: serverHash } = SERVER_RULES;
  assert.deepEqual(Object.keys(m).sort(), [...MESSAGE_FIELDS].sort());
  // the server refuses a personal chat by the SAME rule, and hashes text the same way
  for (const id of [GROUP, CHANNEL, PERSON, LID, NEW_FORMAT, NEW_FORMAT_22]) assert.equal(serverPersonal(id), isPersonalId(id), id);
  assert.equal(serverHash('Pune to Delhi'), hash('Pune to Delhi'));
});

test('a refused agent key is told apart from a network one', () => {
  assert.equal(isAuthError('HTTP 401: Agent key not accepted'), true);
  assert.equal(isAuthError('Cannot reach http://localhost:5050 — is the Control Tower backend running?'), false);
  assert.equal(isAuthError('HTTP 502'), false);
});

test('a refused key, a missing backend and a server that did not answer are said plainly', () => {
  assert.match(friendlyError('HTTP 401: Agent key not accepted'), /Agent key not accepted — click Log out/);
  assert.match(friendlyError('HTTP 404: Not found'), /not a Control Tower backend/);
  assert.match(friendlyError('Cannot reach http://localhost:5050 — is the Control Tower backend running?'), /kept and sent again every minute/);
  for (const m of ['HTTP 504', 'HTTP 502', 'HTTP 503', 'Timed out after 60 s']) assert.match(friendlyError(m), /did not answer.*sent again every minute/, m);
  assert.equal(friendlyError('HTTP 500'), 'HTTP 500');
  assert.equal(friendlyError('Some other error'), 'Some other error');
});

// 2026-10-18/19: 200 Hindi/Gujarati posts made a 102–115 KB body; the live server never answered
// a body over 100 KB, HAProxy 504'd at 300 s and the same batch went again for a day.
test('a batch is capped in BYTES as sent, not only in count', () => {
  const hindi = 'मुंबई से दिल्ली 20 टन माल तैयार है गाड़ी चाहिए '.repeat(4);
  const q = {};
  for (let i = 0; i < 200; i++) q[`m${i}`] = { id: `m${i}`, text: hindi, seenAt: `2026-10-19T05:${String(i % 60).padStart(2, '0')}:00Z`, channel: 'Pune Loads', h: 'x' };
  assert.ok(byteSize(forServer(Object.values(q))) > 100_000, 'the fixture must reproduce the oversized batch');
  const batch = nextBatch(q);
  assert.ok(batch.length > 0 && batch.length < 200);
  assert.ok(byteSize(forServer(batch)) <= MAX_BATCH_BYTES, `batch was ${byteSize(forServer(batch))} bytes`);
  assert.deepEqual(batch, nextBatch(q).slice(0, batch.length), 'still oldest first');
});

test('one message bigger than the byte cap still goes, alone — it must not block the queue', () => {
  const q = { big: { id: 'big', text: 'x'.repeat(MAX_BATCH_BYTES + 10), seenAt: '2026-10-19T01:00:00Z', h: '1' }, small: { id: 'small', text: 'y', seenAt: '2026-10-19T02:00:00Z', h: '2' } };
  assert.deepEqual(nextBatch(q).map((x) => x.id), ['big']);
});

test('only today\'s rows are sent and counted as waiting; older and undated ones are not', () => {
  const dayOf = (iso) => iso.slice(0, 10);
  assert.equal(isTodayRow({ sentAt: '2026-10-19T05:00:00Z' }, dayOf, '2026-10-19'), true);
  assert.equal(isTodayRow({ sentAt: '2026-10-18T05:00:00Z' }, dayOf, '2026-10-19'), false);
  assert.equal(isTodayRow({ sentAt: null }, dayOf, '2026-10-19'), false);
  assert.equal(isTodayRow({ sentAt: 'not a date' }, dayOf, '2026-10-19'), false);
  // the sender and the popup ask the SAME rule
  assert.match(noComments(read('background.js')), /isTodayRow\(/);
  assert.match(noComments(read('popup.js')), /isTodayRow\(/);
});

test('the send has a timeout', () => {
  const api = noComments(read('lib/api.js'));
  assert.match(api, /http\(apiUrl, ROUTES\.ingest, \{ body: \{ messages \}, headers: authHeaders\(auth\), timeoutMs: SEND_TIMEOUT_MS \}\)/);
  assert.match(api, /signal: ctl\?\.signal/);
  assert.match(noComments(read('background.js')), /nextBatch\(todayQueue, BATCH, MAX_BATCH_BYTES\)/);
});

test('hash is stable and tells texts apart', () => {
  assert.equal(hash('Pune to Delhi'), hash('Pune to Delhi'));
  assert.notEqual(hash('Pune to Delhi 10'), hash('Pune to Delhi 12'));
});

// ── what the extension may never do ──
const shipped = (dir = ROOT) => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  if (['tests', 'node_modules', '.git'].includes(f)) return [];
  return statSync(p).isDirectory() ? shipped(p) : /\.(js|mjs|html|json)$/.test(f) ? [p] : [];
});

test('nothing injects into WhatsApp Web\'s own page or reads its internal store', () => {
  for (const f of shipped()) {
    const src = noComments(readFileSync(f, 'utf8'));
    assert.ok(!/world\s*:\s*['"]MAIN['"]/.test(src), `${f} injects into the MAIN world`);
    assert.ok(!/\bWPP\b|wppconnect|MsgStore|webpackChunk/.test(src), `${f} uses wa-js / WhatsApp's store`);
  }
});

test('content.js (the reader) never clicks, scrolls, types or sends on WhatsApp — that is autoread.js', () => {
  const src = noComments(read('content.js'));
  assert.doesNotMatch(src, /\.click\(|scrollIntoView|scrollTop\s*=|scrollBy|dispatchEvent|execCommand|KeyboardEvent|MouseEvent/);
});

test('the manifest asks only for what capture needs', () => {
  const m = JSON.parse(read('manifest.json'));
  // 'downloads' only to learn the URL of a PDF WhatsApp is saving (2026-12-07): it never starts,
  // opens, erases or deletes a download.
  assert.deepEqual([...m.permissions].sort(), ['alarms', 'downloads', 'scripting', 'storage', 'unlimitedStorage']);
  const bg = read('background.js');
  assert.deepEqual([...new Set(bg.match(/chrome\.downloads\??\.(\w+)/g) ?? [])], ['chrome.downloads?.onCreated']);
  assert.equal(m.web_accessible_resources, undefined);
  assert.equal(m.content_scripts.length, 1);
  assert.deepEqual(m.content_scripts[0].js, ['reader-config.js', 'content.js', 'autoread.js', 'sender.js']);
  assert.equal(m.options_ui?.page, 'options.html');
  assert.ok(existsSync(join(ROOT, 'options.html')));
});

// ── the Settings list ──
test('only a chat on the Settings list is read: case, spaces and composition do not matter', () => {
  const list = [{ name: 'Pune  Transport Loads', kind: 'group' }, { name: 'Gujarat Trucks', kind: 'channel' }];
  assert.equal(isListed(list, 'pune transport loads'), true);
  assert.equal(isListed(list, ' GUJARAT TRUCKS '), true);
  assert.equal(isListed(list, 'Pune Transport'), false, 'a prefix is not the chat');
  assert.equal(isListed(list, null), false);
  assert.equal(isListed([], 'Pune Transport Loads'), false, 'an EMPTY list reads nothing');
});

test('stylized channel names match plain text without matching a different full name', () => {
  const fancy = '🚩 शिवाय ट्रान्सपोर्ट सर्विस पुणे 𝚂𝙷𝙸𝚅𝙰𝚈 𝚃𝚛𝚊𝚗𝚜 𝚂𝚎𝚛𝚟𝚒𝚌𝚎';
  const plain = '🚩 शिवाय ट्रान्सपोर्ट सर्विस पुणे SHIVAY Trans Service';
  assert.equal(normName(fancy), normName(plain));
  assert.equal(normName(fancy + '\u200e'), normName(plain));
  assert.equal(isListed([{ name: plain, kind: 'channel' }], fancy), true);
  assert.equal(isListed([{ name: plain, kind: 'channel' }], '🚩 शिवाय ट्रान्सपोर्ट सर्विस मुंबई SHIVAY Trans Service'), false);
  const src = read('autoread.js');
  const start = src.indexOf('  function searchQueries(');
  const end = src.indexOf('\n  }', start) + 4;
  const queries = new Function(src.slice(start, end) + '; return searchQueries;')()(fancy);
  assert.ok(queries.includes('शिवाय ट्रान्सपोर्ट सर्विस'));
  assert.ok(queries.includes('शिवाय ट्रान्सपोर्ट सर्विस पुणे SHIVAY Trans Service'));
});

test('content.js and autoread.js compare names by the SAME rule as lib/chats.js', () => {
  for (const f of ['content.js', 'autoread.js']) {
    const m = noComments(read(f)).match(/const normName = (\(s\) => .*?);\n/);
    assert.ok(m, `normName not found in ${f}`);
    const fn = new Function(`return ${m[1]}`)();
    for (const v of ['Pune  Loads', ' GUJARAT ', 'Cafe\u0301 Loads', 'Café Loads', null]) assert.equal(fn(v), normName(v), `${f}: ${v}`);
  }
});
// Reported 2026-10-14: "AVA Transport Sarvice All India 🚚 — Search/open timed out or full-name
// match not found". WhatsApp Web draws a title's emoji as <img alt="🚚">, so the header's
// textContent dropped it and the open chat never matched its listed name.
test('an emoji in a group name survives the header read and the name match', () => {
  const name = 'AVA Transport Sarvice All India 🚚';
  assert.equal(normName(name + '️'), normName(name), 'a variation selector must not split one name in two');
  for (const f of ['content.js', 'autoread.js']) {
    const m = noComments(read(f)).match(/const normName = (\(s\) => .*?);\n/);
    assert.equal(new Function(`return ${m[1]}`)()(name + '️'), normName(name), f);
  }

  const src = noComments(read('content.js'));
  const start = src.indexOf('  function textWithEmoji(');
  assert.ok(start > 0, 'textWithEmoji is missing from content.js');
  const end = src.indexOf('\n  }', start) + 4;
  const Node = { TEXT_NODE: 3, ELEMENT_NODE: 1 };
  const textWithEmoji = new Function('Node', src.slice(start, end) + '; return textWithEmoji;')(Node);
  const text = (v) => ({ nodeType: 3, nodeName: '#text', nodeValue: v, childNodes: [] });
  const img = (alt) => ({ nodeType: 1, nodeName: 'IMG', childNodes: [], getAttribute: (k) => (k === 'alt' ? alt : null) });
  const span = (...kids) => ({ nodeType: 1, nodeName: 'SPAN', childNodes: kids, getAttribute: () => null });
  const header = span(text('AVA Transport Sarvice All India '), span(img('🚚')));
  assert.equal(normName(textWithEmoji(header)), normName(name));
  assert.ok(/getAttribute\('title'\)\s*\|\|\s*textWithEmoji\(el\)/.test(src), 'chatName must read the header through textWithEmoji');
});


test('content.js reads nothing from a chat that is not on the list — checked before any row', () => {
  const src = noComments(read('content.js'));
  const gate = src.indexOf('if (!listed(chat))');
  assert.ok(gate > 0, 'the list gate is missing');
  assert.ok(gate < src.indexOf('= findRows(main)'), 'the gate must come before the rows are read');
});

test('add / paste / remove: blank, unknown type and duplicates are refused', () => {
  let r = addChat([], '  Pune   Loads ', 'group');
  assert.deepEqual(r.list, [{ name: 'Pune Loads', kind: 'group' }]);
  assert.match(addChat(r.list, 'PUNE LOADS').error, /already/);
  assert.match(addChat(r.list, '   ').error, /Enter/);
  assert.match(addChat(r.list, 'X', 'person').error, /Group or Channel/);
  const m = addMany(r.list, 'Gujarat Trucks\n\npune loads\nDelhi Loads', 'channel');
  assert.deepEqual(m.added, ['Gujarat Trucks', 'Delhi Loads']);
  assert.deepEqual(m.skipped, ['pune loads']);
  assert.deepEqual(removeChat(m.list, 'gujarat  trucks').map((c) => c.name), ['Pune Loads', 'Delhi Loads']);
});

test('the round interval stays within 1–120 minutes', () => {
  assert.equal(clampEvery(1), 1);
  assert.equal(clampEvery(2), 2);
  assert.equal(clampEvery(0.5), 1);
  assert.equal(clampEvery(500), 120);
  assert.equal(clampEvery('abc'), AUTO_EVERY_DEFAULT);
  assert.equal(clampEvery(0), AUTO_EVERY_DEFAULT);
  assert.equal(clampEvery(15), 15);
});

test('a round is summarised in one line', () => {
  assert.equal(roundSummary(null), 'not run yet');
  assert.equal(roundSummary({ read: ['A', 'B'], missing: ['C'] }), '2 read · not found: C');
  assert.equal(roundSummary({ skipped: 'someone is using WhatsApp — next round' }), 'skipped — someone is using WhatsApp — next round');
  assert.equal(roundSummary({ error: 'WhatsApp Web is not open' }), 'WhatsApp Web is not open');
});

// ── Auto-read: clicks and scrolls, but never in the open conversation and never sends ──
test('autoread.js never touches the message box, a Send button or the keyboard', () => {
  const src = noComments(read('autoread.js'));
  assert.doesNotMatch(src, /footer|compose|data-testid="send"|aria-label="Send"|KeyboardEvent|['"]Enter['"]/i);
  assert.doesNotMatch(src, /chrome\.runtime\.sendMessage\(\{\s*type:\s*'CAPTURED'/, 'reading stays in content.js');
});

test('autoread.js keeps navigation/search outside the conversation and does not pause for user activity', () => {
  const src = noComments(read('autoread.js'));
  assert.match(src, /const outsideChat = \(el\) => !!el && !el\.closest\('#main'\)/);
  for (const fn of ['railButton', 'rowFor', 'searchBox', 'setSearch']) {
    const body = src.slice(src.indexOf(`function ${fn}(`), src.indexOf('\n  }', src.indexOf(`function ${fn}(`)));
    assert.match(body, /outsideChat\(/, `${fn} must check it is outside #main`);
  }
  assert.doesNotMatch(src, /personBusy|lastUserAt|USER_IDLE_MS|isTrusted/, 'user activity must not stop auto-read');
  assert.match(src, /const canContinue = \(\) => alive\(\) && !cancelled && Date\.now\(\) < operationDeadline;/);
});

test('Auto-read is OFF until switched on, and runs only through the background timer or "Read now"', () => {
  const bg = noComments(read('background.js'));
  assert.match(bg, /get\(\{ auto: false/, 'the default must be off');
  assert.match(bg, /if \(!auto && !force\) return/);
  assert.match(bg, /if \(!chats\.length\) return fail/);
});

test('the password is never stored — only the token the login returns', () => {
  const bg = noComments(read('background.js'));
  for (const call of bg.matchAll(/set\(\{([^}]*)\}\)/g)) assert.doesNotMatch(call[1], /password|login/, `stored: ${call[1]}`);
  assert.doesNotMatch(noComments(read('popup.js')), /storage\.local\.set\(\{[^}]*(pass|password)/);
});

// 2026-10-14, the user's call: Settings carries no Auto-read switch, no Daily-scan switch, no
// interval and no Read now / Stop — the popup starts and stops a LOOP. It never backfills from
// midnight: only the unread / new messages are read.
test('Auto-read is a loop the popup starts and stops — Settings has no switches for it', () => {
  const html = read('options.html');
  for (const id of ['auto', 'dailyScan', 'every', 'runNow', 'stopAuto']) assert.doesNotMatch(html, new RegExp(`id="${id}"`), `options.html still has #${id}`);
  const popup = read('popup.html');
  for (const id of ['runNow', 'stopAuto']) assert.match(popup, new RegExp(`id="${id}"`), `popup.html lost #${id}`);

  const bg = noComments(read('background.js'));
  assert.match(bg, /case 'RUN_AUTO_NOW':\s*return answer\(startLoop\(\), reply\)/, 'Read now must start the loop');
  assert.match(bg, /async function startLoop\(\) \{\s*await set\(\{ auto: true, capture: true \}\);\s*return runAuto\(true\);/);
  assert.match(bg, /case 'AUTO_DONE':\s*return answer\([^\n]*scheduleAuto\(\)/, 'a finished round must re-arm the next one');
  assert.doesNotMatch(bg, /autoEvery/, 'no interval setting is read any more');
  assert.match(bg, /await set\(\{ auto: false, capture: false \}\)/, 'Stop still turns the loop and Capture off');

  const reader = noComments(read('autoread.js'));
  assert.match(reader, /let dailyScan = false;/);
  assert.equal((reader.match(/dailyScan = false;/g) ?? []).length, 2, 'the round must set dailyScan false too');
  assert.doesNotMatch(reader, /dailyScan = true/, 'nothing may switch the midnight scan back on');
  assert.doesNotMatch(reader, /stored\.dailyScan|changes\.dailyScan/, 'an old stored ON must not bring the midnight scan back');
});

// 2026-10-14, the user's ask ("show actual error there"): a failed visit names its real cause.
test('a failed visit prints its actual cause next to the stage that failed', () => {
  const reader = noComments(read('autoread.js'));
  assert.match(reader, /failReason = null;\s*try \{/, 'the cause is reset at the start of every visit');
  assert.match(reader, /error = failReason \? `\$\{e\.message\} — \$\{failReason\}` : e\.message/, 'the cause is printed with the error');
  assert.match(reader, /messages were not saved by the extension: \$\{cap\(\)\?\.deliveryError\?\.\(\)/, 'a refused save names the background\'s own reason');
  for (const cause of ['WhatsApp switched chats', 'time limit for this group ran out', 'still loading messages', 'kept changing and never settled']) assert.ok(reader.includes(cause), cause);
  const capture = noComments(read('content.js'));
  assert.match(capture, /deliveryError: \(\) => deliveryError/);
  assert.match(capture, /beginVisit: \(\) => \{ deliveryFailed = false; deliveryError = null;/, 'a past visit\'s save error must not be blamed on this one');
});

// 2026-10-15: Search OFF mode reads GROUPS too — opened from the Chats list, which also holds people.
test('a group opened by name is checked against the personal-chat header before it is read', () => {
  const capture = noComments(read('content.js'));
  assert.match(capture, /\n\s*headerLooksPersonal,\n/, 'content.js hands autoread.js the personal-header test');
  const reader = noComments(read('autoread.js'));
  assert.match(reader, /cap\(\)\?\.headerLooksPersonal\?\.\(\)/, 'autoread.js asks it after opening a group');
  assert.match(reader, /return confirmGroup\(chat\);/, 'every successful open goes through the check');
  assert.doesNotMatch(reader, /openChannelFromList/, 'one list opener for groups and channels');
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
