// Reads the messages of the WhatsApp group / channel the PERSON has open on WhatsApp Web and
// hands them to background.js, which sends them to the server. Never clicks, never scrolls,
// never opens a chat, never sends a WhatsApp message, never touches WhatsApp's own page code —
// it only reads the text already on screen, as a person reading would.
//
// Reads NOTHING while Capture is off (storage key `capture`), and nothing from a chat that is not
// on the Settings list (storage key `chats` — the user's rule, 2026-10-13). The clicking and
// scrolling of Auto-read live in autoread.js, never here. A PERSONAL chat is not read, by two
// tests (the same rule as the "EMT Channel Load Reader" extension, plus one):
//   · a row whose WhatsApp id names a person ("…@c.us" / "…@lid", and no "@g.us" / "@newsletter");
//   · a chat whose header says what only a person's chat says — "online", "last seen …",
//     "typing…", "click here for contact info".
// ⚠ WhatsApp Web's row id no longer always names the chat (seen 2026-10-12: a bare 32 / 22
// character token), so the id alone cannot PROVE a group — requiring that read nothing at all.

(() => {
  // After the extension is reloaded the OLD instance's marker survives in the page while its
  // chrome.runtime is dead, so a plain flag would stop the new instance from ever starting.
  if (window.__emtWaCapture?.alive?.()) return;
  const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };
  window.__emtWaCapture = { alive };

  const rules = globalThis.__emtReaderRules;
  let order = null;
  const deliveries = new Set();
  let deliveryFailed = false;
  let deliveryError = null;   // WHY the last delivery failed — shown in the progress table
  const dateHints = new Map();
  let unresolved = new Set();
  let unresolvedChat = null;
  let capture = false;
  let chats = [];
  let scope = { chats: [], channelListOnly: true, channelSelection: [] };
  let pending = null;
  let observer = null;
  let lastScan = null;

  function retire() {
    observer?.disconnect();
    observer = null;
    clearTimeout(pending);
    pending = null;
    capture = false;
  }

  chrome.storage.local.get({ capture: false, chats: [], order: null, channelListOnly: true, channelSelection: [] }, (s) => { order = s.order; capture = !!s.capture; scope = s; chats = rules.selectedChats(scope); if (capture) schedule(); });
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    if (ch.order) order = ch.order.newValue;
    for (const key of ['chats', 'channelListOnly', 'channelSelection']) if (ch[key]) scope[key] = ch[key].newValue;
    chats = rules.selectedChats(scope);
    if (ch.chats || ch.channelListOnly || ch.channelSelection) lastScan = null;
    if (ch.capture) capture = !!ch.capture.newValue;
    if ((ch.capture || ch.chats || ch.channelListOnly || ch.channelSelection) && capture) schedule();
  });

  // ⚠ The SAME rule as normName in lib/chats.js; tests/capture.test.mjs pins them equal.
  const normName = (s) => String(s ?? '').normalize('NFKC').replace(/[\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFE0E\uFE0F\uFEFF]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const listed = (name) => !!name && chats.some((c) => normName(c.name) === normName(name));

  // ── reading the open conversation ──

  // WhatsApp Web draws an emoji in a title as <img alt="🚚">, so textContent drops it and
  // "AVA Transport Sarvice All India 🚚" read back without the 🚚 — the open chat then never
  // matched its listed name. Read text nodes plus each image's alt, in order.
  function textWithEmoji(el) {
    let out = '';
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) out += node.nodeValue;
      else if (node.nodeName === 'IMG') out += node.getAttribute('alt') ?? '';
      else if (node.nodeType === Node.ELEMENT_NODE) out += textWithEmoji(node);
    }
    return out;
  }

  function chatName() {
    const main = document.querySelector('#main');
    if (!main) return null;
    const el = main.querySelector('[data-testid="conversation-info-header-chat-title"]')
      || main.querySelector('header span[dir="auto"]');
    if (!el) return null;
    return (el.getAttribute('title') || textWithEmoji(el)).trim() || null;
  }

  const TIME_LINE = /^(?:edited\s+)?\d{1,2}:\d{2}\s*(?:am|pm)?$/i;
  // A bare 1-4 digit line is the forward count ("34"); a 10-digit line is a PHONE and must stay.
  const NOISE_LINE = /^(?:forwarded|view channel|edited|read more|\d{1,4})$/i;
  const EDGE_CHROME_START = /^(?:forwarded\s*)+/i;
  // A time is trimmed only right after one of those words — "loading 10:30 am" in a post stays.
  const EDGE_CHROME_END = /(?:\s*(?:view channel|forwarded|edited|read more))+(?:\s*\d{1,2}:\d{2}\s*(?:am|pm)?)?$/i;

  // The message body. WhatsApp marks it `selectable-text`; a quoted reply carries a second one,
  // so take the longest. Fallback: the row's text without the time / "Forwarded" / count lines.
  function messageText(row) {
    const selector = '.selectable-text, [data-testid="selectable-text"]';
    const parts = [...row.querySelectorAll(selector)].filter(el => {
      if (el.closest('[data-testid*="quoted"], [aria-label^="Quoted"], blockquote')) return false;
      const parent = el.parentElement?.closest(selector);
      return !parent || !row.contains(parent);
    }).map(el => el.innerText?.trim() ?? '').filter(Boolean);
    if (parts.length) return parts.join('\n');
    // Inline chrome can share a line with the post ("34View channel10:06 am" on a forwarded channel
    // card), so it is trimmed off a line's ends as well as dropped as a whole line.
    return (row.innerText ?? '').split('\n')
      .map((l) => l.trim().replace(EDGE_CHROME_START, '').replace(EDGE_CHROME_END, '').trim())
      .filter((l) => l && !TIME_LINE.test(l) && !NOISE_LINE.test(l))
      .join('\n');
  }

  // Who posted it: "[10:30 am, 09/10/2026] +91 98765 43210: " on a group bubble. A saved
  // contact shows a NAME instead (no number then). Channels have no sender.
  function messageSender(row) {
    const pre = row.querySelector('[data-pre-plain-text]')?.getAttribute('data-pre-plain-text');
    const m = pre?.match(/^\[[^\]]*\]\s*(.*?):\s*$/);
    const sender = m?.[1]?.trim() || null;
    const digits = sender && /^[+\d][\d\s()-]{9,}$/.test(sender) ? sender.replace(/\D/g, '') : '';
    const ten = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits.length === 10 ? digits : '';
    return { sender, senderPhone: /^[6-9]\d{9}$/.test(ten) ? ten : null };
  }

  // Sent BY THIS NUMBER? WhatsApp dropped the `.message-out` class and the `true_` id prefix, so no
  // single class can be trusted. Any one of these says "outgoing":
  //   the old class / id prefix · a delivery tick (only our own messages have one) · the outgoing
  //   bubble tail · the bubble sitting against the RIGHT edge of the chat (incoming ones sit left).
  const TICK_ICON = /(^|-)(msg-)?(dbl)?check(-ack|-light)?$|^msg-time$|status-(dbl)?check|dblcheck/i;
  const TICK_LABEL = /^\s*(read|delivered|sent|pending)\s*$/i;
  function isOutgoing(row, main = document.querySelector('#main')) {
    if (row.matches('.message-out') || row.closest('.message-out') || row.querySelector('.message-out')) return true;
    if (/^true_/.test(row.getAttribute('data-id') ?? '')) return true;
    const own = (el) => !el.closest('[data-testid*="quoted"], [aria-label^="Quoted"], blockquote');
    if ([...row.querySelectorAll('[data-icon]')].some((el) => own(el) && (TICK_ICON.test(el.getAttribute('data-icon') ?? '') || el.getAttribute('data-icon') === 'tail-out'))) return true;
    if ([...row.querySelectorAll('[aria-label]')].some((el) => own(el) && TICK_LABEL.test(el.getAttribute('aria-label') ?? ''))) return true;
    if (row.querySelector('[data-icon="tail-in"]')) return false;
    const bubble = row.querySelector('[data-pre-plain-text]') ?? row.querySelector('.selectable-text');
    const box = bubble?.getBoundingClientRect(), pane = main?.getBoundingClientRect();
    if (!box || !pane || box.width <= 0 || pane.width <= 0) return false;
    const leftGap = box.left - pane.left, rightGap = pane.right - box.right;
    return rightGap < leftGap && rightGap < pane.width * 0.2;
  }

  function messageTime(row) {
    const pre = row.querySelector('[data-pre-plain-text]')?.getAttribute('data-pre-plain-text');
    if (pre) { const m = pre.match(/\[([^\]]+)\]/); if (m) return m[1]; }
    // Channel timestamps can be an inline leaf beside the body, with no newline.
    const leaves = [...row.querySelectorAll('span, time')].reverse();
    for (const el of leaves) {
      if (el.childElementCount) continue;
      const value = el.textContent.trim();
      if (TIME_LINE.test(value)) return value.replace(/^edited\s+/i, '');
    }
    const lines = (row.innerText ?? '').split('\n').map((l) => l.trim());
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = lines[i].match(/(?<!\d)(\d{1,2}:\d{2}\s*(?:AM|PM)?)$/i);
      if (m) return m[1];
    }
    return null;
  }

  // Collapsed posts remain unresolved until auto-read expands their inline text.
  function readMoreControls(row) {
    return [...row.querySelectorAll('span, [role="button"]')].filter(el =>
      !el.childElementCount && /^(?:read more|और पढ़ें|आणखी वाचा)$/i.test(el.textContent.trim())
      && !el.closest('a[href], [contenteditable="true"], [data-testid*="quoted"]')
      && (!el.closest('.selectable-text') || !!el.closest('[role="button"], [tabindex="0"]')));
  }
  const isTruncated = (row) => readMoreControls(row).length > 0;

  // WhatsApp's OWN text — a group's info card or a notice ("+91 … joined via invite link") — is
  // not a post and is not sent. Only a row with NO sender header is ever judged, so a real post is
  // never dropped. ⚠ SAME pattern as WHATSAPP_SYSTEM_LINE in the parser (channelParse).
  const WHATSAPP_SYSTEM_LINE = /^(?:you joined (?:with|using|via) (?:an |this group's )?invite link|invite to group via link|add members|add (?:a )?description(?:\.{3}|…)?|\d[\d,]* members?(?:\s*[·•].*)?|no contacts|created \d{1,2}\/\d{1,2}\/\d{2,4} by .+|messages and calls are end-to-end encrypted.*|.+ joined (?:via|using|with) (?:an |this group's )?invite link|.+ created (?:this )?group.*|.+ added .+|.+ left|.+ was removed|.+ removed .+|.+ changed (?:the group (?:description|name|icon|settings)|this group's (?:icon|settings)|the subject|their phone number|the group).*|.+ (?:is|are) now an? admin|you're now an admin|.+ turned (?:on|off) disappearing messages.*|this group was created.*)$/iu;
  const isSystemRow = (row, text) => !row.querySelector('[data-pre-plain-text]')
    && text.split('\n').map((l) => l.trim()).filter(Boolean).every((l) => WHATSAPP_SYSTEM_LINE.test(l));

  // A row id that names a PERSON. ⚠ The SAME rule as isPersonalId in lib/capture.js (a content
  // script cannot import a module); tests/capture.test.mjs pins the two equal.
  const PERSONAL_ID = (id) => !/@g\.us|@newsletter/.test(id) && /@c\.us|@lid/.test(id);
  // What only a person's chat header says. A group's says its members ("Neetu, +91 …") or
  // "<name> is typing…"; a channel's says its followers.
  const PERSONAL_HEADER = /^(?:online|typing…?|typing\.{3}|recording audio…?|last seen\b.*|click here for contact info)$/i;
  function headerLooksPersonal() {
    const lines = (document.querySelector('#main header')?.innerText ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
    return lines.slice(1).some((l) => PERSONAL_HEADER.test(l));
  }

  // WhatsApp's own "N unread messages" marker in the open chat — where the new messages start
  // (2026-10-15: a visit starts there, it does not scroll up to look for the last-read message).
  // Only a leaf element outside every message row counts, so a post that says those words is not it.
  const UNREAD_MARKER = /^\d+\s+unread\s+messages?$|^\d+\s+(?:अपठित|न पढ़े गए|न वाचलेले)\s+(?:संदेश|मेसेज)$/i;
  function unreadMarkerEl(main) {
    for (const el of main.querySelectorAll('span, div')) {
      if (el.children.length || el.closest('[data-id], .message-in, .message-out, [data-pre-plain-text]')) continue;
      const text = (el.textContent ?? '').trim();
      if (text.length < 40 && UNREAD_MARKER.test(text)) return el;
    }
    return null;
  }
  // → { el, lastBeforeAt } — the marker, and the time of the last message ABOVE it (null when none
  // is loaded or its time is unknown). autoread.js trusts the marker only when that message is no
  // newer than the last one it read: someone reading the group on the phone moves the marker on,
  // and starting there would skip what came in between.
  function unreadMarker() {
    const main = document.querySelector('#main');
    if (!main) return null;
    const el = unreadMarkerEl(main);
    if (!el) return null;
    const { list } = findRows(main);
    const above = [...list].filter((row) => row.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
    const last = above.at(-1);
    let lastBeforeAt = null;
    if (last) { const { dates } = datesIn(main, list); lastBeforeAt = rules.stamped(dates.get(last), messageTime(last)); }
    return { el, lastBeforeAt };
  }

  // Small stable hash for a row that carries no id.
  function hash(str) {
    let h = 5381;
    for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  // WhatsApp can mix message layouts in one viewport. Merge them, retaining one
  // outer container per message rather than abandoning id-less rows when any ID exists.
  function findRows(main) {
    const ids = [...main.querySelectorAll('[data-id]')].filter(el => !el.closest('.selectable-text, [data-testid*="quoted"]')
      && (el.matches('.message-in, .message-out') || el.querySelector('.selectable-text, [data-pre-plain-text]') || messageTime(el)));
    const roots = ids.filter(el => !ids.some(other => other !== el && other.contains(el)));
    const extras = [...main.querySelectorAll('.message-in, .message-out, [data-testid="msg-container"], [role="row"]')]
      .filter(el => !el.closest('[data-testid*="quoted"]') && (el.matches('.message-in, .message-out, [data-testid="msg-container"]')
        || el.querySelector('.selectable-text, [data-pre-plain-text]')));
    for (const el of extras) {
      if (roots.some(root => root.contains(el) || el.contains(root))) continue;
      roots.push(el);
    }
    const list = roots.filter(el => !roots.some(other => other !== el && other.contains(el)))
      .sort((a,b) => a.compareDocumentPosition(b) & 4 ? -1 : 1);
    return { sel: 'mixed message containers', list };
  }

  function expansionTargets() {
    const main = document.querySelector('#main');
    if (!main || !capture || !listed(chatName()) || headerLooksPersonal()) return [];
    return findRows(main).list.flatMap(row => readMoreControls(row));
  }

  function datesIn(main, rows) {
    // Learn numeric date order from any unambiguous rendered message header.
    const formats = new Set();
    for (const row of rows) {
      const raw = row.querySelector('[data-pre-plain-text]')?.getAttribute('data-pre-plain-text') ?? '';
      const match = raw.match(/(\d{1,2})[/.-](\d{1,2})[/.-]\d{2,4}/);
      if (match) {
        const a = Number(match[1]), b = Number(match[2]);
        if (a > 12 && b <= 12) formats.add('DMY');
        if (b > 12 && a <= 12) formats.add('MDY');
      }
    }
    if (formats.size === 1 && order !== [...formats][0]) {
      order = [...formats][0];
      try { chrome.runtime.sendMessage({ type: 'DATE_ORDER', order }).catch(() => {}); } catch {}
    }
    const markers = [];
    for (const el of main.querySelectorAll('span, div')) {
      if (el.children.length || [...rows].some(row => row.contains(el)) || el.closest('.selectable-text, [data-pre-plain-text], .message-in, .message-out')) continue;
      const date = rules.dateLabel(el.textContent, order);
      if (date) markers.push({ el, date });
    }
    let current = null, markerIndex = 0;
    const dates = new Map();
    for (const row of rows) {
      while (markerIndex < markers.length && (markers[markerIndex].el.compareDocumentPosition(row) & 4)) current = markers[markerIndex++].date;
      const raw = row.querySelector('[data-pre-plain-text]')?.getAttribute('data-pre-plain-text') ?? '';
      const dm = raw.match(/(\d{1,4}[/.-]\d{1,2}[/.-]\d{2,4})/);
      const did = row.getAttribute('data-id');
      const hint = did ? dateHints.get(`${chatName()}|${did}`) : null;
      const date = dm ? rules.dateLabel(dm[1], order) || current || hint : hint || current;
      if (date) {
        current = date;
        if (did) dateHints.set(`${chatName()}|${did}`, date);
      }
      dates.set(row, date);
    }
    return { dates, markers };
  }

  // ── images: the photo WhatsApp Web has ALREADY decrypted and drawn (<img src="blob:…"> inside the
  // "Open picture" bubble) is read off the page and handed to background.js, which posts it to the
  // backend. Nothing is clicked or downloaded: an image still showing only its blurred preview
  // (data: thumbnail) is skipped now and taken on a later scan, once WhatsApp has loaded it.
  // A quoted reply's thumbnail is someone else's message and is never taken.
  const QUOTED = '[data-testid*="quoted"], [aria-label^="Quoted"], blockquote';
  function rowImages(row) {
    const thumbs = [...row.querySelectorAll('[data-testid="image-thumb"], [role="button"][aria-label="Open picture"]')]
      .filter((t) => !t.closest(QUOTED) && !t.parentElement?.closest('[data-testid="image-thumb"]'));
    return thumbs.map((t) => [...t.querySelectorAll('img')].find((i) => i.src.startsWith('blob:') && i.complete && i.naturalWidth > 0)).filter(Boolean);
  }
  // → { count } for a bubble holding two or more photos (count = the tiles + the "+N" on the last one), else null.
  function rowAlbum(row) {
    const thumbs = [...row.querySelectorAll('[data-testid="image-thumb"], [role="button"][aria-label="Open picture"]')]
      .filter((t) => !t.closest(QUOTED) && !t.parentElement?.closest('[data-testid="image-thumb"]'));
    if (thumbs.length < 2) return null;
    let more = 0;
    for (const el of row.querySelectorAll('span, div')) {
      if (el.childElementCount || el.closest(QUOTED)) continue;
      const m = (el.textContent ?? '').trim().match(/^\+(\d{1,3})$/);
      if (m) { more = Number(m[1]); break; }
    }
    return { count: thumbs.length + more };
  }
  const mediaDone = new Set();      // `${messageId}|${blob url}` handed over this page load
  const mediaTries = new Map();     // same key → failed attempts (given up after 3)
  // A BLURRED PREVIEW: WhatsApp first draws a photo from its tiny embedded thumbnail — the photo's full
  // size in pixels but a fraction of its bytes (14 KB at 1083×1600 against 85–127 KB for the real one,
  // Vellu's album, 2026-12-11). It cannot be read, so it is not sent while the real photo may still come:
  // a later scan takes the real one. After BLUR_WAIT_MS it is sent anyway and the backend reports it.
  const BLUR_BYTES_PER_PIXEL = 0.02, BLUR_WAIT_MS = 3 * 60 * 1000;
  const mediaBlurSince = new Map();  // key → when it was first seen as a blurred preview
  const isBlurred = (blob, w, h) => w * h >= 200000 && blob.size > 0 && blob.size / (w * h) < BLUR_BYTES_PER_PIXEL;
  let mediaBusy = false;
  const mediaQueue = [];
  async function imageBytes(img) {
    try { const b = await fetch(img.src).then((r) => r.blob()); if (b.size) return b; } catch {}
    // A blob the isolated world cannot fetch is still drawable: same-origin, so the canvas is not tainted.
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('canvas gave no image'))), 'image/jpeg', 0.92));
  }
  const base64Of = (blob) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] ?? ''); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
  async function pumpMedia() {
    if (mediaBusy) return;
    mediaBusy = true;
    try {
      while (mediaQueue.length) {
        const job = mediaQueue.shift();
        if (mediaDone.has(job.key) || !alive() || !capture) continue;
        try {
          const blob = await imageBytes(job.img);
          if (isBlurred(blob, job.img.naturalWidth, job.img.naturalHeight)) {
            const since = mediaBlurSince.get(job.key) ?? Date.now();
            mediaBlurSince.set(job.key, since);
            if (Date.now() - since < BLUR_WAIT_MS) continue;   // not done: a later scan queues it again
          }
          const item = { messageId: job.id, chatName: job.chat, kind: 'image', mime: blob.type || 'image/jpeg', data: await base64Of(blob),
            sentAt: job.sentAt, width: job.img.naturalWidth, height: job.img.naturalHeight, index: job.index, ...(job.caption ? { caption: job.caption } : {}) };
          const r = await chrome.runtime.sendMessage({ type: 'MEDIA', item });
          if (!r?.ok) throw new Error(r?.error ?? 'not accepted');
          mediaDone.add(job.key);
        } catch (e) {
          const n = (mediaTries.get(job.key) ?? 0) + 1;
          mediaTries.set(job.key, n);
          if (n >= 3) mediaDone.add(job.key);   // given up for this page load; a reload tries again
          console.warn('[ct-agent] image not taken', e?.message ?? e);
        }
      }
    } finally { mediaBusy = false; }
  }

  // ── documents: a PDF bubble ([data-testid="document-thumb"], title 'View "312_49554945_….pdf"').
  // Its FILE NAME goes with the message (the AWB number of a PDF is only there). Its BYTES are NOT
  // read here: autoread.js (the one file that clicks) opens the viewer and presses Download, the file
  // lands in the PC's Downloads folder, and the backend picks it up from there (2026-12-04, the
  // user's call — nothing is injected into WhatsApp's page).
  function rowDocument(row) {
    const t = [...row.querySelectorAll('[data-testid="document-thumb"]')].find((x) => !x.closest(QUOTED));
    if (!t) return null;
    const fromTitle = (t.getAttribute('title') ?? '').match(/^View\s+"(.+)"$/)?.[1];
    const name = fromTitle ?? [...t.querySelectorAll('span')].map((x) => x.textContent?.trim()).find((x) => /\.[a-z0-9]{2,5}$/i.test(x ?? ''));
    if (!name) return null;
    const sizeText = [...t.querySelectorAll('span[title]')].map((x) => x.getAttribute('title')).find((x) => /\b\d+(\.\d+)?\s*(kb|mb)\b/i.test(x ?? '')) ?? null;
    const m = sizeText?.match(/([\d.]+)\s*(kb|mb)/i);
    const bytes = m ? Number(m[1]) * (m[2].toLowerCase() === 'mb' ? 1048576 : 1024) : null;
    return { fileName: name.trim(), isPdf: /\.pdf$/i.test(name), bytes };
  }
  const PDF_MAX_BYTES = 8 * 1024 * 1024;

  function scan() {
    pending = null;
    if (!alive()) { retire(); return; }
    if (!capture) { lastScan = null; return; }
    const main = document.querySelector('#main');
    if (!main) return;
    const chat = chatName();
    if (unresolvedChat !== chat) { unresolved.clear(); unresolvedChat = chat; }
    if (!listed(chat)) { lastScan = { at: new Date().toISOString(), chat, rows: 0, taken: 0, notListed: true }; return; }
    if (headerLooksPersonal()) { lastScan = { at: new Date().toISOString(), chat, rows: 0, taken: 0, personal: true }; return; }
    const { sel, list } = findRows(main);
    const records = [];
    const entries = [];
    const today = rules.day();
    const { dates, markers } = datesIn(main, list);
    let skippedOld = 0, unknownDate = 0, unknownTime = 0;
    const view = [];
    const bounds = main.getBoundingClientRect();
    let personal = 0;
    for (const row of list) {
      const did = row.getAttribute('data-id') ?? '';
      if (did && PERSONAL_ID(did)) { personal++; continue; }
      const text = messageText(row);
      if (!text) continue;
      if (isSystemRow(row, text)) continue;
      const time = messageTime(row);
      const date = dates.get(row);
      const id = did || `h_${hash(`${chat}|${date ?? 'unknown'}|${time}|${text}`)}`;
      const sentAt = rules.stamped(date, time);
      entries.push({ id, h: hash(text), day: date, sentAt });
      const unresolvedId = did || `raw_${hash(`${chat}|${time}|${text}`)}`;
      if (!date) { unknownDate++; unresolved.add(unresolvedId); continue; }
      if (date !== today) { skippedOld++; unresolved.delete(unresolvedId); continue; }
      if (!sentAt) { unknownTime++; unresolved.add(unresolvedId); continue; }
      unresolved.delete(unresolvedId);
      const truncated = isTruncated(row);
      if (truncated) unresolved.add(`${unresolvedId}:truncated`); else unresolved.delete(`${unresolvedId}:truncated`);
      const rect = row.getBoundingClientRect();
      if (rect.height > 0 && rect.width > 0 && rect.bottom > Math.max(0, bounds.top)
        && rect.top < Math.min(window.innerHeight, bounds.bottom)) {
        view.push({ id, h: hash(text), words: text.split(/\s+/u).length, chars: text.length });
      }
      const { sender, senderPhone } = messageSender(row);
      // Sent by this WhatsApp number (a person at the PC, or the agent's own reply): the backend
      // stores it but never answers it — answering our own messages is how a reply loop starts.
      const fromMe = isOutgoing(row, main);
      const doc = rowDocument(row);
      records.push({ id, channel: chat, text, time, sentAt, truncated, seenAt: new Date().toISOString(),
        ...(sender ? { sender } : {}), ...(senderPhone ? { senderPhone } : {}), ...(fromMe ? { fromMe } : {}), ...(doc ? { fileName: doc.fileName } : {}) });
      // A PDF of today's listed chat → autoread.js downloads it (it alone clicks) and sends its bytes to the backend.
      if (doc?.isPdf && (doc.bytes == null || doc.bytes <= PDF_MAX_BYTES)) window.__emtWaAuto?.queuePdf?.({ id, chat, fileName: doc.fileName, sentAt });
      const caption = row.querySelector('[data-testid="image-caption"]')?.innerText?.trim() || null;
      // An ALBUM (two or more photos in one bubble; "+7" on the last tile when there are more than 4):
      // WhatsApp draws only the tiles, and the photos behind "+7" are not on the page at all — autoread.js
      // (the one file that clicks) opens the album and takes every photo at full size.
      const album = rowAlbum(row);
      if (album) window.__emtWaAuto?.queueAlbum?.({ id, chat, sentAt, count: album.count });
      rowImages(row).forEach((img, index) => {
        const key = `${id}|${img.src}`;
        if (!mediaDone.has(key) && !mediaQueue.some((j) => j.key === key)) mediaQueue.push({ key, id, chat, sentAt, img, index, caption });
      });
    }
    if (mediaQueue.length) pumpMedia();
    lastScan = { at: new Date().toISOString(), chat, rows: list.length, taken: records.length, personalRows: personal, via: sel, view, entries, skippedOld, unknownDate, unknownTime,
      today, unresolved: unresolved.size, olderLoaded: entries.some(row => row.day && row.day < today) || markers.some(marker => marker.date < today),
      todaySeparator: markers.some(marker => marker.date === today) };
    if (!records.length) return;
    try {
      const request = chrome.runtime.sendMessage({ type: 'CAPTURED', records }).then(result => {
        if (!result?.ok) { deliveryFailed = true; deliveryError = result?.error ?? 'the background worker did not accept the messages'; }
      }).catch((e) => { deliveryFailed = true; deliveryError = e?.message ?? 'the background worker did not answer'; }).finally(() => deliveries.delete(request));
      deliveries.add(request);
    } catch (e) { deliveryFailed = true; deliveryError = e?.message ?? 'the extension was reloaded — refresh WhatsApp'; retire(); }
  }

  // The popup asks what is open. While Capture is OFF not even the open chat's name is read.
  // The SHAPE of an id, never its content: each "_" part as its @domain or its length
  // ("false|@g.us|20|@lid"), so a changed WhatsApp format can be diagnosed without exposing a number.
  const shapeOf = (id) => String(id).split('_').map((p) => (p.match(/@[a-z.]+$/i)?.[0] ?? `${p.length}`)).join('|');

  function diagnose() {
    const main = document.querySelector('#main');
    if (!capture) return { alive: true, capture: false, hasMain: !!main };
    const ids = main ? [...main.querySelectorAll('[data-id]')].map((r) => r.getAttribute('data-id') ?? '') : [];
    return { alive: true, capture: true, hasMain: !!main, chat: chatName(), lastScan,
      dom: { dataIdRows: ids.length, roleRows: main?.querySelectorAll('[role="row"]').length ?? 0,
        prePlain: main?.querySelectorAll('[data-pre-plain-text]').length ?? 0,
        shapes: [...new Set(ids.map(shapeOf))].slice(0, 4) } };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type === 'PING') reply(diagnose());
    if (msg?.type === 'SCAN_NOW') { scan(); reply(diagnose()); }
  });

  function schedule() { if (!pending) pending = setTimeout(scan, 800); }

  // For autoread.js (same extension, same isolated world): read the open chat NOW, and its name.
  window.__emtWaCapture = { alive, scan: () => { clearTimeout(pending); scan(); return lastScan; }, chatName,
    beginVisit: () => { deliveryFailed = false; deliveryError = null; unresolved.clear(); },
    // Keep unresolved rows from the upward pass until they are actually captured.
    beginRead: () => {},
    expansionTargets,
    entryElement: (id) => {
      const main = document.querySelector('#main');
      if (!main) return null;
      const { list } = findRows(main), { dates } = datesIn(main, list);
      return [...list].find(row => {
        const candidate = row.getAttribute('data-id') || `h_${hash(`${chatName()}|${dates.get(row) ?? 'unknown'}|${messageTime(row)}|${messageText(row)}`)}`;
        return candidate === id;
      }) ?? null;
    },
    todayStart: () => {
      const main = document.querySelector('#main');
      if (!main) return null;
      const { list } = findRows(main), { dates } = datesIn(main, list);
      return [...list].find(row => dates.get(row) === rules.day()) ?? null;
    },
    drain: async () => { await Promise.all([...deliveries]); return !deliveryFailed; },
    // autoread.js asks this after opening a GROUP from the Chats list: a person's chat that happens
    // to carry the group's exact name must not be read.
    headerLooksPersonal,
    // sender.js: the row of one message — by its id, else the LAST row with exactly this text.
    findRow: (id, text) => {
      const main = document.querySelector('#main');
      if (!main) return null;
      const { list } = findRows(main);
      if (id) { const byId = [...list].find((row) => row.getAttribute('data-id') === id); if (byId) return byId; }
      const k = (t) => String(t ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
      if (!text) return null;
      return [...list].reverse().find((row) => k(messageText(row)) === k(text)) ?? null;
    },
    // sender.js: the time (ISO) of the OLDEST loaded message whose date and time are known — how far
    // up a search for an older message has got. Reads the screen only; works with Capture off.
    oldestLoadedAt: () => {
      const main = document.querySelector('#main');
      if (!main) return null;
      const { list } = findRows(main), { dates } = datesIn(main, list);
      for (const row of list) { const at = rules.stamped(dates.get(row), messageTime(row)); if (at) return at; }
      return null;
    },
    // sender.js: the texts of the messages THIS number sent, in the open chat (to see its reply land).
    outgoingTexts: () => {
      const main = document.querySelector('#main');
      return main ? findRows(main).list.filter((row) => isOutgoing(row, main)).map(messageText) : [];
    },
    unreadMarker,
    deliveryError: () => deliveryError,
  };

  observer = new MutationObserver(() => {
    if (!alive()) { retire(); return; }
    if (capture) schedule();
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
})();
