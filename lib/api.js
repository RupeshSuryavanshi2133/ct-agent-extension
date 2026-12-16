// Network calls to the Control Tower backend: check the agent key, send messages, heartbeat.
// Every call carries the agent key (authHeaders); the backend answers JSON.
import { ROUTES, authHeaders, SEND_TIMEOUT_MS } from './capture.js';

// timeoutMs (0 = none) covers the whole call, the body included: a server that took the request
// and never answered once held a send for HAProxy's 300 s and then 504'd.
export async function http(apiUrl, path, { body, headers = {}, timeoutMs = 0, method = 'POST' } = {}) {
  const url = apiUrl.replace(/\/+$/, '') + path;
  const ctl = timeoutMs ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  const timedOut = () => new Error(`Timed out after ${Math.round(timeoutMs / 1000)} s`);
  try {
    let res;
    try {
      res = await fetch(url, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body), signal: ctl?.signal });
    } catch {
      if (ctl?.signal.aborted) throw timedOut();
      throw new Error(`Cannot reach ${apiUrl} — is the Control Tower backend running?`);
    }
    const data = await res.json().catch(() => ({}));
    if (ctl?.signal.aborted) throw timedOut();
    if (!res.ok) throw new Error(`HTTP ${res.status}${data?.error ? `: ${data.error}` : ''}`);
    return data;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Check a key with the backend; the key is kept only when the backend accepts it. */
export async function agentLogin(apiUrl, { agentKey }) {
  const key = String(agentKey ?? '').trim();
  if (!key) throw new Error('Enter the agent key');
  const d = await http(apiUrl, ROUTES.login, { body: {}, headers: authHeaders({ key }), timeoutMs: 20_000 });
  if (!d?.agentName) throw new Error('The backend did not accept the key');
  return { key, agentName: d.agentName, at: new Date().toISOString() };
}

export async function ingest(apiUrl, auth, messages) {
  return http(apiUrl, ROUTES.ingest, { body: { messages }, headers: authHeaders(auth), timeoutMs: SEND_TIMEOUT_MS });
}

/** "This PC is alive" — best-effort, never throws. */
export async function heartbeat(apiUrl, auth, info) {
  try { await http(apiUrl, ROUTES.heartbeat, { body: info, headers: authHeaders(auth), timeoutMs: 20_000 }); return true; }
  catch { return false; }
}

/** The next reply the backend wants typed, or null. */
export async function nextCommand(apiUrl, auth) {
  const d = await http(apiUrl, ROUTES.nextCommand, { method: 'GET', headers: authHeaders(auth), timeoutMs: 20_000 });
  return d?.command ?? null;
}

/** What happened to it: SENT | FAILED | UNCONFIRMED | BUSY. */
export async function commandResult(apiUrl, auth, commandId, result) {
  return http(apiUrl, ROUTES.commandResult(commandId), { body: result, headers: authHeaders(auth), timeoutMs: 20_000 });
}

/** One image taken off a message (content.js → background.js) → { mediaId, duplicate }. */
export async function uploadMedia(apiUrl, auth, item) {
  return http(apiUrl, ROUTES.media, { body: item, headers: authHeaders(auth), timeoutMs: 60_000 });
}
