// Tiny client for the local core API.
const params = new URLSearchParams(location.search);
if (params.get('token')) {
  sessionStorage.setItem('feedloom-token', params.get('token'));
  params.delete('token');
  history.replaceState(null, '', location.pathname + (params.toString() ? `?${params}` : ''));
}
export const token = sessionStorage.getItem('feedloom-token') || '';
export const safeMode = new URLSearchParams(location.search).get('safe') === '1';

export async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { 'x-feedloom-token': token, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(data?.error || `${res.status} ${res.statusText}`);
  return data;
}
export const GET = (p) => api('GET', p);
export const POST = (p, b = {}) => api('POST', p, b);
export const PATCH = (p, b = {}) => api('PATCH', p, b);
export const PUT = (p, b = {}) => api('PUT', p, b);
export const DEL = (p) => api('DELETE', p);

export function download(path) {
  const a = document.createElement('a');
  a.href = `${path}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
  a.download = '';
  document.body.append(a); a.click(); a.remove();
}

export function events(handlers) {
  let es; let retry = 1000;
  const connect = () => {
    es = new EventSource(`/api/events?token=${encodeURIComponent(token)}`);
    es.onopen = () => { retry = 1000; };
    for (const [type, fn] of Object.entries(handlers)) es.addEventListener(type, (e) => { try { fn(JSON.parse(e.data || '{}')); } catch (err) { console.error(err); } });
    es.onerror = () => { es.close(); setTimeout(connect, retry); retry = Math.min(retry * 2, 15000); };
  };
  connect();
  return () => es?.close();
}

/** Streams NDJSON events from the AI endpoint. */
export async function* chatStream(body, signal) {
  const res = await fetch('/api/ai/chat', { method: 'POST', signal, headers: { 'x-feedloom-token': token, 'content-type': 'application/json' }, body: JSON.stringify(body) });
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
