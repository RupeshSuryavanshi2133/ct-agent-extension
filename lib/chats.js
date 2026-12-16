// The Settings list — the ONLY groups / channels this extension reads (the user's rule,
// 2026-10-13: "we will add group and channel name, only those we will read"). Pure, no chrome.*.
//
// chrome.storage.local:
//   chats      [{ name, kind: 'group' | 'channel' }]   exactly as WhatsApp shows the name
//   auto       boolean    Auto-read: open each listed chat in turn and scroll down its new messages
//   autoEvery  minutes between two rounds

export const KINDS = { group: 'Group', channel: 'Channel' };
export const AUTO_EVERY_DEFAULT = 10;
export const AUTO_EVERY_MIN = 1;
export const AUTO_EVERY_MAX = 120;

// One spelling of a chat name for comparing: case, extra spaces and Unicode composition ignored.
// ⚠ content.js and autoread.js carry a copy (a content script cannot import a module);
// tests/capture.test.mjs pins all three equal.
export const normName = (s) => String(s ?? '').normalize('NFKC').replace(/[\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFE0E\uFE0F\uFEFF]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

export const isListed = (list, chatName) => !!chatName && (list ?? []).some((c) => normName(c.name) === normName(chatName));

/** Add one chat. Refuses a blank name, an unknown kind and a name already on the list. */
export function addChat(list, name, kind = 'group') {
  const clean = String(name ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return { list, error: 'Enter the group or channel name' };
  if (!KINDS[kind]) return { list, error: 'Choose Group or Channel' };
  if (isListed(list, clean)) return { list, error: `"${clean}" is already on the list` };
  return { list: [...(list ?? []), { name: clean, kind }], error: null };
}

/** Several at once — one name per line (a pasted list). Returns what was added and what was not. */
export function addMany(list, text, kind = 'group') {
  let out = list ?? [];
  const added = [], skipped = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const r = addChat(out, line, kind);
    if (r.error) skipped.push(line.trim()); else { out = r.list; added.push(line.trim()); }
  }
  return { list: out, added, skipped };
}

export const removeChat = (list, name) => (list ?? []).filter((c) => normName(c.name) !== normName(name));

/** Minutes between rounds, kept within 1–120 (a bad value falls back to the default). */
export function clampEvery(n) {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v) || v <= 0) return AUTO_EVERY_DEFAULT;
  return Math.min(AUTO_EVERY_MAX, Math.max(AUTO_EVERY_MIN, v));
}

/** One line about the last auto-read round, for the popup and Settings. */
export function roundSummary(r) {
  if (!r) return 'not run yet';
  if (r.error) return r.error;
  if (r.skipped) return `skipped — ${r.skipped}`;
  const parts = [`${r.read?.length ?? 0} read`];
  if (r.missing?.length) parts.push(`not found: ${r.missing.join(', ')}`);
  if (r.stopped) parts.push(`stopped — ${r.stopped}`);
  return parts.join(' · ');
}
