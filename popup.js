import './reader-config.js';
const readerRules = globalThis.__emtReaderRules;
import { BACKENDS, DEFAULT_BACKEND, isTodayRow } from './lib/capture.js';
import { roundSummary } from './lib/chats.js';

const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);
const say = (t, bad = false) => { $('msg').textContent = t ?? ''; $('msg').style.color = bad ? '#dc2626' : ''; };
const fmt = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—');

for (const [k, b] of Object.entries(BACKENDS)) $('backend').add(new Option(b.label, k));

async function render() {
  const s = await chrome.storage.local.get({ replyEnabled: false, replyLast: null, backend: DEFAULT_BACKEND, auth: null, capture: false, queue: {}, status: {}, chats: [], auto: false, readerProgress: null, channelListOnly: true, channelSelection: [] });
  $('backend').value = s.backend;
  $('login').hidden = !!s.auth?.key;
  $('main').hidden = !s.auth?.key;
  $('who').textContent = s.auth ? `Agent: ${s.auth.agentName}` : '';
  $('capture').checked = !!s.capture;
  $('replies').checked = !!s.replyEnabled;
  const rl = s.replyLast;
  $('lastReply').textContent = rl ? `${fmt(rl.at)} · ${rl.status}` : '—';
  $('lastReply').title = rl ? `${rl.chat}${rl.error ? ` — ${rl.error}` : ''}` : '';
  // Waiting = what WILL be sent (today's). Older / undated rows are kept but never sent (README),
  // so they are counted on their own line — folded in, they read as a queue that never drains.
  const rows = Object.values(s.queue);
  const waiting = rows.filter((row) => isTodayRow(row, readerRules.day, readerRules.day())).length;
  $('queued').textContent = String(waiting);
  $('earlierRow').hidden = rows.length === waiting;
  $('earlier').textContent = String(rows.length - waiting);
  const activeChats = readerRules.selectedChats(s);
  $('listed').textContent = s.channelListOnly !== false ? `${activeChats.length}/${readerRules.maxSelected} selected · Search OFF` : activeChats.length ? String(activeChats.length) : 'none — add in Settings';
  const progress = s.readerProgress;
  $('progress').textContent = progress ? `${Object.values(progress.items ?? {}).filter(item => item.status === 'complete').length}/${progress.total} complete · ${progress.pending?.length ?? 0} pending${progress.current ? ` · ${progress.current}` : ''}` : '';
  const al = s.status?.autoLast;
  const lastLine = s.status?.autoRunningSince ? 'reading now…' : al ? `${fmt(al.at)} — ${roundSummary(al)}` : 'not run yet';
  $('auto').textContent = s.auto ? `on (loop) · ${lastLine}` : `off${al ? ` · ${lastLine}` : ''}`;
  $('auto').title = $('auto').textContent;
  const st = s.status ?? {};
  const todayKey = readerRules.day();
  $('sentToday').textContent = String(st.day === todayKey ? st.today?.sent ?? 0 : 0);
  $('lastOk').textContent = fmt(st.lastOkAt);
  $('error').hidden = !st.lastError;
  $('error').textContent = st.lastError ? `${st.lastError} (${fmt(st.lastErrorAt)})` : '';
  await renderChat(s.capture);
}

// What the open WhatsApp tab is showing (asked only while Capture is on — off, nothing is read).
let scannedOnce = false;   // a fresh read once when the popup opens; later renders only ask
async function renderChat(capture) {
  const [tab] = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
  $('lastRead').textContent = '—'; $('diag').hidden = true;
  if (!tab) { $('chat').textContent = 'WhatsApp Web is not open'; return; }
  if (!capture) { $('chat').textContent = 'Capture is off'; return; }
  try {
    const d = await chrome.tabs.sendMessage(tab.id, { type: scannedOnce ? 'PING' : 'SCAN_NOW' });
    scannedOnce = true;
    $('chat').textContent = d?.chat || (d?.hasMain ? 'a chat' : 'open a group or channel');
    const ls = d?.lastScan;
    $('lastRead').textContent = !ls ? 'not yet' : ls.notListed ? 'not on the Settings list — not read' : ls.personal ? 'personal chat — not read' : `${ls.taken} of ${ls.rows} messages · ${ls.skippedOld ?? 0} old skipped · ${(ls.unknownDate ?? 0)+(ls.unknownTime ?? 0)} date/time unknown${ls.personalRows ? ` · ${ls.personalRows} personal` : ''}`;
    // Nothing taken from an open chat: say what the page looks like, so the cause can be seen.
    if (d?.dom && ls && !ls.taken && !ls.personal) {
      $('diag').hidden = false;
      $('diag').textContent = `rows: data-id ${d.dom.dataIdRows}, role=row ${d.dom.roleRows}, header ${d.dom.prePlain} · id: ${d.dom.shapes.join('  ') || 'none'}`;
    }
  } catch { $('chat').textContent = 'reload the WhatsApp tab'; }
}

$('backend').addEventListener('change', async (e) => {
  const key = e.target.value;
  const r = await send({ type: 'SET_BACKEND', backend: key });
  say(r?.ok ? `Backend: ${BACKENDS[key].label} — connect again` : r?.error, !r?.ok);
  render();
});

$('connect').addEventListener('click', async () => {
  const agentKey = $('agentKey').value.trim();
  if (!agentKey) { say('Enter the agent key', true); return; }
  $('connect').disabled = true;
  const r = await send({ type: 'AGENT_LOGIN', login: { agentKey } });
  $('connect').disabled = false;
  if (!r?.ok) { say(r?.error, true); return; }
  $('agentKey').value = '';
  say(`Connected as ${r.agentName}`);
  render();
});

$('logout').addEventListener('click', async (e) => { e.preventDefault(); await send({ type: 'LOGOUT' }); say('Logged out'); render(); });

$('capture').addEventListener('change', async (e) => {
  await chrome.storage.local.set({ capture: e.target.checked });
  say(e.target.checked ? 'Capture on — open a group or channel on WhatsApp Web' : 'Capture off');
  setTimeout(render, 300);
});

$('replies').addEventListener('change', async (e) => {
  await chrome.storage.local.set({ replyEnabled: e.target.checked });
  say(e.target.checked ? 'Replies on — the agent may type into the selected groups' : 'Replies off — nothing will be typed');
});

$('settings').addEventListener('click', (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });

$('stopAuto').addEventListener('click', async () => {
  $('stopAuto').disabled = true;
  try {
    const r = await chrome.runtime.sendMessage({ type: 'STOP_AUTO' });
    say(r?.ok ? (r.unreachable ? 'Auto-read and Capture off — refresh WhatsApp to stop an unreachable tab' : 'Stopped — Auto-read and Capture off') : r?.error, !r?.ok);
  } catch (e) {
    say(e.message, true);
  } finally {
    $('stopAuto').disabled = false;
    render();
  }
});

$('runNow').addEventListener('click', async () => {
  $('runNow').disabled = true;
  const r = await send({ type: 'RUN_AUTO_NOW' });
  $('runNow').disabled = false;
  say(r?.started ? 'Reading the listed groups — auto-read continues while you use WhatsApp' : r?.running ? 'A reading pass is already running' : r?.error ?? 'Could not start', !r?.started);
  render();
});

$('sendNow').addEventListener('click', async () => {
  $('sendNow').disabled = true;
  const r = await send({ type: 'SEND_NOW' });
  $('sendNow').disabled = false;
  say(r?.ok ? 'Sent' : r?.error, !r?.ok);
  render();
});

chrome.storage.onChanged.addListener((_c, area) => { if (area === 'local') render(); });
render();
