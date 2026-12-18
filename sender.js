// Types the agent's reply into a WhatsApp group and sends it — and puts a reaction (🆗) on a message.
// The ONLY file in this extension that touches the message box, the Send button or a reaction.
//
// background.js hands it one command at a time ({ chatName, text }) taken from the backend, and only
// while the "Replies" switch is on. It:
//   1. opens the group through autoread.js's withChat() — the same exact-name open a reading round
//      uses, never while a round is running (then it answers BUSY and the backend offers it again);
//   2. refuses if the message box already holds text — that is a person's unsent draft;
//   3. types the reply one letter at a time with the reader's typing pace, checks the box holds
//      exactly that text, then presses Send;
//   4. waits to SEE the message as an outgoing bubble in the chat.
// Answer: SENT, FAILED (nothing was sent) or UNCONFIRMED (Send was pressed but the bubble was not
// seen) — an UNCONFIRMED reply is never retried, it may already be in the chat.
//
// ⚠ WhatsApp does not allow automated use of WhatsApp Web; typing messages is riskier than reading.

(() => {
  if (window.__ctSender?.alive?.()) return;
  const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };
  window.__ctSender = { alive };

  // The SAME comparison as the backend's sameText: case, spaces and punctuation ignored.
  const key = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const boxText = (box) => String(box?.innerText ?? box?.textContent ?? '').replace(/ /g, ' ').trim();

  function composer() {
    const boxes = [...document.querySelectorAll('#main footer [contenteditable="true"]')];
    return boxes.find((b) => b.getAttribute('role') === 'textbox') ?? boxes[0] ?? null;
  }
  function sendButton() {
    const icon = document.querySelector('#main footer [data-icon="send"], #main footer [data-icon="wds-ic-send-filled"]');
    return icon?.closest('button, [role="button"]')
      ?? document.querySelector('#main footer button[aria-label="Send"], #main footer [role="button"][aria-label="Send"]');
  }
  // content.js decides what is ours (WhatsApp no longer marks it with one class) — one rule for
  // capture and for this check, so a reply counted as sent is also a reply capture calls ours.
  const outgoing = () => window.__emtWaCapture?.outgoingTexts?.() ?? [];

  function caretToEnd(box) {
    box.focus();
    const range = document.createRange();
    range.selectNodeContents(box);
    range.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }
  // Empties the box and CHECKS it is empty — a half-typed reply left in the box would go out with
  // the next thing a person types (seen live 2026-12-03: "WB 312-…" left behind).
  function clear(box) {
    for (let i = 0; i < 3 && boxText(composer() ?? box); i++) {
      const b = composer() ?? box;
      b.focus();
      const range = document.createRange();
      range.selectNodeContents(b);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.execCommand('delete', false);
    }
    return !boxText(composer() ?? box);
  }
  // Types one letter and checks it landed — WhatsApp can swallow the FIRST letter while it swaps
  // the empty box's placeholder for the editor (seen live 2026-12-03: "onnection booked…").
  async function typeLetter(letter, expectBefore, pause) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const box = composer();
      if (!box) return false;
      caretToEnd(box);
      document.execCommand('insertText', false, letter);
      if (key(boxText(composer())) !== key(expectBefore + letter) && key(letter)) {
        if (key(boxText(composer())) === key(expectBefore)) { await pause(120); continue; }   // swallowed — type it again
        return false;
      }
      return true;
    }
    return false;
  }

  async function sendReply(command) {
    const auto = window.__emtWaAuto;
    if (!auto?.withChat) return { status: 'FAILED', error: 'reload the WhatsApp tab (auto-read not loaded)' };
    return auto.withChat({ name: command.chatName, kind: 'group' }, async ({ pause, timing, press, waitFor, settings, isOpen }) => {
      const text = String(command.text ?? '').trim();
      if (!text || /\n/.test(text)) return { status: 'FAILED', error: 'empty or multi-line text' };
      const first = await waitFor(composer, 6000);
      if (!first) return { status: 'FAILED', error: 'message box not found — can this number write in the group?' };
      if (boxText(first)) return { status: 'FAILED', error: 'the message box already has text — a person\'s draft is never touched' };
      if (!(await pause(timing('navigation')))) return { status: 'FAILED', error: 'stopped before typing' };

      // Letter by letter, Hindi/Marathi vowel signs and emoji kept whole.
      const letters = typeof Intl.Segmenter === 'function'
        ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].map((p) => p.segment)
        : Array.from(text);
      let typed = '';
      for (const letter of letters) {
        const box = composer();
        if (!box || !isOpen()) return { status: 'FAILED', error: 'the chat changed while typing' };
        if (!(await typeLetter(letter, typed, pause))) { const ok = clear(box); return { status: 'FAILED', error: `a letter did not land in the message box${ok ? ' — cleared' : ' — and the box could NOT be cleared, check it'}` }; }
        typed += letter;
        if (!(await pause(timing('typing')))) { clear(box); return { status: 'FAILED', error: 'stopped while typing — the text was cleared' }; }
        if (letter === ' ' && Math.random() * 100 < settings.wordPauseChance && !(await pause(timing('wordPause')))) { clear(box); return { status: 'FAILED', error: 'stopped while typing — the text was cleared' }; }
      }
      const box = composer();
      if (key(boxText(box)) !== key(text)) { const ok = box ? clear(box) : true; return { status: 'FAILED', error: `the typed text did not match — nothing sent${ok ? ', box cleared' : ', and the box could NOT be cleared, check it'}` }; }
      if (!(await pause(timing('navigation')))) { clear(box); return { status: 'FAILED', error: 'stopped before sending — the text was cleared' }; }

      const already = outgoing().filter((t) => key(t) === key(text)).length;
      const button = await waitFor(sendButton, 3000);
      if (!button) { clear(box); return { status: 'FAILED', error: 'Send button not found — the text was cleared' }; }
      press(button);
      // Seen = one more outgoing bubble with this text than before, and the box emptied.
      const seen = await waitFor(() => outgoing().filter((t) => key(t) === key(text)).length > already && !boxText(composer()), 12000, 250);
      return seen ? { status: 'SENT' } : { status: 'UNCONFIRMED', error: 'Send was pressed but the message was not seen in the chat' };
    });
  }

  // ── REACT: put one emoji (🆗) on one message, the way a person does it ──
  //   hover the message → its React button → "+" (more reactions) → search "ok" → 🆗 → check it shows.
  // WhatsApp's markup is not stable, so every step tries several selectors, and a step that finds
  // nothing answers FAILED naming the step plus the labels / icons it DID see (never message text),
  // so the selector can be fixed from one report. Esc closes whatever was left open.
  const EMOJI_SEARCH = { '🆗': 'ok', '👍': 'thumbs up', '✅': 'check' };
  const QUICK_LABELS = { '👍': ['thumbs up', 'like'], '🙏': ['folded hands', 'thank'] };   // names the tray may use for its quick reactions
  const shown = (el) => !!el && el.isConnected && el.getClientRects().length > 0;
  const mouse = (el, types) => {
    const r = el.getBoundingClientRect(), at = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    for (const t of types) el.dispatchEvent(new (t.startsWith('pointer') ? PointerEvent : MouseEvent)(t, { bubbles: !/enter|leave/.test(t), cancelable: true, view: window, ...at }));
  };
  const hover = (el) => mouse(el, ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'mousemove']);
  const unhover = (el) => mouse(el, ['pointerout', 'pointerleave', 'mouseout', 'mouseleave']);
  const esc = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
  const clickable = (el) => el?.closest('button, [role="button"], [role="menuitem"], [role="option"], [tabindex]') ?? el;
  const labelsNear = (root) => [...new Set([...(root ?? document).querySelectorAll('[data-icon], [aria-label]')]
    .map((el) => el.getAttribute('data-icon') ? `icon:${el.getAttribute('data-icon')}` : `label:${el.getAttribute('aria-label')}`)
    .filter((x) => x.length < 40))].slice(0, 25).join(', ');
  // The STRUCTURE of some elements (never their text): tag, role, label, icon, testid, emoji alt.
  const shapeOf = (nodes) => {
    const seen = new Set();
    for (const n of nodes) for (const el of [n, ...n.querySelectorAll('*')]) {
      const a = (k) => el.getAttribute?.(k);
      const bits = [el.tagName.toLowerCase(), a('role') && `role=${a('role')}`, a('aria-label') && `aria=${a('aria-label').slice(0, 30)}`, a('data-icon') && `icon=${a('data-icon')}`,
        a('data-testid') && `testid=${a('data-testid')}`, a('data-emoji') && `emoji=${a('data-emoji')}`, el.tagName === 'IMG' && a('alt') && `alt=${a('alt').slice(0, 4)}`, a('title') && `title=${a('title').slice(0, 20)}`].filter(Boolean);
      if (bits.length > 1) seen.add(bits.join(' '));
      if (seen.size >= 30) break;
    }
    return [...seen].join(' | ') || '(nothing labelled)';
  };
  const findIn = (root, sels, test = () => true) => { for (const sel of sels) { const hit = [...root.querySelectorAll(sel)].find((el) => shown(el) && test(el)); if (hit) return hit; } return null; };
  const hasReaction = (row, emoji) => [...row.querySelectorAll('img[alt], [data-emoji], span')].some((el) => el.getAttribute?.('alt') === emoji || el.getAttribute?.('data-emoji') === emoji || (el.childElementCount === 0 && el.textContent?.trim() === emoji));

  async function react(command) {
    const auto = window.__emtWaAuto, cap = window.__emtWaCapture;
    if (!auto?.withChat || !cap?.findRow) return { status: 'FAILED', error: 'reload the WhatsApp tab (extension parts not loaded)' };
    const emoji = String(command.text ?? '').trim();
    if (!EMOJI_SEARCH[emoji]) return { status: 'FAILED', error: `unsupported reaction ${emoji}` };
    return auto.withChat({ name: command.chatName, kind: 'group' }, async (helpers) => {
      const { waitFor, messagePane } = helpers;
      const locate = () => cap.findRow(command.target?.messageId, command.target?.text);
      let row = await waitFor(locate, 3000);
      let scrolled = false;
      if (!row) {
        // A chat opens at its unread line: a fresh message can be BELOW what is loaded — look there before going up.
        scrolled = true;
        row = await findNewerRow(locate, helpers);
      }
      if (!row) {
        // Not on screen: an older message (a memo booked hours after its AWB was posted) — scroll up to it.
        const found = await findOlderRow(command.target, helpers);
        if (!found.row) {
          backToNewest(messagePane);
          return { status: 'FAILED', error: `step 1: the message to react to was not found — ${found.why}` };
        }
        row = found.row;
      }
      try { return await placeReaction(row, emoji, helpers, locate); }
      finally { if (scrolled) backToNewest(messagePane); }
    });
  }

  // ── FINDING an older message (2026-12-08). A 👍 for a memo booked hours after its AWB was posted
  // (the backend's recheck) failed "not in the open chat": WhatsApp keeps only the newest part of a
  // busy group loaded (CMM2627-6827, AWB posted 05:58, booked 11:18, 80+ messages in between).
  // So: scroll UP a screen at a time, letting WhatsApp load older messages, until the message is
  // found — or the loaded messages are already older than it (passed without a match), or the chat's
  // start is reached, or FIND_BUDGET_MS runs out. Afterwards the chat goes back to its newest message.
  const FIND_BUDGET_MS = 75000, FIND_MAX_STEPS = 120, PASSED_MARGIN_MS = 5 * 60000, LOAD_WAIT_MS = 4000, TOP_TRIES = 4;
  const hhmm = (t) => new Date(t + 5.5 * 3600000).toISOString().slice(11, 16);   // IST, for the report
  // What stands at the top of the loaded chat, for the report: the oldest time loaded, and WhatsApp's own line or button
  // about older messages (never a message's text).
  function topOfChat(messagePane) {
    const oldest = Date.parse(window.__emtWaCapture.oldestLoadedAt?.() ?? '');
    const line = [...(messagePane?.()?.querySelectorAll('button, [role="button"], span, div') ?? [])]
      .find((el) => !el.closest('[data-id], .message-in, .message-out') && !el.querySelector('[data-id]') && el.textContent.trim().length < 120 && /older messages|syncing|your phone/i.test(el.textContent));
    return [`oldest loaded ${Number.isFinite(oldest) ? hhmm(oldest) : 'unknown'}`, line && `WhatsApp shows "${line.textContent.trim().slice(0, 100)}"`].filter(Boolean).join('; ');
  }
  async function findOlderRow(target, { pause, timing, waitFor, messagePane, isOpen }) {
    const cap = window.__emtWaCapture;
    const look = () => cap.findRow(target?.messageId, target?.text);
    const targetAt = target?.sentAt ? Date.parse(target.sentAt) : NaN;
    const until = Date.now() + FIND_BUDGET_MS;
    let steps = 0;
    for (; steps < FIND_MAX_STEPS && Date.now() < until; steps++) {
      if (!isOpen()) return { row: null, steps, why: 'the chat changed while looking for it' };
      const pane = messagePane?.();
      if (!pane) return { row: null, steps, why: 'the chat has no scrollable message list' };
      const oldest = Date.parse(cap.oldestLoadedAt?.() ?? '');
      if (Number.isFinite(targetAt) && Number.isFinite(oldest) && oldest < targetAt - PASSED_MARGIN_MS) {
        return { row: null, steps, why: `scrolled up past ${hhmm(targetAt)} and it was not there` };
      }
      if (pane.scrollTop <= 4) {
        // At the top WhatsApp loads older messages. They can come with the list moved down, or above a view that stays at
        // the top, or slowly, or only when the top is reached AGAIN (0.3.13: after a refresh of the tab, the 👍 of
        // 18 December stopped here three times). So: look for any sign of them, and arrive at the top up to TOP_TRIES times.
        const firstId = () => messagePane?.()?.querySelector('[data-id]')?.getAttribute('data-id') ?? null;
        const before = firstId();
        let came = false;
        for (let n = 0; n < TOP_TRIES && !came && isOpen() && Date.now() < until; n++) {
          if (n) {
            const p = messagePane?.();
            if (!p) break;
            p.scrollTop = Math.round(p.clientHeight / 2);
            if (!(await pause(250))) return { row: null, steps, why: 'stopped' };
            if (firstId() === before) p.scrollTop = 0;
          }
          came = !!(await waitFor(() => look() || (messagePane?.()?.scrollTop ?? 0) > 4 || firstId() !== before, LOAD_WAIT_MS));
        }
        const row = look();
        if (row) return { row, steps: steps + 1 };
        if (!came) return { row: null, steps, why: `reached the start of the loaded chat after ${steps} screens (${topOfChat(messagePane)})` };
        continue;
      }
      pane.scrollBy({ top: -Math.max(200, pane.clientHeight * 0.8), behavior: 'instant' });
      if (!(await pause(timing('wheelPause')))) return { row: null, steps: steps + 1, why: 'stopped' };
      const row = await waitFor(look, 600);
      if (row) return { row, steps: steps + 1 };
    }
    return { row: null, steps, why: `searched ${steps} screens up (${Math.round(FIND_BUDGET_MS / 1000)} s)` };
  }
  // Go to the chat's newest message, letting WhatsApp load what is below: → the row, or null once the end is reached.
  async function findNewerRow(locate, { waitFor, messagePane, isOpen }) {
    for (let i = 0; i < 15 && isOpen(); i++) {
      const pane = messagePane?.();
      if (!pane) return null;
      pane.scrollTop = pane.scrollHeight;
      const height = pane.scrollHeight;
      await waitFor(() => locate() || (messagePane?.()?.scrollHeight ?? 0) > height, 1200);
      const row = locate();
      if (row) return row;
      if ((messagePane?.()?.scrollHeight ?? 0) <= height) return null;   // nothing more came: this is the end
    }
    return null;
  }
  // Leave the chat where a person expects it: at its newest message.
  function backToNewest(messagePane) {
    const pane = messagePane?.();
    if (pane) pane.scrollTop = pane.scrollHeight;
  }

  // ── The React button (0.3.12). It was looked for after ONE hover, and 8 of the 👍 of 11–18 December failed there, on
  // texts, photos and PDFs alike: WhatsApp redraws a message while its chat is still loading (the button then belongs to
  // the new copy, not to the one hovered) and shows nothing for a hover while the list is moving. So: wait until the
  // message stands still, hover the copy that is on the page NOW, and try again — nothing is pressed before the button
  // is there, so trying again can never put or take a reaction twice.
  const HOVER_TRIES = 4, HOVER_WAIT_MS = 2000, STILL_WAIT_MS = 2500;
  const REACT_BUTTON = ['[aria-label="React"]', '[aria-label^="React" i]', '[data-icon="react"]', '[data-icon*="react" i]', '[data-icon="emoji-react"]'];
  const areaOf = (row) => row.closest('[role="row"]') ?? row.parentElement ?? row;
  async function standsStill(live, waitFor) {
    let last = null, same = 0;
    await waitFor(() => {
      const row = live(), top = row?.getBoundingClientRect().top;
      same = row && last?.row === row && Math.abs(last.top - top) < 1 ? same + 1 : 0;
      last = { row, top };
      return same >= 2;
    }, STILL_WAIT_MS, 150);
  }

  async function placeReaction(first, emoji, { pause, timing, press, waitFor, isOpen }, locate) {
    let row = first;
    // the message as it is on the page now; the last copy seen while WhatsApp is swapping it
    const live = () => { const now = locate(); if (now) row = now; return row; };
    if (hasReaction(live(), emoji)) return { status: 'SENT', error: null };   // already there — never twice
    let reactBtn = null, tries = 0, copies = 1;
    while (!reactBtn && tries < HOVER_TRIES) {
      if (!isOpen()) return { status: 'FAILED', error: 'step 2: the chat changed before the React button came' };
      tries++;
      const before = row;
      live().scrollIntoView({ block: 'center' });
      await pause(timing('navigation'));
      await standsStill(live, waitFor);
      if (live() !== before) copies++;
      if (hasReaction(row, emoji)) return { status: 'SENT', error: null };
      const targets = [row, row.querySelector('[data-pre-plain-text]')?.parentElement].filter(Boolean);
      if (tries > 1) targets.forEach(unhover);   // a hover WhatsApp thinks it already has is no news to it
      targets.forEach(hover);
      reactBtn = await waitFor(() => findIn(areaOf(live()), REACT_BUTTON), HOVER_WAIT_MS);
    }
    if (!reactBtn) return { status: 'FAILED', error: `step 2: React button not found after ${tries} tries (message redrawn ${copies - 1} times) — near the message: ${labelsNear(areaOf(live()))}` };
    const sent = { status: 'SENT', error: tries > 1 ? `React button came on try ${tries}${copies > 1 ? ', the message was redrawn' : ''}` : null };   // the note says which of the two it was
    // Watch what the React press adds to the page — the tray's own markup is what a failure reports.
    const added = [];
    const obs = new MutationObserver((recs) => { for (const r of recs) for (const n of r.addedNodes) if (n.nodeType === 1) added.push(n); });
    obs.observe(document.body, { childList: true, subtree: true });
    press(clickable(reactBtn));
    await pause(timing('navigation'));
    // 👍 (and the other quick reactions) sit in the tray itself — pick it there, no "+" needed.
    const quickSels = [`img[alt="${emoji}"]`, `[data-emoji="${emoji}"]`, `[aria-label="${emoji}"]`, ...(QUICK_LABELS[emoji] ?? []).map((l) => `[aria-label*="${l}" i]`)];
    const quick = await waitFor(() => findIn(document, quickSels, (el) => !row.contains(el))
      ?? [...document.querySelectorAll('span, div')].find((el) => el.childElementCount === 0 && el.textContent?.trim() === emoji && shown(el) && !row.contains(el)), 3000);
    if (quick) {
      obs.disconnect();
      if (!isOpen()) return { status: 'FAILED', error: 'the chat changed before picking the emoji' };
      press(clickable(quick));
      const ok = await waitFor(() => hasReaction(live(), emoji), 6000, 250);
      if (!ok) esc();
      return ok ? sent : { status: 'UNCONFIRMED', error: `pressed ${emoji} in the tray but the reaction was not seen. Tray: ${shapeOf(added)}` };
    }
    const moreSels = ['[aria-label="More reactions" i]', '[aria-label*="more reaction" i]', '[aria-label="More" i]', '[aria-label*="add reaction" i]', '[aria-label*="more emoji" i]', '[data-icon="plus"]', '[data-icon*="plus" i]', '[data-icon*="add" i]', '[data-testid*="more" i]', '[data-testid*="plus" i]'];
    const more = await waitFor(() => findIn(document, moreSels, (el) => !row.contains(el) || !el.closest('[data-pre-plain-text]')), 4000);
    obs.disconnect();
    if (!more) { esc(); return { status: 'FAILED', error: `step 3: "+" not found. React press added ${added.length} nodes: ${shapeOf(added)}` }; }
    press(clickable(more));
    await pause(timing('navigation'));
    const search = await waitFor(() => findIn(document, ['input[placeholder*="Search" i]', '[role="textbox"][title*="Search" i]', '[contenteditable="true"][aria-label*="Search" i]', '[aria-label*="Search emoji" i]'], (el) => !el.closest('#main footer') && !el.closest('#side')), 4000);
    if (!search) { esc(); return { status: 'FAILED', error: `step 4: emoji search box not found — on screen: ${labelsNear(document.querySelector('[role="dialog"]') ?? document.body)}` }; }
    search.focus();
    const word = EMOJI_SEARCH[emoji];
    if (search.tagName === 'INPUT') {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, word);
      search.dispatchEvent(new Event('input', { bubbles: true }));
    } else document.execCommand('insertText', false, word);
    await pause(timing('typing'));
    const pick = await waitFor(() => findIn(document, [`img[alt="${emoji}"]`, `[data-emoji="${emoji}"]`, '[aria-label="OK button" i]', '[aria-label*="OK button" i]'], (el) => !row.contains(el)), 4000);
    if (!pick) { esc(); return { status: 'FAILED', error: `step 5: ${emoji} not offered after searching "${word}"` }; }
    if (!isOpen()) return { status: 'FAILED', error: 'the chat changed before picking the emoji' };
    press(clickable(pick));
    const done = await waitFor(() => hasReaction(live(), emoji), 6000, 250);
    if (!done) esc();
    return done ? sent : { status: 'UNCONFIRMED', error: 'picked the emoji but the reaction was not seen on the message' };
  }

  // ── FETCHING a message's photos again (fetch_photos, 2026-12-11). The backend saw an album arrive with
  // fewer photos than it holds, or only as blurred previews, and asks for them: open the chat, find the
  // message (scrolling up if it is older), open its photos one by one and send each at full size.
  // Nothing is typed into the chat.
  async function fetchPhotos(command) {
    const auto = window.__emtWaAuto, cap = window.__emtWaCapture;
    if (!auto?.withChat || !auto?.readAlbum || !cap?.findRow) return { status: 'FAILED', error: 'reload the WhatsApp tab (extension parts not loaded)' };
    const target = { messageId: command.target?.messageId, sentAt: command.target?.sentAt };
    if (!target.messageId) return { status: 'FAILED', error: 'no message to fetch photos from' };
    return auto.withChat({ name: command.chatName, kind: 'group' }, async (helpers) => {
      const { waitFor, messagePane } = helpers;
      let row = await waitFor(() => cap.findRow(target.messageId, null), 3000);
      let scrolled = false;
      if (!row) {
        const found = await findOlderRow(target, helpers);
        scrolled = found.steps > 0;
        if (!found.row) { if (scrolled) backToNewest(messagePane); return { status: 'FAILED', error: `the message was not found — ${found.why}` }; }
        row = found.row;
      }
      try {
        row.scrollIntoView({ block: 'center' });
        const r = await auto.readAlbum({ id: target.messageId, chat: command.chatName, sentAt: target.sentAt, count: command.target?.count });
        // SENT carries the note too (the backend keeps and logs it): how many it showed and sent, and why it stopped.
        return r.sent ? { status: 'SENT', error: r.note ?? null, diag: r.diag ?? null } : { status: 'FAILED', error: r.why ?? 'no photo was sent', diag: r.diag ?? null };
      } finally { if (scrolled) backToNewest(messagePane); }
    });
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type !== 'SEND_COMMAND') return false;
    const type = msg.command?.type ?? 'send';
    // Only 'send' is ever typed. A command type this version does not know is refused, never typed.
    const run = type === 'react' ? react(msg.command) : type === 'fetch_photos' ? fetchPhotos(msg.command) : type === 'send' ? sendReply(msg.command)
      : Promise.resolve({ status: 'FAILED', error: `this extension does not handle "${type}" commands` });
    run.then(reply, (e) => reply({ status: 'FAILED', error: e?.message ?? String(e) }));
    return true;   // answered asynchronously
  });

  // Ask the background for work every 10 s — only while Replies is on and this tab is visible
  // (Chrome pauses a hidden tab, and a reply typed there would never be seen).
  const timer = setInterval(async () => {
    if (!alive()) { clearInterval(timer); return; }
    if (document.visibilityState !== 'visible') return;
    try {
      const { replyEnabled } = await chrome.storage.local.get({ replyEnabled: false });
      if (replyEnabled) chrome.runtime.sendMessage({ type: 'POLL_COMMANDS' }).catch(() => {});
    } catch { /* extension reloaded */ }
  }, 10000);
})();
