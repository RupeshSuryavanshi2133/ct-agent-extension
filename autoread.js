// Auto-read (the user's call, 2026-10-13): open each group / channel on the Settings list in turn,
// scroll down through its new messages, and let content.js read them — so new posts reach the
// server without a person opening every chat.
//
// What it does on WhatsApp Web, and nothing else:
//   · clicks the left-rail "Chats" / "Channels" button and a chat row whose title is EXACTLY a
//     listed name — in Search OFF mode a channel from the Channels list and a group from the Chats
//     list, by scrolling, never typing (in Search ON mode a name not in view is typed into the
//     SIDE-PANEL search box only);
//   · scrolls the open chat's message pane down;
//   · clears that search box again.
// It never opens a chat that is not on the list and never reaches into WhatsApp's own page code.
// It never touches the message box or a Send button itself — typing a reply is sender.js, which
// borrows withChat() below so reading and writing never run at the same time.
//
// User activity does not pause auto-read; enabled rounds keep switching and reading chats.
//
// ⚠ WhatsApp does not allow automated use of WhatsApp Web; an account was banned on 2026-10-12
// for an earlier auto-reader. Auto-read is OFF until switched on in Settings.

(() => {
  if (window.__emtWaAuto?.alive?.()) return;
  const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };
  window.__emtWaAuto = { alive };

  let OPEN_WAIT_MS = 6_000;      // how long a chat may take to open
  // Vary wheel-sized movements and reading breaks instead of jumping a whole screen.
  let MAX_STEPS = 600;            // per chat, per round

  // ⚠ The SAME rule as normName in lib/chats.js; tests/capture.test.mjs pins them equal.
  const normName = (s) => String(s ?? '').normalize('NFKC').replace(/[\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFE0E\uFE0F\uFEFF]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const cap = () => window.__emtWaCapture;
  const random = (min, max) => Math.round(min + Math.random() * (max - min));
  const rules = globalThis.__emtReaderRules;
  let settings = rules.sanitize();
  const timing = (key) => Array.isArray(settings[key]) ? random(...settings[key]) : settings[key];
  // Never scroll back to midnight (2026-10-14, the user's call): the first visit reads from where
  // WhatsApp opens the chat — its unread divider — and later visits resume after the saved anchor.
  let dailyScan = false;
  let channelListOnly = true;
  let operationDeadline = Infinity;
  let cancelled = false;
  const canContinue = () => alive() && !cancelled && Date.now() < operationDeadline;

  // The ACTUAL reason a visit failed (2026-10-14, the user's ask: "show actual error there").
  // Every failure used to surface as one generic sentence per stage; the first concrete cause
  // seen during the visit is kept here and printed after it in the progress table.
  let failReason = null;
  const note = (why) => { if (!failReason && why) failReason = why; return false; };
  // Chrome pauses a hidden tab (minimised, on another virtual desktop, fully covered, or a
  // background tab): its timers slow to ~1/s or ~1/min and WhatsApp stops rendering on scroll, so
  // every "wait for messages to settle" times out. Reading is NOT attempted while hidden.
  const HIDDEN_MESSAGE = 'WhatsApp tab is hidden (minimised, on another desktop, covered, or not the active tab) — Chrome pauses hidden tabs; keep it visible';
  const pageHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
  function stopReason() {
    if (pageHidden()) return HIDDEN_MESSAGE;
    if (!alive()) return 'lost contact with the WhatsApp page — refresh WhatsApp';
    if (cancelled) return 'stopped';
    if (Date.now() >= operationDeadline) return 'time limit for this group ran out';
    return null;
  }

  // Check Stop during every pause, including typing and long reading breaks.
  async function pause(ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (!canContinue()) return note(stopReason());
      await sleep(Math.min(100, end - Date.now()));
    }
    return canContinue() || note(stopReason());
  }

  let running = false;
  async function waitFor(fn, ms, step = settings.searchPoll) {
    const end = Date.now() + ms;
    for (;;) { if (!canContinue()) return null; const v = fn(); if (v) return v; if (Date.now() >= end) return null; await sleep(step); }
  }

  // A press the way WhatsApp's rows listen for it (mousedown opens a chat row).
  function press(el) {
    if (!canContinue()) return;
    for (const type of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
  }

  // Navigation and search stay outside #main. The only click inside a listed
  // conversation is its explicitly identified inline Read more control.
  const outsideChat = (el) => !!el && !el.closest('#main');

  const visible = (el) => !!el && el.isConnected && el.getClientRects().length > 0;
  const navLabelMatches = (value, label) => new RegExp(`^${label}(?:$|\\s*(?:\\(|,|:)|\\s+(?:tab|\\d+)(?:$|\\s))`, 'i').test(String(value ?? '').trim());

  function railButton(label) {
    const buttons = [...document.querySelectorAll('button, [role="button"], [role="tab"], [tabindex="0"]')]
      .filter((b) => outsideChat(b) && visible(b));
    const named = buttons.find((b) => ['aria-label', 'title', 'data-testid']
      .some((attr) => navLabelMatches(b.getAttribute(attr), label)));
    if (named) return named;
    const icons = label === 'Chats'
      ? ['chats', 'chat', 'chat-filled', 'chats-filled', 'chat-outline', 'chats-outline']
      : ['channels', 'channels-filled', 'channels-outline', 'newsletter', 'newsletter-filled', 'newsletter-outline'];
    return buttons.find((b) => [...b.querySelectorAll('[data-icon], [title], [aria-label]')]
      .some((el) => icons.includes(el.getAttribute('data-icon'))
        || navLabelMatches(el.getAttribute('title'), label)
        || navLabelMatches(el.getAttribute('aria-label'), label))) ?? null;
  }

  function panelHeadings() {
    // WhatsApp also renders Channels as plain spans/divs in a panel header,
    // without h1/h2 or role=heading. Ignore the open conversation and hidden panels.
    return [...document.querySelectorAll('header, header span, header div, h1, h2, [role="heading"], [data-testid="channels-title"], [data-testid="chats-title"]')]
      .filter((el) => outsideChat(el) && visible(el)
        && !el.closest?.('nav, [role="navigation"], [role="tooltip"], button, [role="button"], [role="tab"]'))
      .map((el) => normName(el.textContent))
      .filter((text) => text === 'chats' || text === 'channels');
  }

  function sectionReady(label) {
    const headings = panelHeadings();
    const opposite = label === 'Chats' ? 'Channels' : 'Chats';
    const targetHeading = headings.includes(normName(label));
    const otherHeading = headings.includes(normName(opposite));
    // A single panel heading wins over a stale selected button during transition.
    if (targetHeading && !otherHeading) return true;
    if (otherHeading && !targetHeading) return false;
    const nav = railButton(label);
    const other = railButton(opposite);
    const selected = (el, section) => !!el && (el.getAttribute('aria-selected') === 'true'
      || el.getAttribute('aria-pressed') === 'true'
      || ['true', 'page'].includes(el.getAttribute('aria-current'))
      || el.getAttribute('data-state') === 'active'
      || [...el.querySelectorAll('[data-icon]')].some(icon =>
        (section === 'Chats' ? ['chat-filled', 'chats-filled'] : ['channels-filled', 'newsletter-filled'])
          .includes(icon.getAttribute('data-icon'))));
    return selected(nav, label) && !selected(other, opposite);
  }

  function navigationFailure(label) {
    const button = railButton(label);
    const headings = panelHeadings();
    return `Could not switch to ${label}: ${button ? 'button found, active panel not confirmed' : 'navigation button not found'}; visible panel: ${[...new Set(headings)].join(', ') || 'unknown'}. No search entered.`;
  }

  async function switchSection(kind) {
    const label = kind === 'channel' ? 'Channels' : 'Chats';
    if (sectionReady(label)) return true;
    for (let attempt = 0; attempt < 2; attempt++) {
      const nav = railButton(label);
      if (!nav || !canContinue()) return false;
      press(nav);
      if (!(await pause(timing('navigation')))) return false;
      // Reacquire the button once if the first click was lost during a render.
      // The shared search budget also bounds both navigation attempts.
      if (await waitFor(() => sectionReady(label), OPEN_WAIT_MS)) return true;
    }
    return false;
  }

  // The list row whose title is exactly this name (the side panel, the Channels list, or search results).
  function rowFor(name) {
    const want = normName(name);
    const t = [...document.querySelectorAll('span[title]')].find((s) => outsideChat(s) && visible(s) && normName(s.getAttribute('title')) === want);
    return t ?? null;
  }

  // Search engines may not index emoji or mathematical/stylized Latin letters.
  // Short queries find candidates; rowFor still requires the complete normalized name.
  function searchQueries(name) {
    const plain = String(name ?? '').normalize('NFKC')
      .replace(/[\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
      .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
    const words = plain.split(' ').filter(Boolean);
    const queries = [];
    const lengths = [2, 3, Math.max(2, Math.ceil(words.length / 2)), words.length]
      .map(count => Math.min(count, words.length));
    for (const count of [...new Set(lengths)].sort((a,b) => a-b)) {
      if (count) queries.push(words.slice(0, count).join(' '));
    }
    queries.push(String(name ?? '').trim());
    return [...new Set(queries.filter(Boolean))];
  }

  // The side-panel search box — never the message box (that one lives in #main).
  function searchBox() {
    const candidates = document.querySelectorAll('#side [contenteditable="true"], #side input[type="text"], input[aria-label^="Search"], [contenteditable="true"][aria-label^="Search"], input[placeholder*="Search" i], input[type="search"], [contenteditable="true"][data-lexical-editor="true"][role="textbox"][aria-label*="search" i]');
    return [...candidates].find((el) => outsideChat(el) && visible(el)) ?? null;
  }
  function setSearch(box, text) {
    if (!outsideChat(box) || !canContinue()) return;
    box.focus();
    if (box instanceof HTMLInputElement) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, text);
      box.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(box);
      selection.removeAllRanges();
      selection.addRange(range);
      if (text) document.execCommand('insertText', false, text); else document.execCommand('delete', false);
    }
  }
  const searchText = (box) => (box instanceof HTMLInputElement ? box.value : box?.textContent ?? '');

  // Insert/delete within the search field itself, rather than replacing its full value.
  function editSearch(box, text, remove = false) {
    if (!outsideChat(box) || !visible(box)) return false;
    box.focus();
    if (box instanceof HTMLInputElement) {
      const value = remove ? searchText(box).slice(0, -1) : searchText(box) + text;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, value);
      box.dispatchEvent(new InputEvent('input', { bubbles: true,
        inputType: remove ? 'deleteContentBackward' : 'insertText', data: remove ? null : text }));
    } else {
      const range = document.createRange();
      range.selectNodeContents(box);
      range.collapse(false);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.execCommand(remove ? 'delete' : 'insertText', false, remove ? null : text);
    }
    return true;
  }

  // Contenteditable editors can use NBSP and canonically equivalent Unicode.
  // Preserve spaces, case, and joiners: those still belong to the actual query.
  const comparableSearch = (text) => String(text ?? '').normalize('NFC')
    .replace(/\u00a0/g, ' ').replace(/[\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '');

  async function liveSearch(label, expected = null) {
    const end = Date.now() + 800;
    do {
      if (!canContinue() || !sectionReady(label)) return null;
      const box = searchBox();
      if (box && (expected === null || comparableSearch(searchText(box)) === expected)) return box;
      if (!(await pause(40))) return null;
    } while (Date.now() < end);
    return null;
  }

  async function typeSearch(box, query, kind, typo) {
    const label = kind === 'channel' ? 'Channels' : 'Chats';
    query = comparableSearch(query);
    // One restart for an editor that discarded an update. The whole search also
    // remains bounded by searchBudget, and Stop is checked throughout recovery.
    for (let attempt = 0; attempt < 2; attempt++) {
      box = await liveSearch(label);
      if (!box) return false;
      let current = comparableSearch(searchText(box));
      if (attempt || !query.startsWith(current)) {
        setSearch(box, '');
        box = await liveSearch(label, '');
        if (!box) return false;
        current = '';
      }
      const suffix = query.slice(current.length);
      // Keep Marathi/Hindi vowel signs and emoji clusters intact when typing.
      const letters = typeof Intl.Segmenter === 'function'
        ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(suffix)].map((part) => part.segment)
        : Array.from(suffix);
      let complete = true;
      for (const letter of letters) {
        box = await liveSearch(label, current);
        if (!box) { complete = false; break; }
        if (typo.enabled && !typo.used && /^[a-z]$/i.test(letter)) {
          const wrong = letter.toLowerCase() === 'a' ? 's' : 'a';
          // At most one artificial correction, including across a restart.
          typo.used = true;
          if (!editSearch(box, wrong) || !(await pause(timing('typoPause')))) return false;
          box = await liveSearch(label, current + wrong);
          if (!box) { complete = false; break; }
          if (!editSearch(box, '', true) || !(await pause(timing('correctionPause')))) return false;
          box = await liveSearch(label, current);
          if (!box) { complete = false; break; }
        }
        if (!editSearch(box, letter)) { complete = false; break; }
        current += letter;
        if (!(await pause(timing('typing')))) return false;
        if (letter === ' ' && Math.random() * 100 < settings.wordPauseChance && !(await pause(timing('wordPause')))) return false;
      }
      if (complete && await liveSearch(label, query)) return true;
    }
    return false;
  }

  const isOpen = (name) => normName(cap()?.chatName?.()) === normName(name);

  // Search OFF mode opens a chat from its LIST without typing: a channel from the Channels list, a
  // group from the Chats list (groups added 2026-10-15). Only the first titled span of a row is its
  // name; the preview after it (a channel's last post, a group's "Sender: message") must never match.
  // Click the inner span so descendant click handlers receive it.
  const sectionOf = (kind) => (kind === 'channel' ? 'Channels' : 'Chats');
  const nounOf = (kind) => (kind === 'channel' ? 'channel' : 'group');
  function listNameRows() {
    return [...document.querySelectorAll('[role="row"], [role="listitem"]')]
      .filter(row => outsideChat(row) && visible(row))
      .map(row => row.querySelector('span[title]')).filter(span => visible(span));
  }
  function listRow(name, kind) {
    const hits = listNameRows().filter(span => normName(span.getAttribute('title')) === normName(name));
    const unique = [...new Set(hits)];
    if (unique.length > 1) throw new Error(`Multiple ${nounOf(kind)}s have this exact name; choose an unambiguous ${nounOf(kind)}`);
    return unique[0] ?? null;
  }
  function listPane() {
    for (const name of listNameRows()) {
      for (let el = name.parentElement; el && el !== document.body; el = el.parentElement) {
        if (!outsideChat(el) || el.querySelector('#main')) break;
        if (visible(el) && el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 4
          && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) return el;
      }
    }
    return null;
  }
  // The Chats list holds people too. A group is opened only by its exact name, and once open it is
  // checked: a chat whose header reads like a person's ("online", "last seen …") is left unread.
  async function confirmGroup(chat) {
    if (chat.kind !== 'group') return true;
    if (!(await pause(300))) return false;
    if (cap()?.headerLooksPersonal?.()) throw new Error(`"${chat.name}" opened a personal chat, not a group — it was not read`);
    return true;
  }
  async function openFromList(chat) {
    if (chat.kind !== 'channel' && chat.kind !== 'group') throw new Error('Search OFF mode reads only selected groups and channels');
    const label = sectionOf(chat.kind), noun = nounOf(chat.kind);
    if (!(await switchSection(chat.kind))) throw new Error(navigationFailure(label));
    const clearList = () => {
      if (!canContinue() || !sectionReady(label)) return false;
      const box = searchBox();
      if (box && searchText(box).trim()) throw new Error(`Clear the ${label} search box manually before Search OFF reading`);
      return true;
    };
    if (!clearList()) return false;
    if (isOpen(chat.name)) return confirmGroup(chat);
    await waitFor(() => listNameRows().length, settings.openWait);
    let resetTop = false, bottomChecks = 0;
    for (let step = 0; step <= settings.sidebarSteps; step++) {
      if (!clearList()) return false;
      const row = listRow(chat.name, chat.kind);
      if (row) {
        press(row);
        if (!(await waitFor(() => isOpen(chat.name), OPEN_WAIT_MS))) return false;
        return confirmGroup(chat);
      }
      if (step === settings.sidebarSteps) break;
      const pane = listPane();
      if (!pane) break;
      if (!resetTop) {
        pane.scrollTop = 0;
        resetTop = true;
      } else {
        if (pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 4) {
          if (++bottomChecks >= 3) break;
        } else bottomChecks = 0;
        pane.scrollBy({ top: Math.max(1, pane.clientHeight * 0.65), behavior: 'instant' });
      }
      if (!(await pause(settings.sidebarPause))) return false;
    }
    throw new Error(chat.kind === 'group'
      ? 'Group not found within sidebar scan limit (Search OFF); visit incomplete — check it is in the Chats list (not archived) and the list filter is All'
      : 'Channel not found within sidebar scan limit (Search OFF); visit incomplete');
  }

  async function openChat(chat) {
    if (channelListOnly) return openFromList(chat);
    if (isOpen(chat.name)) return true;
    if (!(await switchSection(chat.kind))) {
      throw new Error(navigationFailure(chat.kind === 'channel' ? 'Channels' : 'Chats'));
    }
    const previousSearch = searchBox();
    if (previousSearch && searchText(previousSearch)) {
      setSearch(previousSearch, '');
      if (!(await pause(settings.clearing))) return false;
    }
    let row = rowFor(chat.name);
    let box = null;
    if (!row) {
      box = await waitFor(() => searchBox(), settings.openWait);
      if (!box) throw new Error('Could not find the visible search box in the selected section');
      const queries = searchQueries(chat.name);
      const typo = { enabled: Math.random() * 100 < settings.typoChance, used: false };
      for (const [index, query] of queries.entries()) {
        if (!canContinue() || !sectionReady(chat.kind === 'channel' ? 'Channels' : 'Chats')) break;
        box = searchBox();
        if (!box) break;
        if (!(await typeSearch(box, query, chat.kind, typo))) {
          if (!canContinue()) return false;
          throw new Error('Search typing could not settle after retry; this chat will be retried after the others');
        }
        row = await waitFor(() => sectionReady(chat.kind === 'channel' ? 'Channels' : 'Chats') && rowFor(chat.name), index === queries.length - 1 ? settings.finalSearchWait : settings.searchResultWait);
        if (row) break;
      }
    }
    if (!canContinue()) return false;
    row = rowFor(chat.name);
    if (!sectionReady(chat.kind === 'channel' ? 'Channels' : 'Chats')) return false;
    if (row) press(row);
    const ok = row ? await waitFor(() => isOpen(chat.name), OPEN_WAIT_MS) : null;
    const activeSearch = searchBox();
    if (canContinue() && sectionReady(chat.kind === 'channel' ? 'Channels' : 'Chats') && activeSearch && searchText(activeSearch)) setSearch(activeSearch, '');
    return !!ok;
  }

  // The open chat's scrolling message pane: the tallest scrollable box inside #main.
  function messagePane() {
    const main = document.querySelector('#main');
    if (!main) return null;
    let best = null;
    for (const d of [main, ...main.querySelectorAll('div')]) {
      if (d.scrollHeight <= d.clientHeight + 4) continue;
      if (!/(auto|scroll)/.test(getComputedStyle(d).overflowY)) continue;
      if (!best || d.clientHeight > best.clientHeight) best = d;
    }
    return best;
  }

  // Let rendered rows settle before moving again; the deadline bounds empty chats.
  async function waitForMessages(name, initial = false) {
    let previous = null;
    let stable = 0;
    let loading = false;
    const started = Date.now(), deadline = started + (initial ? settings.initialRenderWait : settings.renderWait);
    let polls = 0, changes = 0;
    do {
      if (!(await pause(settings.renderPoll))) return false;
      polls++;
      if (!isOpen(name)) return note(`another chat is open now ("${cap()?.chatName?.() ?? 'none'}") — WhatsApp switched chats`);
      const main = document.querySelector('#main');
      if (!main) return note('the chat panel closed');
      const rows = main.querySelectorAll('[data-id], [data-testid="msg-container"], .message-in, .message-out');
      const last = rows[rows.length - 1];
      const signature = `${rows.length}|${last?.getAttribute('data-id') ?? ''}|${[...rows].map(row => row.textContent).join('|')}`;
      loading = !!main.querySelector('[role="progressbar"], [aria-busy="true"]');
      if (previous !== null && signature !== previous) changes++;
      stable = !loading && signature === previous ? stable + 1 : 0;
      previous = signature;
      if (stable >= 2 && (!initial || rows.length > 0)) return true;
    } while (Date.now() < deadline);
    // a loading timeout is not proof that the viewport was captured
    const secs = Math.round((Date.now() - started) / 1000);
    return note(pageHidden() ? HIDDEN_MESSAGE
      : polls < 4 ? `Chrome slowed this tab down — only ${polls} checks in ${secs}s (is WhatsApp minimised or on another desktop?)`
      : loading ? `WhatsApp was still loading messages after ${secs}s`
      : previous?.startsWith('0|') ? 'no messages appeared in the chat'
      : `messages kept changing and never settled (${changes} changes in ${polls} checks over ${secs}s)`);
  }

  function hasOverlap(before, after) {
    const prior = before?.entries ?? [];
    if (!prior.length) return true;
    const ids = new Set((after?.entries ?? []).map(row => row.id));
    return prior.some(row => ids.has(row.id));
  }

  async function captureCurrent(name) {
    if (!canContinue()) return (note(stopReason()), null);
    if (!isOpen(name)) return (note(`another chat is open now ("${cap()?.chatName?.() ?? 'none'}") — WhatsApp switched chats`), null);
    // Expand only the inline Read more controls returned by the capture reader.
    for (let attempt = 0; attempt < 10; attempt++) {
      const targets = cap()?.expansionTargets?.() ?? [];
      if (!targets.length) break;
      for (const target of targets) {
        if (!canContinue() || !isOpen(name)) return null;
        if (target.isConnected) press(target);
      }
      if (!(await waitForMessages(name))) return null;
    }
    const snapshot = cap()?.scan?.();
    if (!snapshot) return (note('the capture script returned nothing — refresh WhatsApp'), null);
    if (!(await cap()?.drain?.())) return (note(`messages were not saved by the extension: ${cap()?.deliveryError?.() ?? 'unknown reason'}`), null);
    if (!canContinue()) return (note(stopReason()), null);
    if (!isOpen(name)) return (note('WhatsApp switched chats while saving'), null);
    return snapshot;
  }

  // Keep reading pace separate from sending: the queue/server still handle persistence.
  // Seeded from queued/sent hashes so earlier captures are skimmed on later rounds.
  let readMemory = new Map();
  async function refreshCapturedMemory() {
    // The upward pass also captures. Only skim those rows after queue acknowledgement,
    // using hashes actually stored locally (or already accepted by the server).
    if (!(await cap()?.drain?.())) return false;
    const { queue = {}, sent = {} } = await chrome.storage.local.get({ queue: {}, sent: {} });
    for (const [id, row] of Object.entries({ ...sent, ...queue })) readMemory.set(id, row.h);
    return canContinue();
  }
  function readingState(snapshot) {
    const fresh = (snapshot?.view ?? []).filter((row) => readMemory.get(row.id) !== row.h);
    const words = fresh.reduce((sum, row) => sum + row.words, 0);
    const longest = fresh.reduce((max, row) => Math.max(max, row.chars), 0);
    return { fresh, words, longest };
  }

  function readingDelay(state) {
    if (!state.fresh.length) return timing('skimPause');
    // Skim short loads quickly; leave long posts on screen longer, with bounded waits.
    const base = settings.readingBase + state.words * settings.readingPerWord + (state.longest > 500 ? settings.longPostBonus : 0);
    const jitter = settings.readingJitter / 100;
    return Math.min(settings.readingCap, random(Math.round(base * (1-jitter)), Math.round(base * (1+jitter))));
  }

  async function readVisible(name) {
    if (!canContinue() || !isOpen(name)) return null;
    const snapshot = await captureCurrent(name);
    if (!snapshot) return null;
    const state = readingState(snapshot);
    if (!(await pause(readingDelay(state))) || !isOpen(name)) return null;
    for (const row of state.fresh) readMemory.set(row.id, row.h);
    return { ...state, snapshot };
  }

  // WhatsApp opens a chat at its first unread message; read before scrolling onward.
  async function readDown(name, checkpoint = async () => {}) {
    if (!canContinue() || !isOpen(name)) return false;
    let pane = messagePane();
    let untilBreak = timing('breakEvery');
    let quietBottom = 0;
    for (let i = 0; i < MAX_STEPS; i++) {
      const state = await readVisible(name);
      if (!state) return false;
      await checkpoint(state.snapshot);
      let previousSnapshot = state.snapshot;
      if (!pane || !pane.isConnected) pane = messagePane();
      const atBottom = () => !pane || pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 4;
      if (atBottom()) {
        // A quiet bottom may still receive/render rows. Recheck before leaving the chat.
        if (!(await pause(timing('bottomPause'))) || !(await waitForMessages(name))) return false;
        pane = messagePane();
        const checked = await captureCurrent(name);
        if (!checked) return false;
        const more = readingState(checked);
        quietBottom = atBottom() && !more.fresh.length ? quietBottom + 1 : 0;
        if (quietBottom >= 3) return true;
        continue;
      }
      quietBottom = 0;
      // Already captured content gets a quicker burst; new/long posts get shorter bursts.
      const fresh = state.fresh.length > 0;
      const ticks = fresh ? (state.longest > 500 ? 1 : timing('newTicks')) : timing('knownTicks');
      for (let tick = 0; tick < ticks; tick++) {
        if (!canContinue() || !isOpen(name) || !pane.isConnected) return false;
        const distance = Math.min(timing(fresh ? 'newPixels' : 'knownPixels'), Math.max(1, pane.clientHeight * Math.min(40, Math.max(1, settings.wheelViewport ?? 15)) / 100));
        pane.scrollBy({ top: distance, behavior: 'instant' });
        if (!(await pause(timing('wheelPause')))) return false;
        // Stop the burst as soon as unseen content enters view, before it scrolls away.
        if (!(await waitForMessages(name))) return false;
        const checked = await captureCurrent(name);
        if (!checked) return false;
        if (!hasOverlap(previousSnapshot, checked)) throw new Error('Message rows changed without overlap; retrying from the last confirmed position');
        previousSnapshot = checked;
        if (readingState(checked).fresh.length || atBottom()) break;
      }
      // Each tick already waited for rendering and acknowledged capture.
      if (--untilBreak === 0) {
        if (!(await pause(timing('readingBreak')))) return false;
        untilBreak = timing('breakEvery');
      }
    }
    // Hitting the bound does not mean the entire conversation was read.
    return note(`reached the scroll limit (${MAX_STEPS} steps) before the newest message`);
  }

  function keyFor(chat) { return `${chat.kind}:${normName(chat.name)}`; }
  async function report(progress) {
    const response = await chrome.runtime.sendMessage({ type: 'AUTO_PROGRESS', progress });
    if (!response?.ok) throw new Error('Could not save reading progress');
  }

  async function seekStart(chat, state, backfill = dailyScan) {
    if (!backfill && !state.anchor && !state.resumeAnchor) return true;
    // Unread mode (2026-10-15, the user's rule: "start from the unread — last read 3:00, next time
    // read after 3:00", never scroll up through today first):
    //   1. WhatsApp's own "N unread messages" marker is on screen → read from it. Our visits mark the
    //      chat read, so the marker sits right after the last message we read.
    //   2. else the saved message, by its id (below), or
    //   3. by its TIME — the first loaded message at or before the last-read time is where reading
    //      starts. A group row's id can come out different on the next visit (a row WhatsApp renders
    //      without a data-id is hashed from its text and date), and an id that never matches used to
    //      send the reader up through the whole day before giving up.
    //   ⚠ The marker is trusted only when the message just above it is no newer than the last one
    //   read: someone reading the group on the phone moves the marker on, and starting there would
    //   skip what came in between (the user's rule: not one message missed). Then the time decides.
    const anchorAt = state.resumeAnchor ? state.resumeAnchorAt : state.anchorAt;
    const lastReadTime = anchorAt ? Date.parse(anchorAt) : NaN;
    if (!backfill) {
      const marker = cap()?.unreadMarker?.();
      const before = marker?.lastBeforeAt ? Date.parse(marker.lastBeforeAt) : NaN;
      if (marker?.el && (!Number.isFinite(lastReadTime) || (Number.isFinite(before) && before <= lastReadTime))) {
        const here = messagePane();
        if (here) {
          here.scrollBy({ top: marker.el.getBoundingClientRect().top - here.getBoundingClientRect().top - 20, behavior: 'instant' });
          if (!(await pause(timing('wheelPause'))) || !(await waitForMessages(chat.name))) return false;
        }
        state.startedFrom = 'unread';
        return true;
      }
    }
    // Find midnight for first daily visit; later visits find the saved message anchor.
    let pane = messagePane(), stuck = 0;
    const steps = backfill ? MAX_STEPS : Math.min(MAX_STEPS, ANCHOR_SEARCH_STEPS);
    for (let step = 0; step < steps; step++) {
      if (!canContinue() || !isOpen(chat.name)) return false;
      const snapshot = await captureCurrent(chat.name);
      if (!snapshot) return false;
      const anchor = state.resumeAnchor || state.anchor;
      const anchored = (state.boundaryKnown || !backfill) && anchor && snapshot?.entries?.some(row => row.id === anchor);
      if (anchored) {
        if (pane) {
          const anchorRow = cap()?.entryElement?.(anchor);
          if (anchorRow) {
            pane.scrollBy({ top: anchorRow.getBoundingClientRect().top - pane.getBoundingClientRect().top - 20, behavior: 'instant' });
            if (!(await pause(timing('wheelPause'))) || !(await waitForMessages(chat.name))) return false;
          }
          // No extra screen above the anchor (2026-10-14, the user's call): the next round goes
          // straight to the last message it read. The anchor being in this snapshot already
          // proves there is no gap between the two rounds.
        }
        return true;
      }
      if (!backfill && Number.isFinite(lastReadTime)) {
        const reached = (snapshot?.entries ?? []).filter(row => row.sentAt && Date.parse(row.sentAt) <= lastReadTime).at(-1);
        if (reached) {
          const row = cap()?.entryElement?.(reached.id);
          if (pane && row) {
            pane.scrollBy({ top: row.getBoundingClientRect().top - pane.getBoundingClientRect().top - 20, behavior: 'instant' });
            if (!(await pause(timing('wheelPause'))) || !(await waitForMessages(chat.name))) return false;
          }
          state.startedFrom = 'time';
          return true;
        }
      }
      if (backfill && snapshot?.olderLoaded) {
        // Older rows may remain in the DOM above the current unread position.
        // Move to the first loaded today row rather than assuming it is already in view.
        const firstToday = cap()?.todayStart?.();
        if (pane && firstToday) {
          pane.scrollBy({ top: firstToday.getBoundingClientRect().top - pane.getBoundingClientRect().top - 20, behavior: 'instant' });
          if (!(await pause(timing('wheelPause'))) || !(await waitForMessages(chat.name))) return false;
        }
        state.boundaryKnown = true; return true;
      }
      if (!pane || !pane.isConnected) pane = messagePane();
      if (!backfill && (!pane || pane.scrollTop <= 4)) return anchorLost(state);
      // At the actual beginning, confirm the pane stays at its top after loading.
      if (!pane || pane.scrollTop <= 4) {
        if (!(await pause(timing('bottomPause'))) || !(await waitForMessages(chat.name))) return false;
        const next = messagePane();
        if ((!next || next.scrollTop <= 4) && ++stuck >= 3) {
          const checked = await captureCurrent(chat.name);
          if (!checked) return false;
          if (checked?.unknownDate || checked?.unknownTime) return false;
          state.boundaryKnown = true;
          return true;
        }
        pane = next;
      } else {
        stuck = 0;
        pane.scrollBy({ top: -Math.max(40, pane.clientHeight * 0.4), behavior: 'instant' });
        if (!(await pause(timing('wheelPause'))) || !(await waitForMessages(chat.name))) return false;
        const moved = await captureCurrent(chat.name);
        if (!moved) return false;
        if (!hasOverlap(snapshot, moved)) return note('messages jumped while scrolling up to the last-read message');
      }
    }
    // Midnight mode: an unseen saved anchor cannot establish gap-free coverage. Unread mode: give it up.
    return backfill ? false : anchorLost(state);
  }

  // Unread / new only (2026-10-14): a saved message that is no longer within reach is given up,
  // not failed. Before this, a group whose saved message had scrolled out of WhatsApp's loaded
  // history (a busy group read at 9 am, opened again at 2 pm) failed EVERY round — a failed visit
  // never moves the saved message, so it stayed out of reach for good. The messages between the
  // old saved message and the oldest loaded one are skipped; the coverage line says so.
  const ANCHOR_SEARCH_STEPS = 25;
  function anchorLost(state) {
    delete state.anchor; delete state.resumeAnchor; delete state.anchorAt; delete state.resumeAnchorAt;
    state.anchorLost = true;
    return true; // read down from here — the oldest loaded message within reach
  }

  async function round(chats) {
    const at = new Date().toISOString();
    if (running) return { at, skipped: 'a round is already running' };
    if (!cap()?.alive?.()) return { at, error: 'reload the WhatsApp tab' };
    if (pageHidden()) return { at, error: HIDDEN_MESSAGE }; // no group is touched, so none is marked failed
    cancelled = false;
    operationDeadline = Infinity;
    running = true;
    const read = [], missing = [];
    let hiddenStop = false;
    let progress;
    try {
      const stored = await chrome.storage.local.get({ queue: {}, sent: {}, readerSettings: {}, readerProgress: null, dailyScan: true, chats: [], channelListOnly: true, channelSelection: [] });
      channelListOnly = stored.channelListOnly !== false;
      chats = rules.selectedChats(stored);
      if (!chats.length) throw new Error(channelListOnly ? `Select 1–${rules.maxSelected} groups or channels in Settings for Search OFF mode` : 'Add groups / channels in Settings');
      settings = rules.sanitize(stored.readerSettings);
      dailyScan = false; // unread / new messages only — never backfill from midnight
      OPEN_WAIT_MS = settings.openWait; MAX_STEPS = settings.maxSteps;
      readMemory = new Map(Object.entries({ ...stored.sent, ...stored.queue }).map(([id, row]) => [id, row.h]));
      const day = rules.day(), keys = chats.map(keyFor), byKey = new Map(chats.map(chat => [keyFor(chat), chat]));
      progress = stored.readerProgress?.day === day && stored.readerProgress.captureSchema === 2
        ? stored.readerProgress : { day, captureSchema: 2, items: {}, pending: [], pass: 0 };
      if (stored.readerProgress?.captureSchema === 2 && stored.readerProgress?.day !== day && !dailyScan) {
        for (const [key, item] of Object.entries(stored.readerProgress?.items ?? {})) {
          if (item.anchor) progress.items[key] = { name: item.name, kind: item.kind, anchor: item.anchor, anchorAt: item.anchorAt, status: 'pending' };
        }
      }
      for (const key of Object.keys(progress.items)) if (!byKey.has(key)) delete progress.items[key];
      progress.pending = (progress.pending ?? []).filter(key => byKey.has(key));
      for (const chat of chats) {
        const key = keyFor(chat);
        if (!progress.items[key]) { progress.items[key] = { name: chat.name, kind: chat.kind, status: 'pending' }; if (!progress.pending.includes(key)) progress.pending.push(key); }
      }
      if (!progress.pending.length) {
        progress.pending = [...keys]; progress.pass++;
        for (const key of keys) { progress.items[key].status = 'pending'; progress.items[key].attempts = 0; }
      }
      progress.total = keys.length; progress.running = true; progress.current = null;
      await report(progress);
      let visits = 0;
      while (progress.pending.length) {
        operationDeadline = Infinity;
        if (!alive() || cancelled) break;
        if (rules.day() !== day) break; // the next scheduled round starts the new day
        if (visits++ && !(await pause(Math.random()*100 < settings.longSwitchChance ? timing('longSwitch') : timing('switchPause')))) break;
        const key = progress.pending[0], chat = byKey.get(key), state = progress.items[key];
        progress.current = chat.name; state.status = 'reading'; state.attempts = (state.attempts ?? 0) + 1;
        await report(progress);
        let error = null;
        const backfillEnabled = dailyScan;
        cap()?.beginVisit?.();
        failReason = null;
        try {
          operationDeadline = Date.now() + settings.searchBudget;
          if (!(await openChat(chat))) throw new Error('Search/open timed out or full-name match not found');
          operationDeadline = Date.now() + settings.visitBudget;
          if (!(await waitForMessages(chat.name, true))) throw new Error('Messages did not finish loading');
          delete state.startedFrom;
          if (!(await seekStart(chat, state, backfillEnabled))) throw new Error('Today boundary or saved message could not be confirmed within the visit limit');
          if (!(await refreshCapturedMemory())) throw new Error('Upward captures were not safely queued; retry required');
          cap()?.beginRead?.();
          const checkpoint = async snapshot => {
            // Only advance through acknowledged, gap-free text; an unresolved row blocks advancement.
            if (!snapshot || snapshot.unresolved || snapshot.unknownDate || snapshot.unknownTime) return;
            const last = snapshot.entries?.filter(row => row.day === day && row.sentAt).at(-1);
            if (last && state.resumeAnchor !== last.id) { state.resumeAnchor = last.id; state.resumeAnchorAt = last.sentAt; await report(progress); }
          };
          if (!(await readDown(chat.name, checkpoint))) throw new Error('Reading incomplete; visit limit reached or conversation changed');
          const snapshot = cap()?.scan?.();
          if (snapshot?.unresolved || snapshot?.unknownDate || snapshot?.unknownTime) throw new Error('Some message dates/times are unknown; not marked complete');
          if (!(await cap()?.drain?.())) throw new Error('Capture queue acknowledgement failed');
          if (rules.day() !== day) throw new Error('Midnight passed; next round will start the new day');
          state.coverage = backfillEnabled && state.boundaryKnown ? 'today from midnight'
            : state.startedFrom === 'unread' ? 'from WhatsApp\'s unread marker'
            : state.startedFrom === 'time' ? 'from the last-read message time'
            : state.anchorLost ? 'saved message out of reach — read from the oldest loaded message' : 'current position / saved anchor';
          delete state.anchorLost; delete state.startedFrom;
          state.status = 'complete'; state.error = null; state.lastReadAt = new Date().toISOString();
          read.push(chat.name);
          await drainPdfs(chat.name);   // this group's new PDFs, while it is open (never throws)
          await drainAlbums(chat.name); // this group's new albums, every photo at full size (never throws)
        } catch (e) { error = failReason ? `${e.message} — ${failReason}` : e.message; }
        operationDeadline = Infinity;
        if (cancelled || !alive() || pageHidden()) {
          // Hidden mid-round: this group did not fail, the tab did — keep it pending and end the round.
          if (pageHidden() && !cancelled) hiddenStop = true;
          state.status = 'pending'; state.attempts = Math.max(0, state.attempts - 1); break;
        }
        const snapshot = isOpen(chat.name) ? cap()?.scan?.() : null;
        if (!error && (state.boundaryKnown || !backfillEnabled) && snapshot?.entries?.length && await cap()?.drain?.()) {
          const last = snapshot.entries.filter(row => row.day === day && row.sentAt).at(-1);
          if (last) { state.anchor = last.id; state.anchorAt = last.sentAt; }
          delete state.resumeAnchor; delete state.resumeAnchorAt;
        }
        progress.pending.shift();
        if (error) {
          state.error = error; state.status = state.attempts < 2 ? 'retry' : 'failed';
          if (state.attempts < 2) progress.pending.push(key); else missing.push(chat.name);
        }
        await report(progress);
      }
      return { at, read, missing, ...(cancelled ? { stopped: 'stopped by user' } : hiddenStop ? { error: HIDDEN_MESSAGE } : {}) };
    } catch (e) {
      return { at, read, missing, ...(cancelled ? { stopped: 'stopped by user' } : { error: e.message }) };
    } finally {
      operationDeadline = Infinity;
      if (progress) { progress.running = false; progress.current = null; try { await report(progress); } catch {} }
      running = false;
    }
  }

  // Sending a reply (sender.js) opens the chat exactly as a reading round does — and never while a
  // round runs, nor a round while a reply is being typed: one robot on the page at a time.
  // `fn` gets the same pause / timing / press helpers, so typing has the same human pacing.
  async function withChat(chat, fn) {
    if (running) return { status: 'BUSY', error: 'a reading round is running' };
    if (pageHidden()) return { status: 'BUSY', error: HIDDEN_MESSAGE };
    if (!cap()?.alive?.()) return { status: 'FAILED', error: 'reload the WhatsApp tab' };
    running = true; cancelled = false; failReason = null;
    try {
      const stored = await chrome.storage.local.get({ readerSettings: {}, channelListOnly: true });
      channelListOnly = stored.channelListOnly !== false;
      settings = rules.sanitize(stored.readerSettings);
      OPEN_WAIT_MS = settings.openWait;
      operationDeadline = Date.now() + settings.searchBudget;
      const opened = isOpen(chat.name) || await openChat(chat);
      if (!opened) return { status: 'FAILED', error: `could not open "${chat.name}"${failReason ? ` — ${failReason}` : ''}` };
      operationDeadline = Date.now() + 120000;
      return await fn({ pause, timing, press, waitFor, settings, isOpen: () => isOpen(chat.name), messagePane });
    } catch (e) {
      return { status: 'FAILED', error: failReason ? `${e.message} — ${failReason}` : e.message };
    } finally { operationDeadline = Infinity; running = false; }
  }
  // ── PDFs (2026-12-04, the user's call): content.js names each PDF of a listed chat; THIS file — the
  // one that clicks — downloads it the way a person does: open the PDF, press the viewer's Download,
  // close the viewer. The file lands in the PC's Downloads folder AND its bytes (read from the download's
  // blob URL, see sendPdf) go to the backend as media, so a backend on another machine gets it too.
  // Nothing is injected into WhatsApp's page.
  // Done once per PDF (kept PDF_MEMORY_DAYS), one at a time, only in the chat that is open, never over
  // a dialog someone has open. Inside a reading round it runs right after the group is read.
  const PDF_MEMORY_DAYS = 4;
  const PDF_QUOTED = '[data-testid*="quoted"], [aria-label^="Quoted"], blockquote';
  const pdfJobs = [];
  let pdfBusy = false;
  const pdfViewerOpen = () => !!document.querySelector('iframe[src*="pdf-viewer"]');
  async function pdfDownloaded() { return (await chrome.storage.local.get({ pdfDownloaded: {} })).pdfDownloaded ?? {}; }
  async function markPdfDownloaded(key) {
    const cutoff = Date.now() - PDF_MEMORY_DAYS * 864e5;
    const kept = Object.fromEntries(Object.entries(await pdfDownloaded()).filter(([, at]) => new Date(at).getTime() > cutoff));
    kept[key] = new Date().toISOString();
    await chrome.storage.local.set({ pdfDownloaded: kept });
  }
  function closePdfViewer() {
    const close = document.querySelector('[aria-label="Close"]');
    if (close) press(close);
  }
  async function downloadOnePdf(job) {
    const row = cap()?.findRow?.(job.id, null);
    const thumb = row && [...row.querySelectorAll('[data-testid="document-thumb"]')].find((t) => !t.closest(PDF_QUOTED) && (t.getAttribute('title') ?? '').includes(job.fileName));
    if (!thumb) return false;   // not on screen now — tried again on a later visit
    press(thumb);
    const dl = await waitFor(() => document.querySelector('[aria-label="Download"]'), 10000, 250);
    if (!dl) { closePdfViewer(); return false; }
    // Ask the background for the URL Chrome gets for this download BEFORE pressing, so it cannot be missed.
    const since = Date.now() - 200;
    const waiting = chrome.runtime.sendMessage({ type: 'PDF_WAIT', since, timeoutMs: 10000 }).catch(() => null);
    press(dl);
    const got = await waiting;
    // Read the bytes straight away: WhatsApp may revoke the blob URL soon after the download starts.
    if (got?.download?.url) await sendPdf(job, got.download.url);
    else console.warn('[ct-agent] PDF download URL not seen', job.fileName);
    await sleep(800);
    closePdfViewer();
    await waitFor(() => !pdfViewerOpen(), 3000, 250);
    return true;
  }
  const base64Of = (blob) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] ?? ''); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
  /** The downloaded PDF's bytes → background (MEDIA) → the backend's /media. Never throws. */
  async function sendPdf(job, url) {
    try {
      const blob = await fetch(url).then((r) => r.blob());
      if (!blob.size || blob.size > 8 * 1024 * 1024) { console.warn('[ct-agent] PDF size not accepted', job.fileName, blob.size); return; }
      const item = { messageId: job.id, chatName: job.chat, kind: 'document', mime: 'application/pdf', data: await base64Of(blob),
        fileName: job.fileName, sentAt: job.sentAt, index: 'pdf' };
      const r = await chrome.runtime.sendMessage({ type: 'MEDIA', item });
      if (!r?.ok) console.warn('[ct-agent] PDF not queued', job.fileName, r?.error);
      else if (r.skipped) console.warn('[ct-agent] PDF skipped', job.fileName, r.skipped);
    } catch (e) { console.warn('[ct-agent] PDF bytes could not be read', job.fileName, e?.message ?? e); }
  }
  /** Download the queued PDFs of `chatName` while it is open. Never throws. */
  async function drainPdfs(chatName) {
    if (pdfBusy) return;
    pdfBusy = true;
    // A visit's own time budget may be nearly spent by now: the downloads get a minute of their own.
    const deadline = operationDeadline;
    operationDeadline = Date.now() + 60000;
    try {
      const done = await pdfDownloaded();
      for (const job of [...pdfJobs]) {
        if (!alive() || pageHidden()) break;
        if (job.chat !== chatName) continue;
        if (done[job.key]) { pdfJobs.splice(pdfJobs.indexOf(job), 1); continue; }
        if (pdfViewerOpen() || document.querySelector('[role="dialog"]')) break;
        let ok = false;
        try { ok = await downloadOnePdf(job); } catch (e) { console.warn('[ct-agent] PDF download failed', job.fileName, e?.message ?? e); }
        if (ok) { await markPdfDownloaded(job.key); pdfJobs.splice(pdfJobs.indexOf(job), 1); }
        else if (++job.tries >= 3) pdfJobs.splice(pdfJobs.indexOf(job), 1);
        await sleep(1500 + Math.random() * 1500);   // a person does not open PDFs back to back
      }
    } finally { pdfBusy = false; operationDeadline = deadline; }
  }
  function queuePdf(job) {
    if (!job?.id || !job?.fileName || !job?.chat) return;
    const key = `${job.id}|${job.fileName}`;
    if (!pdfJobs.some((j) => j.key === key)) pdfJobs.push({ ...job, key, tries: 0 });
    // Outside a reading round: download now if that chat is the one open; inside a round the round does it.
    if (!running) setTimeout(() => { if (!running && cap()?.chatName?.() === job.chat) drainPdfs(job.chat); }, 1000);
  }

  // ── ALBUMS (2026-12-11, Vellu's album of 11 at 15:40 IST: only the 4 tiles WhatsApp drew were taken, two
  // of them as blurred previews, and the invoices behind "+7" never reached the backend). content.js names
  // each album; THIS file opens it the way a person does — press the first tile, read the photo the viewer
  // shows, step to the next, close — and sends every photo at full size. The backend drops a photo it
  // already has (same bytes), so the tiles taken earlier are not doubled. Done once per album (kept
  // PDF_MEMORY_DAYS), one at a time, only in the chat that is open, never over a dialog someone has open.
  const albumJobs = [];
  let albumBusy = false;
  const ALBUM_MAX = 30;
  async function albumsRead() { return (await chrome.storage.local.get({ albumRead: {} })).albumRead ?? {}; }
  async function markAlbumRead(key) {
    const cutoff = Date.now() - PDF_MEMORY_DAYS * 864e5;
    const kept = Object.fromEntries(Object.entries(await albumsRead()).filter(([, at]) => new Date(at).getTime() > cutoff));
    kept[key] = new Date().toISOString();
    await chrome.storage.local.set({ albumRead: kept });
  }
  // The photo the viewer shows: the biggest loaded blob image outside the chat pane.
  function viewerImage() {
    let best = null;
    for (const i of document.querySelectorAll('img[src^="blob:"]')) {
      if (i.closest('#main') || !i.complete || !i.naturalWidth || !visible(i)) continue;
      if (!best || i.naturalWidth * i.naturalHeight > best.naturalWidth * best.naturalHeight) best = i;
    }
    return best;
  }
  // Buttons only, never the keyboard (this file never types into WhatsApp): no Next button = the album ended.
  // Its label first; WhatsApp does not always label it, so then its icon (data-icon "chevron-right…").
  // 0.3.11 (2026-12-15): "forward" is NOT next — the viewer's Forward button forwards the MESSAGE to another chat;
  // 0.3.10 pressed it (its forward dialog opened, nothing was sent). The viewer's own buttons are never pressed.
  const NEVER_PRESS = /forward|reply|star|pin|react|download|delete|go to message|share|report|block|more options|zoom/i;
  const nextLabel = (v) => /^(next|go to next|next (photo|image|media|item))\b/i.test(String(v ?? '').trim());
  const nextIcon = (v) => /^(chevron[-_ ]?right|arrow[-_ ]?right|right|next|media[-_ ]?next|ic[-_ ]?chevron[-_ ]?right)/i.test(String(v ?? '')) && !/forward/i.test(String(v ?? ''));
  function findViewerNext() {
    const outside = (e) => !e.closest('#main') && visible(e);
    const safe = (e) => !!e && !NEVER_PRESS.test(e.getAttribute?.('aria-label') ?? '') && !NEVER_PRESS.test(e.getAttribute?.('title') ?? '');
    let btn = [...document.querySelectorAll('[aria-label], [title]')].find((e) => outside(e) && (nextLabel(e.getAttribute('aria-label')) || nextLabel(e.getAttribute('title'))));
    if (!btn) {
      const icon = [...document.querySelectorAll('[data-icon]')].find((e) => outside(e) && nextIcon(e.getAttribute('data-icon')));
      btn = icon?.closest('button, [role="button"]') ?? icon;
    }
    const holder = btn?.closest('button, [role="button"]');
    return btn && safe(btn) && (!holder || safe(holder)) ? btn : null;
  }
  // WhatsApp draws the viewer's arrows only while the pointer is over the photo: move it there (a mouse move, never a key).
  function hoverViewer() {
    const img = viewerImage();
    if (!img) return;
    const r = img.getBoundingClientRect();
    for (const [x, y] of [[r.right - 20, r.top + r.height / 2], [r.left + r.width / 2, r.top + r.height / 2]]) {
      for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove']) {
        const Ev = type.startsWith('pointer') ? PointerEvent : MouseEvent;
        (document.elementFromPoint(x, y) ?? img).dispatchEvent(new Ev(type, { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y }));
      }
    }
  }
  async function viewerNext() {
    let btn = findViewerNext();
    if (!btn) { hoverViewer(); await sleep(400); btn = findViewerNext(); }
    if (!btn) return false;
    press(btn);
    return true;
  }
  // A sketch of the viewer when stepping stops (sent to the backend, kept on the command): every visible control and
  // image outside the chat — tag, role, label, title, icon, test id, place on screen — so the next version presses the right one.
  function viewerSketch() {
    const outside = (e) => !e.closest('#main') && visible(e);
    const seen = new Set(), rows = [];
    for (const e of document.querySelectorAll('button, [role="button"], [aria-label], [title], [data-icon], [data-testid], img, [tabindex]')) {
      if (!outside(e) || seen.has(e)) continue;
      seen.add(e);
      const r = e.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      const a = (n) => { const v = e.getAttribute(n); return v ? `${n.replace('data-', '').replace('aria-', '')}=${v.slice(0, 40)}` : null; };
      const src = e.tagName === 'IMG' ? `src=${(e.getAttribute('src') ?? '').split(':')[0]} ${e.naturalWidth}x${e.naturalHeight}` : null;
      rows.push({ y: Math.round(r.top), x: Math.round(r.left), t: [e.tagName.toLowerCase(), a('role'), a('aria-label'), a('title'), a('data-icon'), a('data-testid'), a('tabindex'), src,
        `@${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`].filter(Boolean).join(' ') });
    }
    rows.sort((p, q) => p.y - q.y || p.x - q.x);
    return `viewport ${innerWidth}x${innerHeight} · ${rows.length} items\n${rows.slice(0, 120).map((r) => r.t).join('\n')}`;
  }
  let lastAlbumSketch = null;
  // What the viewer shows, for the report when an album stops short: the labels and icons a person could press.
  function viewerControls() {
    const outside = (e) => !e.closest('#main') && visible(e);
    const labels = [...new Set([...document.querySelectorAll('[aria-label]')].filter(outside).map((e) => e.getAttribute('aria-label')).filter(Boolean))].slice(0, 15);
    const icons = [...new Set([...document.querySelectorAll('[data-icon]')].filter(outside).map((e) => e.getAttribute('data-icon')).filter(Boolean))].slice(0, 15);
    const blobs = [...document.querySelectorAll('img[src^="blob:"]')].filter(outside).length;
    return `labels: ${labels.join(' | ') || 'none'} · icons: ${icons.join(' | ') || 'none'} · photos on screen: ${blobs}`;
  }
  let lastAlbumNote = null;
  function closeViewer() {
    const close = [...document.querySelectorAll('[aria-label="Close"]')].find((e) => !e.closest('#main') && visible(e));
    if (close) press(close);
  }
  const blurredBlob = (blob, w, h) => w * h >= 200000 && blob.size > 0 && blob.size / (w * h) < 0.02;
  // The photo on screen at full size: a blurred preview is waited on (the viewer loads the real one), up to 10 s.
  async function viewerPhoto(prevSrc) {
    const end = Date.now() + 10000;
    let last = null;
    while (Date.now() < end && canContinue()) {
      const img = viewerImage();
      if (img && img.src !== prevSrc) {
        try {
          const blob = await fetch(img.src).then((r) => r.blob());
          last = { img, blob, src: img.src, w: img.naturalWidth, h: img.naturalHeight };
          if (blob.size && !blurredBlob(blob, last.w, last.h)) return last;
        } catch { /* the viewer moved on */ }
      }
      await sleep(400);
    }
    return last;   // only its preview came: sent anyway, the backend reports it
  }
  async function readOneAlbum(job) {
    const row = cap()?.findRow?.(job.id, null);
    const thumbs = row ? [...row.querySelectorAll('[data-testid="image-thumb"], [role="button"][aria-label="Open picture"]')]
      .filter((t) => !t.closest(PDF_QUOTED) && !t.parentElement?.closest('[data-testid="image-thumb"]')) : [];
    if (!thumbs.length) return null;   // not on screen now — tried again on a later visit
    press(thumbs[0]);
    if (!await waitFor(viewerImage, 10000, 250)) { closeViewer(); return null; }
    let prevSrc = null, sent = 0, shown = 0, stop = null;
    const want = Math.min(job.count, ALBUM_MAX);
    for (let k = 0; k < want; k++) {
      if (k > 0) { if (!await viewerNext()) { stop = `no next button after photo ${k}`; lastAlbumSketch = viewerSketch(); break; } await sleep(600); }
      const photo = await viewerPhoto(prevSrc);
      if (!photo) { stop = `photo ${k + 1} did not appear`; lastAlbumSketch = viewerSketch(); break; }   // no next photo: the album ended
      shown++;
      prevSrc = photo.src;
      try {
        const item = { messageId: job.id, chatName: job.chat, kind: 'image', mime: photo.blob.type || 'image/jpeg', data: await base64Of(photo.blob),
          sentAt: job.sentAt, width: photo.w, height: photo.h, index: `album-${k}` };
        const r = await chrome.runtime.sendMessage({ type: 'MEDIA', item });
        if (r?.ok) sent++; else console.warn('[ct-agent] album photo not queued', k, r?.error);
      } catch (e) { console.warn('[ct-agent] album photo not sent', k, e?.message ?? e); }
    }
    lastAlbumNote = `showed ${shown} of ${want}, sent ${sent}${stop ? ` — stopped: ${stop} (${viewerControls()})` : ''}`;
    await sleep(500);
    closeViewer();
    await waitFor(() => !viewerImage(), 3000, 250);
    return sent;
  }
  /** Read the queued albums of `chatName` while it is open. Never throws. */
  async function drainAlbums(chatName) {
    if (albumBusy || pdfBusy) return;
    albumBusy = true;
    const deadline = operationDeadline;
    operationDeadline = Date.now() + 90000;
    try {
      const done = await albumsRead();
      for (const job of [...albumJobs]) {
        if (!alive() || pageHidden()) break;
        if (job.chat !== chatName) continue;
        if (done[job.key]) { albumJobs.splice(albumJobs.indexOf(job), 1); continue; }
        if (pdfViewerOpen() || viewerImage() || document.querySelector('[role="dialog"]')) break;
        let sent = null;
        try { sent = await readOneAlbum(job); } catch (e) { console.warn('[ct-agent] album read failed', job.id, e?.message ?? e); }
        if (sent) { await markAlbumRead(job.key); albumJobs.splice(albumJobs.indexOf(job), 1); }
        else if (++job.tries >= 3) albumJobs.splice(albumJobs.indexOf(job), 1);
        await sleep(1500 + Math.random() * 1500);
      }
    } finally { albumBusy = false; operationDeadline = deadline; }
  }
  function queueAlbum(job) {
    if (!job?.id || !job?.chat || !(job.count >= 2)) return;
    const key = `${job.id}|album`;
    const had = albumJobs.find((j) => j.key === key);
    if (had) { had.count = Math.max(had.count, job.count); return; }
    albumJobs.push({ ...job, key, tries: 0 });
    if (!running) setTimeout(() => { if (!running && cap()?.chatName?.() === job.chat) drainAlbums(job.chat); }, 2500);
  }

  // sender.js (fetch_photos, 2026-12-11): the backend saw a message's photos arrive short or blurred and
  // asks for them again. Called inside withChat, with the message already on screen. Never throws.
  async function readAlbum(job) {
    if (albumBusy || pdfBusy) return { sent: null, why: 'another photo or PDF read is running' };
    albumBusy = true;
    try {
      lastAlbumNote = null; lastAlbumSketch = null;
      const sent = await readOneAlbum({ ...job, count: Math.max(1, Number(job.count) || 1) });
      if (sent) await markAlbumRead(`${job.id}|album`);
      return { sent, note: lastAlbumNote, diag: lastAlbumSketch, why: sent == null ? 'the message has no photo to open' : sent ? null : `the photos did not open${lastAlbumNote ? ` (${lastAlbumNote})` : ''}` };
    } catch (e) { return { sent: null, why: e?.message ?? String(e) }; }
    finally { albumBusy = false; }
  }

  window.__emtWaAuto = { alive, withChat, isRunning: () => running, queuePdf, queueAlbum, readAlbum };

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && running && (changes.chats || changes.channelListOnly || changes.channelSelection)) cancelled = true;
    if (area === 'local' && changes.readerSettings) {
      settings = rules.sanitize(changes.readerSettings.newValue);
      OPEN_WAIT_MS = settings.openWait; MAX_STEPS = settings.maxSteps;
    }
    if (area === 'local' && running && (changes.auto?.newValue === false || changes.capture?.newValue === false)) cancelled = true;
  });

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type === 'STOP_AUTO') {
      cancelled = true;
      reply({ stopped: true });
      return false;
    }
    if (msg?.type !== 'AUTO_ROUND') return false;
    reply({ started: !running });
    round(msg.chats ?? []).then((result) => {
      try { chrome.runtime.sendMessage({ type: 'AUTO_DONE', result }).catch(() => {}); } catch { /* extension reloaded */ }
    });
    return false;
  });
})();
