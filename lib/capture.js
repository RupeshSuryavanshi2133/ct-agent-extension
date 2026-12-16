// Pure rules of the Control Tower Agent extension — no chrome.*, so tests run them in Node.
//
// The extension only CAPTURES: it reads the messages of the WhatsApp group / channel a person
// has open (or Auto-read opens) and sends them, raw, to the Control Tower backend
// (POST /api/v1/messages/ingest). The backend stores them and does the rest.
import { messageWhen, detectOrder } from './msgDate.js';

// Where the Control Tower backend runs. Each host must also be in the manifest's host_permissions —
// add a server here AND there when the backend is deployed.
export const BACKENDS = {
  local: { label: 'Local', apiUrl: 'http://localhost:5050' },
  production: { label: 'Production (controltower.headtler.com)', apiUrl: 'https://controltower.headtler.com' },
};
export const DEFAULT_BACKEND = 'local';
export const backendUrls = (key) => BACKENDS[key] ?? BACKENDS[DEFAULT_BACKEND];

// The backend's routes (backend/src/app.js).
export const ROUTES = {
  login: '/api/v1/agent/login',
  heartbeat: '/api/v1/agent/heartbeat',
  ingest: '/api/v1/messages/ingest',
  nextCommand: '/api/v1/agent/commands/next',
  commandResult: (id) => `/api/v1/agent/commands/${encodeURIComponent(id)}/result`,
  media: '/api/v1/media',
};

// Raw messages are kept 15 days on the server; an older one is not sent (scrolling far up a
// group must not bring back what the server has already let go).
export const KEEP_DAYS = 15;
// Per send call (the server takes at most 500).
export const BATCH = 200;
// …and at most this many BYTES of messages per call. The live customer-site server refused any JSON
// body over 100 KB (a global express.json() ahead of /graphql's own 50 MB parser) and then never
// answered at all, so HAProxy cut the request at 300 s with HTTP 504 and the SAME batch went again
// and again (2026-10-18/19: 200 messages = 102–115 KB, Hindi/Gujarati text is 3 bytes a letter).
// Counting messages cannot bound the size — 50 long posts can pass 100 KB — so bytes are counted.
export const MAX_BATCH_BYTES = 80_000;
// A send that has not answered in this long is given up (and tried again by the 1-minute alarm),
// instead of holding every other send back for HAProxy's 300 s.
export const SEND_TIMEOUT_MS = 60_000;
// How long a sent message is remembered, so a chat left open is not sent again on every scan.
// Sending one again is harmless (the server keeps one copy per id) — this only saves traffic.
export const SENT_MEMORY_DAYS = 4;

// A row id that names a PERSON: "…@c.us_…" / "…@lid_…" with no "@g.us" (a group message also
// ends in its sender's "@c.us") and no "@newsletter". Such a row is never sent.
// ⚠ WhatsApp Web's id no longer always names the chat (2026-10-12: a bare 32 / 22 character
// token), so a group cannot be PROVED from the id — only a person can be ruled out. content.js
// also skips a chat whose header reads like a person's ("online", "last seen …").
export const isPersonalId = (id) => { const s = String(id ?? ''); return !/@g\.us|@newsletter/.test(s) && /@c\.us|@lid/.test(s); };

// Small stable hash — "has this message's text changed since we sent it".
export function hash(s) {
  let h = 5381;
  const str = String(s ?? '');
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

// The instant WhatsApp says the message was SENT, or null when its row printed no date
// (the server then uses the capture time). `order` is the date order learned from the rows.
export function sentAtOf(rec, order = null) {
  const w = messageWhen(rec, order);
  if (!w.exact || !w.time) return null;
  const m = w.time.match(/(\d{1,2}):(\d{2})\s*([AP]M)?/i);
  if (!m) return null;
  let h = Number(m[1]);
  if (m[3]) h = (h % 12) + (m[3].toUpperCase() === 'PM' ? 12 : 0);
  const [y, mo, d] = w.ymd.split('-').map(Number);
  const dt = new Date(y, mo - 1, d, h, Number(m[2]));
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
}

// One captured row → what the server takes (backend/src/rules.js MESSAGE_FIELDS).
export function toIngest(rec, order = null) {
  return {
    id: String(rec.id),
    channel: rec.channel ?? null,
    text: String(rec.text ?? ''),
    time: rec.time ?? null,
    sentAt: sentAtOf(rec, order),
    seenAt: rec.seenAt ?? new Date().toISOString(),
    sender: rec.sender ?? null,
    senderPhone: rec.senderPhone ?? null,
    truncated: !!rec.truncated,
    fromMe: !!rec.fromMe,
    fileName: rec.fileName ?? null,   // a document's file name (a PDF's AWB number is only here)
  };
}

const tooOld = (input, now) => !!input.sentAt && now - new Date(input.sentAt).getTime() > KEEP_DAYS * 86400000;

/**
 * New captured rows → the queue. A row is queued only when it is from a group / channel, has
 * text, is not older than KEEP_DAYS, and is new or its text changed since it was sent.
 * Returns the new queue and how many rows were taken / passed over (and why).
 */
export function enqueue(queue, sent, records, order = null, now = Date.now()) {
  const q = { ...queue };
  const res = { queued: 0, unchanged: 0, personal: 0, old: 0 };
  for (const rec of records ?? []) {
    if (!rec?.id || isPersonalId(rec.id)) { res.personal++; continue; }
    if (!String(rec.text ?? '').trim()) continue;
    const input = toIngest(rec, order);
    if (tooOld(input, now)) { res.old++; continue; }
    const h = hash(input.text);
    if (sent[input.id]?.h === h || q[input.id]?.h === h) { res.unchanged++; continue; }
    q[input.id] = { ...input, h };
    res.queued++;
  }
  return { queue: q, ...res };
}

// UTF-8 bytes of a value as it goes on the wire.
export const byteSize = (v) => new TextEncoder().encode(JSON.stringify(v)).length;

// The next batch to send, oldest capture first: at most `max` messages and `maxBytes` bytes of
// them as sent (the bookkeeping field is not sent, so it is not counted). The first message always
// goes, even alone over the limit — otherwise one long post would block the queue for good.
export function nextBatch(queue, max = BATCH, maxBytes = MAX_BATCH_BYTES) {
  const sorted = Object.values(queue).sort((a, b) => String(a.seenAt).localeCompare(String(b.seenAt)));
  const out = [];
  let bytes = 2;   // [ ]
  for (const row of sorted) {
    if (out.length >= max) break;
    const { h, ...wire } = row;
    const size = byteSize(wire) + 1;   // + the comma
    if (out.length && bytes + size > maxBytes) break;
    out.push(row);
    bytes += size;
  }
  return out;
}

// Only TODAY's messages are sent (README: older or undated ones stay queued, held out). The one
// rule, used by the sender and by the popup's counts, so the two cannot disagree.
export const isTodayRow = (row, dayOf, todayKey) => !!row?.sentAt && Number.isFinite(new Date(row.sentAt).getTime()) && dayOf(row.sentAt) === todayKey;

// A batch the server accepted → off the queue, into the sent memory (old memory dropped).
export function markSent(queue, sent, batch, now = Date.now()) {
  const q = { ...queue };
  const s = {};
  const keepFrom = now - SENT_MEMORY_DAYS * 86400000;
  for (const [id, v] of Object.entries(sent)) if (v.at >= keepFrom) s[id] = v;
  for (const b of batch) {
    s[b.id] = { h: b.h, at: now };
    if (q[b.id]?.h === b.h) delete q[b.id];   // a NEWER text queued meanwhile stays queued
  }
  return { queue: q, sent: s };
}

// What the server takes, without the extension's own bookkeeping.
export const forServer = (batch) => batch.map(({ h, ...rest }) => rest);

// The date order WhatsApp prints in, learned once and kept (one locale prints every row).
export const learnOrder = (known, records) => detectOrder(records) ?? known ?? null;

// A failed send said plainly: the backend is not running, the agent key was refused, or the
// server did not answer in time. Anything else passes through as it came.
export function friendlyError(msg) {
  const m = String(msg ?? '');
  if (/^Cannot reach/.test(m)) return `${m} Captured messages are kept and sent again every minute.`;
  if (/HTTP 401|Agent key not accepted/i.test(m)) return 'Agent key not accepted — click Log out, then connect again with the right key. Captured messages are kept until then.';
  if (/HTTP 404/.test(m)) return 'This server is not a Control Tower backend (or an older one) — check the backend. Captured messages are kept.';
  if (/^Timed out|HTTP 50[234]\b/.test(m)) return `Server did not answer (${m}) — captured messages are kept and sent again every minute.`;
  return m;
}

// A failed call → is it the key (connect again) or anything else (try again later)?
export const isAuthError = (msg) => /HTTP 401|agent key|unauthor/i.test(String(msg ?? ''));

// The header the backend checks on every call (backend/src/auth.js).
export const authHeaders = (auth) => ({ 'x-agent-key': auth.key });
