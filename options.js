import './reader-config.js';
const readerRules = globalThis.__emtReaderRules;
import { KINDS, addChat, addMany, removeChat, roundSummary } from './lib/chats.js';

const $ = (id) => document.getElementById(id);
const get = (keys) => chrome.storage.local.get(keys);
const set = (obj) => chrome.storage.local.set(obj);
const say = (id, t, bad = false) => { $(id).textContent = t ?? ''; $(id).style.color = bad ? '#dc2626' : ''; };
const fmt = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

for (const [k, label] of Object.entries(KINDS)) $('kind').add(new Option(label, k));

for (const [key, [label, unit, initial]] of Object.entries(readerRules.fields)) {
  const tr = document.createElement('tr');
  const name = document.createElement('td'); name.textContent = label; tr.append(name);
  for (let index = 0; index < 2; index++) {
    const td = document.createElement('td');
    if (index === 0 || Array.isArray(initial)) {
      const input = document.createElement('input'); input.type = 'number'; input.step = '1'; input.min = '0';
      input.id = `timing-${key}-${index}`; input.setAttribute('aria-label', `${label} ${index ? 'maximum' : 'minimum or value'}`);
      td.append(input);
    }
    tr.append(td);
  }
  const units = document.createElement('td'); units.textContent = unit; tr.append(units); $('timingRows').append(tr);
}
let timingDirty = false;
$('timingRows').addEventListener('input', () => { timingDirty = true; });
function renderTimings(value) {
  if (timingDirty) return;
  const config = readerRules.sanitize(value);
  for (const [key, entry] of Object.entries(config)) {
    const values = Array.isArray(entry) ? entry : [entry];
    values.forEach((v, i) => { const input = $(`timing-${key}-${i}`); if (document.activeElement !== input) input.value = String(v); });
  }
}
function renderProgress(progress) {
  const rows = $('progressRows'); rows.replaceChildren();
  if (!progress) { $('progressSummary').textContent = 'No reading pass started yet'; return; }
  const items = Object.values(progress.items ?? {});
  const complete = items.filter(item => item.status === 'complete').length;
  const failed = items.filter(item => item.status === 'failed').length;
  $('progressSummary').textContent = `${progress.day} · ${complete}/${progress.total} complete · ${progress.pending?.length ?? 0} pending · ${failed} failed${progress.current ? ` · Reading: ${progress.current}` : ''}`;
  for (const item of items) {
    const tr = document.createElement('tr');
    for (const text of [item.name, item.status, item.error || (item.lastReadAt ? `${item.coverage ?? 'today from midnight'} · Last read: ${fmt(item.lastReadAt)}` : 'Waiting')]) {
      const td = document.createElement('td'); td.textContent = text; tr.append(td);
    }
    rows.append(tr);
  }
}

async function render() {
  const s = await get({ chats: [], status: {}, readerSettings: {}, readerProgress: null, queue: {}, channelListOnly: true, channelSelection: [] });
  const selected = readerRules.selectedChats({ ...s, channelListOnly: true });
  const selectedNames = new Set(selected.map(chat => readerRules.scopeName(chat.name)));
  $('channelListOnly').checked = s.channelListOnly !== false;
  $('channelScope').textContent = s.channelListOnly !== false ? `${selected.length}/${readerRules.maxSelected} groups/channels selected · Search OFF${selected.length ? '' : ' · Select groups or channels to begin'}` : 'All saved groups/channels enabled · Search allowed';
  const tbody = $('list');
  tbody.replaceChildren();
  s.chats.forEach((c, i) => {
    const tr = document.createElement('tr');
    const cells = [String(i + 1), c.name, KINDS[c.kind] ?? c.kind];
    for (const t of cells) { const td = document.createElement('td'); td.textContent = t; tr.append(td); }
    const pick = document.createElement('td');
    if (c.kind === 'channel' || c.kind === 'group') {
      const checkbox = document.createElement('input'); checkbox.type = 'checkbox';
      checkbox.checked = selectedNames.has(readerRules.scopeName(c.name));
      checkbox.disabled = !checkbox.checked && selected.length >= readerRules.maxSelected;
      checkbox.setAttribute('aria-label', `Read ${c.kind} ${c.name}`);
      checkbox.addEventListener('change', async () => {
        const state = await get({ chats: [], channelSelection: [], channelListOnly: true });
        const names = readerRules.selectedChats({...state, channelListOnly: true}).map(chat => chat.name);
        const next = names.filter(name => readerRules.scopeName(name) !== readerRules.scopeName(c.name));
        if (checkbox.checked && next.length < readerRules.maxSelected) next.push(c.name);
        await set({ channelSelection: next });
      });
      pick.append(checkbox);
    } else pick.textContent = 'Excluded';
    tr.append(pick);
    const td = document.createElement('td');
    const b = document.createElement('button');
    b.className = 'remove'; b.textContent = 'Remove';
    b.addEventListener('click', async () => {
      const { chats } = await get({ chats: [] });
      await set({ chats: removeChat(chats, c.name) });
      say('listMsg', `Removed "${c.name}"`);
    });
    td.append(b); tr.append(td); tbody.append(tr);
  });
  $('empty').hidden = s.chats.length > 0;
  renderTimings(s.readerSettings);
  renderProgress(s.readerProgress);
  const queued = Object.values(s.queue);
  const eligible = queued.filter(row => row.sentAt && !Number.isNaN(new Date(row.sentAt).getTime()) && readerRules.day(row.sentAt) === readerRules.day()).length;
  const sentToday = s.status?.day === readerRules.day() ? s.status?.today?.sent ?? 0 : 0;
  $('sendSummary').textContent = `${eligible} today messages waiting to send · ${sentToday} sent today · ${queued.length-eligible} older/undated messages held`;
  const last = s.status?.autoLast;
  $('last').textContent = s.status?.autoRunningSince ? `running since ${fmt(s.status.autoRunningSince)}` : last ? `${fmt(last.at)} — ${roundSummary(last)}` : 'not run yet';
}

$('add').addEventListener('click', async () => {
  const { chats } = await get({ chats: [] });
  const r = addChat(chats, $('name').value, $('kind').value);
  if (r.error) { say('listMsg', r.error, true); return; }
  await set({ chats: r.list });
  say('listMsg', `Added "${$('name').value.trim()}"`);
  $('name').value = ''; $('name').focus();
});
$('name').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('add').click(); });

$('addMany').addEventListener('click', async () => {
  const { chats } = await get({ chats: [] });
  const r = addMany(chats, $('many').value, $('kind').value);
  await set({ chats: r.list });
  say('listMsg', `${r.added.length} added${r.skipped.length ? ` · already on the list: ${r.skipped.join(', ')}` : ''}`);
  if (r.added.length) $('many').value = '';
});

$('channelListOnly').addEventListener('change', async (e) => {
  await set({ channelListOnly: e.target.checked });
  say('autoMsg', 'Reading scope saved — use Read now in the extension popup to start a new pass');
});

$('saveTimings').addEventListener('click', async () => {
  const input = {};
  for (const [key, [, , initial]] of Object.entries(readerRules.fields)) input[key] = Array.isArray(initial)
    ? [0,1].map(i => $(`timing-${key}-${i}`).value) : $(`timing-${key}-0`).value;
  const settings = readerRules.sanitize(input);
  timingDirty = false; await set({ readerSettings: settings }); renderTimings(settings);
  say('timingMsg', 'Timings saved — upcoming actions use these values');
});
for (const [id, preset] of [['timingDefault','default'],['timingFast','fast'],['timingSuperfast','superfast'],['timingRelaxed','relaxed']]) {
  $(id).addEventListener('click', async () => {
    const settings = readerRules.preset(preset); timingDirty = false; await set({ readerSettings: settings }); renderTimings(settings);
    say('timingMsg', `${preset} preset saved`);
  });
}

chrome.storage.onChanged.addListener((_c, area) => { if (area === 'local') render(); });
render();
