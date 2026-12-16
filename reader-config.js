// Shared pure settings/date rules, usable in content scripts, worker, and Settings.
(() => {
  const fields = {
    typing: ['Typing per character', 'ms', [60,160]], wordPause: ['Pause between words', 'ms', [180,350]],
    typoPause: ['Pause before correcting a typo', 'ms', [120,260]], correctionPause: ['Pause after backspace', 'ms', [70,140]],
    typoChance: ['Searches with an English typo', '%', 5], wordPauseChance: ['Words with an extra pause', '%', 12],
    navigation: ['Wait after tab click', 'ms', [250,650]], clearing: ['Wait after clearing search', 'ms', 300],
    switchPause: ['Pause between groups', 'ms', [1000,3000]], longSwitch: ['Occasional longer group pause', 'ms', [4000,6000]],
    longSwitchChance: ['Group changes with longer pause', '%', 15],
    searchResultWait: ['Wait for each search query', 'ms', 1200], finalSearchWait: ['Wait for final query', 'ms', 3000],
    sidebarSteps: ['Maximum sidebar scroll steps to find a channel', 'steps', 20],
    sidebarPause: ['Wait after sidebar scroll', 'ms', 450],
    searchBudget: ['Total search/open budget per group', 'ms', 30000], openWait: ['Wait for chat/tab to open', 'ms', 6000],
    renderWait: ['Wait for messages to settle', 'ms', 1800], initialRenderWait: ['Initial message-loading wait', 'ms', 3000],
    renderPoll: ['Message-loading check interval', 'ms', 150], searchPoll: ['Search-result check interval', 'ms', 200],
    skimPause: ['Pause on unchanged messages', 'ms', [120,280]], readingBase: ['Base pause on new content', 'ms', 400],
    readingPerWord: ['Extra reading time per word', 'ms', 14], longPostBonus: ['Extra pause on long posts', 'ms', 400],
    readingCap: ['Maximum reading pause', 'ms', 3600], readingJitter: ['Reading-time variation', '%', 20],
    wheelPause: ['Wait between wheel ticks', 'ms', [35,95]], newPixels: ['Wheel distance on new content', 'px', [35,85]],
    knownPixels: ['Wheel distance on captured content', 'px', [65,130]],
    wheelViewport: ['Maximum wheel step as part of viewport (1–40)', '%', 15],
    newTicks: ['Ticks per new-content burst', 'ticks', [1,3]], knownTicks: ['Ticks per captured-content burst', 'ticks', [3,6]],
    breakEvery: ['Bursts between reading breaks', 'bursts', [6,12]], readingBreak: ['Occasional reading break', 'ms', [600,1800]],
    bottomPause: ['Final wait at bottom', 'ms', [900,1500]], maxSteps: ['Maximum up/down bursts per visit', 'bursts', 600],
    visitBudget: ['Maximum reading time per group', 'ms', 180000],
  };
  const defaults = Object.fromEntries(Object.entries(fields).map(([key, spec]) => [key, spec[2]]));
  function sanitize(input = {}) {
    const result = {};
    for (const [key, [,unit, initial]] of Object.entries(fields)) {
      const low = key === 'wheelViewport' ? 1 : unit === '%' || unit === 'screens' ? 0 : unit === 'ms' ? (key === 'renderPoll' ? 50 : key.endsWith('Budget') || key.endsWith('Wait') ? 100 : 0) : 1;
      const high = key === 'wheelViewport' ? 40 : unit === '%' ? 100 : unit === 'ms' ? 600000 : 2000;
      const number = (v, fallback) => v === '' || v == null || !Number.isFinite(Number(v)) ? fallback : Math.min(high, Math.max(low, Math.round(Number(v))));
      if (Array.isArray(initial)) {
        const value = Array.isArray(input[key]) ? input[key] : initial;
        const min = number(value[0], initial[0]), max = number(value[1], initial[1]);
        result[key] = [Math.min(min,max), Math.max(min,max)];
      } else result[key] = number(input[key], initial);
    }
    return result;
  }
  function preset(name) {
    const factor = name === 'fast' ? 0.55 : name === 'relaxed' ? 1.6 : 1;
    const result = sanitize();
    for (const [key, [,unit]] of Object.entries(fields)) {
      if (unit === 'ms' && !/Budget|Wait|Poll/.test(key)) result[key] = Array.isArray(result[key]) ? result[key].map(v => Math.round(v * factor)) : Math.round(result[key] * factor);
    }
    if (name === 'superfast') Object.assign(result, {
      typing: [15,35], wordPauseChance: 0, typoChance: 0,
      navigation: [100,200], clearing: 100, switchPause: [150,350], longSwitchChance: 0,
      skimPause: [0,20], readingBase: 0, readingPerWord: 0, longPostBonus: 0, readingCap: 0,
      wheelPause: [10,25], newPixels: [180,320], knownPixels: [200,360], wheelViewport: 40,
      newTicks: [1,2], knownTicks: [2,4], readingBreak: [0,0], bottomPause: [300,500],
      renderPoll: 100, searchPoll: 100,
    });
    // Loading deadlines and visit budgets are never reduced for speed.
    return sanitize(result);
  }
  const scopeName = (name) => String(name ?? '').normalize('NFKC')
    .replace(/[\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  // How many groups + channels Search OFF mode reads, together. The ONE definition — Settings, the
  // popup, the background worker and the reader all read this (raised 10 → 20 on 2026-10-14, 20 → 40 on 2026-11-23).
  const maxSelected = 40;
  // What Search OFF mode can open without typing: a channel from the Channels list, a group from the
  // Chats list (groups added 2026-10-15). The storage key is still `channelSelection` — renaming it
  // would drop every saved selection.
  const SELECTABLE = new Set(['channel', 'group']);
  function selectedChats(state = {}) {
    const chats = Array.isArray(state.chats) ? state.chats : [];
    if (state.channelListOnly === false) return chats;
    const selected = Array.isArray(state.channelSelection) ? state.channelSelection : [];
    const names = [...new Set(selected.map(scopeName).filter(Boolean))].slice(0, maxSelected);
    return names.map(name => chats.find(chat => SELECTABLE.has(chat.kind) && scopeName(chat.name) === name)).filter(Boolean);
  }
  function day(now = Date.now()) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year:'numeric',month:'2-digit',day:'2-digit' }).formatToParts(new Date(now));
    const value = type => parts.find(p => p.type === type).value;
    return `${value('year')}-${value('month')}-${value('day')}`;
  }
  function dateLabel(value, order = null, now = Date.now()) {
    const text = String(value ?? '').trim().toLowerCase();
    if (['today','आज'].includes(text)) return day(now);
    if (['yesterday','कल','काल'].includes(text)) return day(now - 86400000);
    const m = text.match(/^(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{2,4})$/);
    if (m) {
      let [a,b,c] = m.slice(1).map(Number), y, month, d;
      if (m[1].length === 4) [y,month,d] = [a,b,c];
      else {
        y = c < 100 ? c + 2000 : c;
        if (order === 'DMY' || a > 12) [d,month] = [a,b];
        else if (order === 'MDY' || b > 12) [month,d] = [a,b];
        else if (a === b) [month,d] = [a,b]; else return null;
      }
      const iso = `${y}-${String(month).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
      const dt = new Date(`${iso}T00:00:00+05:30`);
      return !Number.isNaN(dt.getTime()) && day(dt) === iso ? iso : null;
    }
    // Explicit English month names avoid guessing numeric date order.
    if (/^\d{1,2}\s+[a-z]+\s+\d{4}$|^[a-z]+\s+\d{1,2},?\s+\d{4}$/.test(text)) {
      const dt = new Date(text + ' 00:00:00 GMT+0530');
      return Number.isNaN(dt.getTime()) ? null : day(dt);
    }
    return null;
  }
  function stamped(date, rawTime) {
    const m = String(rawTime ?? '').match(/(?:^|\[|\s)(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]m)?/i);
    if (!date || !m) return null;
    let h = Number(m[1]), minute = Number(m[2]);
    if (minute > 59 || h > (m[3] ? 12 : 23) || (m[3] && h < 1)) return null;
    if (m[3]) h = h % 12 + (m[3].toLowerCase() === 'pm' ? 12 : 0);
    const stamp = new Date(`${date}T${String(h).padStart(2,'0')}:${m[2]}:00+05:30`);
    return Number.isNaN(stamp.getTime()) ? null : stamp.toISOString();
  }
  globalThis.__emtReaderRules = { fields, defaults, sanitize, preset, selectedChats, scopeName, day, dateLabel, stamped, maxSelected };
})();
