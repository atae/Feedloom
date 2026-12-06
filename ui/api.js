// Tiny client for the core API.
// Desktop: a per-launch token from the URL. Server mode (phone): a session cookie from /login.
import * as offline from './offline.js';

const params = new URLSearchParams(location.search);
if (params.get('token')) {
  sessionStorage.setItem('feedloom-token', params.get('token'));
  params.delete('token');
  history.replaceState(null, '', location.pathname + (params.toString() ? `?${params}` : ''));
}
export const token = sessionStorage.getItem('feedloom-token') || '';
export const safeMode = new URLSearchParams(location.search).get('safe') === '1';
/** True when signed in with a cookie (server mode) rather than the desktop token. */
export const cookieMode = !token;

const headers = (json) => ({ ...(token ? { 'x-feedloom-token': token } : {}), 'x-feedloom-client': '1', ...(json ? { 'content-type': 'application/json' } : {}) });

export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method, headers: headers(body !== undefined),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      // a phone that lost the server shouldn't hang for a minute before falling back to saved articles
      signal: cookieMode && method === 'GET' && path !== '/api/offline' ? AbortSignal.timeout(10000) : undefined,
    });
  } catch (e) {
    if (cookieMode) {
      if (method === 'GET') {
        const local = await offline.answer(path).catch(() => undefined);
        if (local !== undefined && local !== null) { offline.setOffline(true); return local; }
      }
      if (method === 'POST' && path === '/api/items/flags') { offline.setOffline(true); return offline.queueFlags(body); }
      offline.setOffline(true);
      throw new Error('Offline — this needs a connection to your server');
    }
    throw e;
  }
  if (res.status === 401 && cookieMode) { location.href = '/login'; throw new Error('Signed out'); }
  const text = await res.text();
  let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(data?.error || `${res.status} ${res.statusText}`);
  if (cookieMode) {
    if (offline.isOffline()) offline.setOffline(false);
    if (method === 'GET') offline.remember(path, data);
    if (method === 'GET' && path.startsWith('/api/items?') && Array.isArray(data)) for (const it of data) it.offline = offline.isSaved(it.id);
  }
  return data;
}
export const GET = (p) => api('GET', p);
export const POST = (p, b = {}) => api('POST', p, b);
export const PATCH = (p, b = {}) => api('PATCH', p, b);
export const PUT = (p, b = {}) => api('PUT', p, b);
export const DEL = (p) => api('DELETE', p);

export function download(path) {
  const a = document.createElement('a');
  a.href = token ? `${path}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}` : path;
  a.download = '';
  document.body.append(a); a.click(); a.remove();
}

export function events(handlers) {
  let es; let retry = 1000;
  const connect = () => {
    es = new EventSource(token ? `/api/events?token=${encodeURIComponent(token)}` : '/api/events');
    es.onopen = () => { retry = 1000; };
    for (const [type, fn] of Object.entries(handlers)) es.addEventListener(type, (e) => { try { fn(JSON.parse(e.data || '{}')); } catch (err) { console.error(err); } });
    es.onerror = () => { es.close(); setTimeout(connect, retry); retry = Math.min(retry * 2, 15000); };
  };
  connect();
  return () => es?.close();
}

/** Streams NDJSON events from the AI endpoint. */
export async function* chatStream(body, signal) {
  const res = await fetch('/api/ai/chat', { method: 'POST', signal, headers: headers(true), body: JSON.stringify(body) });
  if (!res.ok) { const t = await res.text(); let m = t; try { m = JSON.parse(t).error; } catch {} throw new Error(m); }
  const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) yield JSON.parse(line); }
  }
  if (buf.trim()) yield JSON.parse(buf);
}

export function reportError(source, err) {
  const message = err?.stack || err?.message || String(err);
  console.error(`[${source}]`, err);
  POST('/api/client-errors', { source, message }).catch(() => {});
}
