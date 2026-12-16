import './reader-config.js';
const readerRules = globalThis.__emtReaderRules;
// The one writer of the extension's state. content.js hands it what it read; it queues the
// rows, sends them to the server in batches, and keeps them queued while the server cannot be
// reached or the login has expired — nothing captured is lost to a bad connection.
//
// chrome.storage.local:
//   backend   a key of BACKENDS (lib/capture.js)
//   auth      { key, agentName, at } | null   the agent key the backend accepted
//   capture   boolean
//   queue     { [messageId]: input + h }   waiting to be sent
//   sent      { [messageId]: { h, at } }    sent recently (so an open chat is not sent on every scan)
//   order     'MDY' | 'DMY' | null          the date order WhatsApp prints in
//   status    { lastOkAt, lastError, lastErrorAt, needLogin, day, today: { sent, added, updated }, autoLast }
//   chats / auto / autoEvery   the Settings list and Auto-read (lib/chats.js)
//   replyEnabled  boolean   Replies: type the backend's replies into WhatsApp (sender.js)
//   replyLast     { at, chat, status, error }   the last reply attempt, for the popup
//   mediaQueue    { [messageId|index]: item }   images (base64) waiting to be posted
//   mediaSent     { [messageId|index]: at }     images posted (kept MEDIA_MEMORY_DAYS, so a reload does not re-send)
//   mediaStatus   { day, sent, lastError, lastErrorAt }
import { BACKENDS, DEFAULT_BACKEND, backendUrls, enqueue, nextBatch, markSent, forServer, learnOrder, isAuthError, friendlyError, isTodayRow, BATCH, MAX_BATCH_BYTES } from './lib/capture.js';
import { agentLogin, ingest, heartbeat, nextCommand, commandResult, uploadMedia } from './lib/api.js';

// ── one lock: every read-modify-write of storage runs in turn ──
let chain = Promise.resolve();
const locked = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };
const get = (keys) => chrome.storage.local.get(keys);
const set = (obj) => chrome.storage.local.set(obj);
// First update to list mode requires an explicit selection and manual restart.
// Preserve saved chats, authentication and the delivery queue.
const scopeReady = locked(async () => {
  const { channelListOnly } = await get('channelListOnly');
  if (typeof channelListOnly !== 'boolean') await set({ channelListOnly: true, channelSelection: [], auto: false, capture: false });
});
const today = () => readerRules.day();   // YYYY-MM-DD, local

// content.js is declared for pages loaded AFTER install; a WhatsApp tab already open would read
// nothing, so inject into those too (content.js guards against running twice).
async function injectIntoOpenTabs() {
  await scopeReady;
  const tabs = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
  for (const t of tabs) {
    try { await chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['reader-config.js', 'content.js', 'autoread.js', 'sender.js'] }); }
    catch (e) { console.warn('inject failed', t.id, e.message); }
  }
}
chrome.runtime.onInstalled.addListener(() => { injectIntoOpenTabs(); scheduleAuto(); });
chrome.runtime.onStartup.addListener(() => { injectIntoOpenTabs(); scheduleAuto(); });

// A retry every minute: the worker may sleep, and a queue left by a failed send must still go.
chrome.alarms.create('flush', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'flush') { flush(); flushMedia(); beat(); } if (a.name === 'autoRound') runAuto(); });

// Tell the backend this PC is alive (and how its queue looks) — once a minute, best-effort.
async function beat() {
  const s = await get({ backend: DEFAULT_BACKEND, auth: null, capture: false, auto: false, replyEnabled: false, queue: {}, status: {}, readerProgress: null });
  if (!s.auth?.key) return;
  await heartbeat(backendUrls(s.backend).apiUrl, s.auth, {
    version: chrome.runtime.getManifest().version,
    capture: !!s.capture, auto: !!s.auto, replies: !!s.replyEnabled,
    queued: Object.keys(s.queue).length,
    mediaQueued: Object.keys((await get({ mediaQueue: {} })).mediaQueue).length,
    lastError: s.status?.lastError ?? null,
    reading: s.readerProgress?.current ?? null,
  });
}

// ── Auto-read LOOPS: "Read now" in the popup turns it on, "Stop" turns it off. ──
// There is no interval setting (2026-10-14, the user's call): a finished round re-arms the next one
// LOOP_GAP_MIN later, and the 1-minute alarm restarts the loop if the worker slept or a round failed.
// A round still running is never interrupted — runAuto answers { running: true } and leaves it.
const LOOP_GAP_MIN = 0.5;
const LOOP_CHECK_MIN = 1;
async function scheduleAuto(delay = LOOP_GAP_MIN) {
  await scopeReady;
  const { auto } = await get({ auto: false });
  await chrome.alarms.clear('autoRound');
  if (auto) chrome.alarms.create('autoRound', { delayInMinutes: delay, periodInMinutes: LOOP_CHECK_MIN });
}
chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.auto) scheduleAuto(); });

// "Read now": switch the loop on (Auto-read reads through Capture, so Capture goes on too) and run at once.
async function startLoop() {
  await set({ auto: true, capture: true });
  return runAuto(true);
}

// `force` = the "Read now" button (runs even while Auto-read is off).
let autoGeneration = 0;
async function runAuto(force = false) {
  await scopeReady;
  const generation = autoGeneration;
  const scope = await get({ auto: false, capture: false, auth: null, chats: [], channelListOnly: true, channelSelection: [] });
  const { auto, capture, auth } = scope;
  const chats = readerRules.selectedChats(scope);
  const at = new Date().toISOString();
  const fail = async (error) => { await setStatus({ autoLast: { at, error } }); return { error }; };
  if (!auto && !force) return {};
  if (!chats.length) return fail(scope.channelListOnly !== false ? `Select 1–${readerRules.maxSelected} groups or channels in Settings for Search OFF mode` : 'Add groups / channels in Settings');
  if (!capture) return fail('Capture is off');
  if (!auth?.key) return fail('Connect with the agent key first');
  const [tab] = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
  if (!tab) return fail('WhatsApp Web is not open');
  try {
    if (generation !== autoGeneration) return { stopped: true };
    const r = await chrome.tabs.sendMessage(tab.id, { type: 'AUTO_ROUND', chats });
    if (!r?.started) return { running: true }; // leave active progress/status intact
    if (generation !== autoGeneration) return { stopped: true };
    await setStatus({ autoRunningSince: at });
    return { started: true };
  } catch { return fail('reload the WhatsApp tab'); }
}

// Stop both scheduled auto-read and new capture; preserve already queued records.
async function stopAuto() {
  autoGeneration++;
  await set({ auto: false, capture: false });
  await chrome.alarms.clear('autoRound');
  const tabs = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
  const results = await Promise.allSettled(tabs.map((tab) => chrome.tabs.sendMessage(tab.id, { type: 'STOP_AUTO' })));
  const unreachable = results.filter((result) => result.status === 'rejected').length;
  await setStatus({ autoRunningSince: null, autoLast: { at: new Date().toISOString(), stopped: 'stopped by user' } });
  return { stopped: true, unreachable };
}

// ── capture → queue ──
async function onCaptured(records) {
  await scopeReady;
  return locked(async () => {
    const s = await get({ queue: {}, sent: {}, order: null, capture: false, chats: [], channelListOnly: true, channelSelection: [] });
    if (!s.capture) return 0;
    const allowed = new Set(readerRules.selectedChats(s).map(chat => readerRules.scopeName(chat.name)));
    const order = learnOrder(s.order, records);
    const eligible = records.filter(record => allowed.has(readerRules.scopeName(record.channel)) && record.sentAt && Number.isFinite(new Date(record.sentAt).getTime()) && readerRules.day(record.sentAt) === readerRules.day());
    const r = enqueue(s.queue, s.sent, eligible, order);
    await set({ queue: r.queue, ...(order !== s.order ? { order } : {}) });
    return r.queued;
  });
}

let flushTimer = null;
// Start sending within two seconds of the first queued capture even while scrolling
// keeps adding rows. Repeated captures must not postpone the send indefinitely.
const soon = () => {
  if (flushTimer !== null) return;
  flushTimer = setTimeout(() => { flushTimer = null; flush(); }, 2000);
};

// ── queue → server ──
let flushing = false;
async function flush() {
  if (flushing) return;
  flushing = true;
  try {
    for (;;) {
      const { queue, backend, auth } = await get({ queue: {}, backend: DEFAULT_BACKEND, auth: null });
      const todayKey = readerRules.day();
      const todayQueue = Object.fromEntries(Object.entries(queue).filter(([, row]) => isTodayRow(row, readerRules.day, todayKey)));
      const batch = nextBatch(todayQueue, BATCH, MAX_BATCH_BYTES);
      if (!batch.length) return;
      if (!auth?.key) { await setStatus({ needLogin: true, lastError: 'Connect with the agent key to send — captured messages are kept until then', lastErrorAt: new Date().toISOString() }); return; }
      let res;
      try { res = await ingest(backendUrls(backend).apiUrl, auth, forServer(batch)); }
      catch (e) {
        await setStatus({ needLogin: isAuthError(e.message), lastError: friendlyError(e.message), lastErrorAt: new Date().toISOString() });
        return;   // stays queued; the alarm tries again
      }
      await locked(async () => {
        const s = await get({ queue: {}, sent: {}, status: {} });
        const m = markSent(s.queue, s.sent, batch);
        const st = s.status ?? {};
        const t = st.day === today() ? st.today ?? {} : {};
        await set({ queue: m.queue, sent: m.sent, status: { ...st, needLogin: false, lastError: null, lastOkAt: new Date().toISOString(), day: today(),
          today: { sent: (t.sent ?? 0) + batch.length, added: (t.added ?? 0) + (res.Added ?? 0), updated: (t.updated ?? 0) + (res.Updated ?? 0) } } });
      });
    }
  } finally { flushing = false; }
}

// ── PDFs: autoread.js presses WhatsApp's Download; Chrome hands the file's URL to chrome.downloads ──
// WhatsApp saves a decrypted document from a blob: URL of its own page. autoread.js asks for that URL
// (PDF_WAIT) just before it presses Download, fetches the blob in the page and posts the bytes as
// media, so a backend on another machine gets the PDF too (it cannot see this PC's Downloads folder).
const WA_DOWNLOAD = /^(blob:https:\/\/web\.whatsapp\.com\/|data:application\/pdf)/;
const recentDownloads = [];        // { url, filename, at } — the last few WhatsApp downloads
const pdfWaiters = [];             // { since, resolve, timer }
chrome.downloads?.onCreated.addListener((d) => {
  const url = d.finalUrl || d.url || '';
  if (!WA_DOWNLOAD.test(url)) return;
  const hit = { url, filename: d.filename || null, at: Date.now() };
  recentDownloads.push(hit);
  while (recentDownloads.length > 10) recentDownloads.shift();
  const w = pdfWaiters.find((x) => hit.at >= x.since);
  if (w) { pdfWaiters.splice(pdfWaiters.indexOf(w), 1); clearTimeout(w.timer); w.resolve(hit); }
});
function waitPdfDownload(since, timeoutMs = 10000) {
  const seen = recentDownloads.find((d) => d.at >= since);
  if (seen) return Promise.resolve(seen);
  return new Promise((resolve) => {
    const w = { since, resolve, timer: setTimeout(() => { pdfWaiters.splice(pdfWaiters.indexOf(w), 1); resolve(null); }, Math.min(timeoutMs, 20000)) };
    pdfWaiters.push(w);
  });
}

// ── images: content.js → queue → server (POST /api/v1/media) ──
// Same rules as messages: Capture on, a listed chat, today's message. One image per
// `messageId|index` is posted once; a failed post stays queued and the minute alarm retries it.
const MEDIA_MEMORY_DAYS = 4;
const mediaKey = (item) => `${item.messageId}|${item.index ?? 0}`;
async function onMedia(item) {
  await scopeReady;
  return locked(async () => {
    const s = await get({ capture: false, chats: [], channelListOnly: true, channelSelection: [], mediaQueue: {}, mediaSent: {} });
    if (!s.capture) return { skipped: 'capture off' };
    const allowed = new Set(readerRules.selectedChats(s).map((chat) => readerRules.scopeName(chat.name)));
    if (!allowed.has(readerRules.scopeName(item?.chatName))) return { skipped: 'chat not listed' };
    if (!item?.sentAt || readerRules.day(item.sentAt) !== readerRules.day()) return { skipped: 'not today' };
    const key = mediaKey(item);
    if (s.mediaSent[key] || s.mediaQueue[key]) return { duplicate: true };
    await set({ mediaQueue: { ...s.mediaQueue, [key]: item } });
    return { queued: true };
  });
}

let mediaFlushing = false;
async function flushMedia() {
  if (mediaFlushing) return;
  mediaFlushing = true;
  try {
    for (;;) {
      const { mediaQueue, backend, auth } = await get({ mediaQueue: {}, backend: DEFAULT_BACKEND, auth: null });
      const [key, item] = Object.entries(mediaQueue)[0] ?? [];
      if (!key || !auth?.key) return;
      try { await uploadMedia(backendUrls(backend).apiUrl, auth, item); }
      catch (e) {
        // A refusal (HTTP 400) will never succeed: drop it. Anything else stays queued for the alarm.
        const refused = /^HTTP 4(00|13)/.test(e.message);
        await locked(async () => {
          const s = await get({ mediaQueue: {}, mediaStatus: {} });
          if (refused) { const q = { ...s.mediaQueue }; delete q[key]; await set({ mediaQueue: q }); }
          await set({ mediaStatus: { ...s.mediaStatus, lastError: `${item.chatName}: ${friendlyError(e.message)}`, lastErrorAt: new Date().toISOString() } });
        });
        if (refused) continue;
        return;
      }
      await locked(async () => {
        const s = await get({ mediaQueue: {}, mediaSent: {}, mediaStatus: {} });
        const q = { ...s.mediaQueue }; delete q[key];
        const cutoff = Date.now() - MEDIA_MEMORY_DAYS * 864e5;
        const sent = Object.fromEntries(Object.entries(s.mediaSent).filter(([, at]) => new Date(at).getTime() > cutoff));
        sent[key] = new Date().toISOString();
        const st = s.mediaStatus ?? {};
        await set({ mediaQueue: q, mediaSent: sent, mediaStatus: { ...st, day: today(), sent: (st.day === today() ? st.sent ?? 0 : 0) + 1, lastError: null, lastOkAt: new Date().toISOString() } });
      });
    }
  } finally { mediaFlushing = false; }
}

// ── replies: backend → WhatsApp (sender.js types them) ──
// sender.js asks every 10 s while Replies is on. One reply at a time; the backend leases it to this
// agent, and every outcome is reported back — BUSY puts it back in the backend's queue.
let replying = false;
async function pollCommands() {
  if (replying) return { busy: true };
  replying = true;
  try {
    const s = await get({ replyEnabled: false, auth: null, backend: DEFAULT_BACKEND, chats: [], channelListOnly: true, channelSelection: [] });
    if (!s.replyEnabled || !s.auth?.key) return {};
    const api = backendUrls(s.backend).apiUrl;
    const command = await nextCommand(api, s.auth);
    if (!command) return {};
    let result;
    // The agent writes only to a GROUP that is on its own Settings selection — whatever the server asks.
    const chat = readerRules.selectedChats(s).find((c) => readerRules.scopeName(c.name) === readerRules.scopeName(command.chatName));
    const [tab] = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
    if (!chat) result = { status: 'FAILED', error: 'chat is not selected in this extension\'s Settings' };
    else if (chat.kind !== 'group') result = { status: 'FAILED', error: 'replies go to groups only, not channels' };
    else if (!tab) result = { status: 'BUSY', error: 'WhatsApp Web is not open' };
    else {
      try { result = await chrome.tabs.sendMessage(tab.id, { type: 'SEND_COMMAND', command: { ...command, chatName: chat.name } }); }
      catch (e) {
        // No listener = nothing was typed; anything else may have happened after typing began.
        result = /Receiving end does not exist|Could not establish connection/i.test(e.message)
          ? { status: 'FAILED', error: 'reload the WhatsApp tab' } : { status: 'UNCONFIRMED', error: e.message };
      }
    }
    result = result?.status ? result : { status: 'UNCONFIRMED', error: 'no answer from the WhatsApp tab' };
    await commandResult(api, s.auth, command.commandId, result).catch((e) => console.warn('result not reported', e.message));
    await set({ replyLast: { at: new Date().toISOString(), chat: command.chatName, status: result.status, error: result.error ?? null } });
    return { result };
  } catch (e) {
    return { error: e.message };
  } finally { replying = false; }
}

const setStatus = (patch) => locked(async () => {
  const { status = {} } = await get({ status: {} });
  await set({ status: { ...status, ...patch } });
});

// ── messages from content.js and the popup ──
const answer = (p, reply) => { p.then((r) => reply({ ok: true, ...(r ?? {}) }), (e) => reply({ ok: false, error: e.message })); return true; };

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  switch (msg?.type) {
    case 'CAPTURED':
      return answer(onCaptured(msg.records ?? []).then((queued) => { if (queued) soon(); return { queued }; }), reply);
    case 'PDF_WAIT':
      return answer(waitPdfDownload(Number(msg.since) || Date.now(), Number(msg.timeoutMs) || 10000).then((download) => ({ download })), reply);
    case 'MEDIA':
      return answer(onMedia(msg.item).then((r) => { if (r.queued) flushMedia(); return r; }), reply);
    case 'DATE_ORDER':
      return answer(['DMY','MDY'].includes(msg.order) ? locked(() => set({ order: msg.order })) : Promise.reject(new Error('Invalid date order')), reply);
    case 'AUTO_PROGRESS':
      return answer(locked(() => set({ readerProgress: msg.progress })), reply);
    case 'AUTO_DONE':
      return answer(setStatus({ autoLast: msg.result ?? null, autoRunningSince: null }).then(() => { soon(); scheduleAuto(); return {}; }), reply);
    case 'STOP_AUTO':
      return answer(stopAuto(), reply);
    case 'RUN_AUTO_NOW':
      return answer(startLoop(), reply);
    case 'POLL_COMMANDS':
      return answer(pollCommands(), reply);
    case 'SEND_NOW':
      return answer(flush().then(() => ({})), reply);
    case 'AGENT_LOGIN':
      return answer((async () => {
        const { backend } = await get({ backend: DEFAULT_BACKEND });
        const auth = await agentLogin(backendUrls(backend).apiUrl, msg.login);   // kept only once the backend accepts it
        await set({ auth });
        await setStatus({ needLogin: false, lastError: null });
        soon();
        beat();
        return { agentName: auth.agentName };
      })(), reply);
    case 'LOGOUT':
      return answer(set({ auth: null }), reply);
    case 'SET_BACKEND':
      return answer((async () => {
        if (!BACKENDS[msg.backend]) throw new Error('Unknown backend');
        // A login belongs to one backend; what was "sent" was sent to the old one. The queue stays.
        await locked(() => set({ backend: msg.backend, auth: null, sent: {} }));
        await setStatus({ needLogin: false, lastError: null });
        return {};
      })(), reply);
    default:
      return false;
  }
});
