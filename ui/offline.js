// Offline reading for the phone version: recent unread and starred articles live in IndexedDB on the device.
// When the server can't be reached, api.js asks this module to answer from that copy, and read/star changes
// wait in a queue until the server is back.
const DB = 'feedloom';
let dbp = null;
let saved = new Set();       // ids of articles stored on this device
let offline = false;
const listeners = new Set();

function db() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('items', { keyPath: 'id' });
      d.createObjectStore('kv');
      d.createObjectStore('queue', { autoIncrement: true });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode); const s = t.objectStore(store);
    let out; const r = fn(s);
    if (r && 'onsuccess' in r) r.onsuccess = () => { out = r.result; };
    t.oncomplete = () => resolve(out); t.onerror = () => reject(t.error); t.onabort = () => reject(t.error);
  });
}
const kvGet = (k) => tx('kv', 'readonly', s => s.get(k));
const kvSet = (k, v) => tx('kv', 'readwrite', s => s.put(v, k));
const allItems = () => tx('items', 'readonly', s => s.getAll());

export const settings = {
  get() { try { return { limit: 150, images: 'starred', ...JSON.parse(localStorage.getItem('fl-offline') || '{}') }; } catch { return { limit: 150, images: 'starred' }; } },
  set(patch) { try { localStorage.setItem('fl-offline', JSON.stringify({ ...settings.get(), ...patch })); } catch {} },
};

export const isOffline = () => offline;
export const isSaved = (id) => saved.has(id);
export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function setOffline(v) {
  if (offline === v) return;
  offline = v;
  document.documentElement.classList.toggle('fl-offline', v);
  for (const fn of listeners) fn(v);
}

export async function init() {
  try { saved = new Set((await allItems()).map(i => i.id)); } catch { /* private mode or no IndexedDB */ }
}

/** Remember the last good answer for a few endpoints so the app can start offline. */
export async function remember(path, data) {
  const key = path.split('?')[0];
  if (['/api/state', '/api/feeds', '/api/counts'].includes(key)) { try { await kvSet(key, data); } catch {} }
}

/** Download the articles to keep on this device. fetchJson is api.js's GET. */
export async function sync(fetchJson) {
  const { limit, images } = settings.get();
  const data = await fetchJson(`/api/offline?limit=${limit}`);
  const keep = new Set(data.items.map(i => i.id));
  const d = await db();
  await new Promise((resolve, reject) => {
    const t = d.transaction('items', 'readwrite'); const s = t.objectStore('items');
    s.getAllKeys().onsuccess = (e) => { for (const id of e.target.result) if (!keep.has(id)) s.delete(id); for (const it of data.items) s.put(it); };
    t.oncomplete = resolve; t.onerror = () => reject(t.error);
  });
  await kvSet('/api/feeds', data.feeds); await kvSet('/api/counts', data.counts); await kvSet('lastSync', data.time);
  saved = keep;
  // thumbnails of every saved article, plus the images inside the articles the setting asks for
  keepImages(data.items, images === 'off' ? () => false : (i) => images === 'all' || i.starred);
  return { count: keep.size, time: data.time };
}
export const lastSync = () => kvGet('lastSync');

function keepImages(items, withBody) {
  const urls = new Set();
  for (const it of items) {
    if (it.image) urls.add(it.image);
    if (!withBody(it)) continue;
    const html = `${it.content || ''}${it.full_content || ''}`;
    for (const m of html.matchAll(/<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi)) {
      try { urls.add(new URL(m[1].replace(/&amp;/g, '&'), it.url || location.href).href); } catch {}
    }
  }
  navigator.serviceWorker?.controller?.postMessage({ type: 'keep-images', urls: [...urls].filter(u => /^https?:/.test(u)) });
}

/** Answer a GET from the device's copy. Returns undefined if this endpoint can't be answered offline. */
export async function answer(path) {
  const u = new URL(path, location.origin);
  const p = u.pathname;
  if (['/api/state', '/api/feeds'].includes(p)) return kvGet(p);
  const items = (await allItems()).filter(i => !i.hidden);
  if (p === '/api/counts') {
    const unread = items.filter(i => !i.read);
    const tags = {}; for (const i of items) for (const t of (i.tags || '').split(',')) if (t) tags[t] = (tags[t] || 0) + 1;
    return { unread: unread.length, starred: items.filter(i => i.starred).length, today: unread.filter(i => i.published >= Date.now() - 864e5).length, podcasts: 0, total: items.length, tags };
  }
  const one = p.match(/^\/api\/items\/(\d+)$/);
  if (one) return items.find(i => i.id === Number(one[1])) || null;
  if (p === '/api/items') {
    const q = u.searchParams; const view = q.get('view') || 'all';
    let list = items;
    if (view === 'feed') list = list.filter(i => i.feed_id === Number(q.get('feedId')));
    if (view === 'folder') { const feeds = (await kvGet('/api/feeds')) || []; const ids = new Set(feeds.filter(f => (f.folder || '') === (q.get('folder') || '')).map(f => f.id)); list = list.filter(i => ids.has(i.feed_id)); }
    if (view === 'tag') list = list.filter(i => `,${i.tags || ''},`.includes(`,${q.get('tag')},`));
    if (view === 'starred') list = list.filter(i => i.starred);
    if (view === 'today') list = list.filter(i => i.published >= Date.now() - 864e5);
    if (view === 'unread' || q.get('unread') === '1') list = list.filter(i => !i.read);
    const text = (q.get('q') || '').toLowerCase().trim();
    if (text) list = list.filter(i => `${i.title} ${i.summary} ${i.author || ''}`.toLowerCase().includes(text));
    list.sort((a, b) => (b.published || 0) - (a.published || 0) || b.id - a.id);
    const off = Number(q.get('offset') || 0); const lim = Number(q.get('limit') || 100);
    return list.slice(off, off + lim).map(({ content, full_content, ...rest }) => ({ ...rest, offline: true }));
  }
  return undefined;
}

/** Read/star while offline: change the device copy now, send it to the server later. */
export async function queueFlags(body) {
  const ids = [].concat(body.ids).map(Number);
  await tx('queue', 'readwrite', s => s.add({ ids, read: body.read, starred: body.starred, at: Date.now() }));
  const d = await db();
  await new Promise((resolve) => {
    const t = d.transaction('items', 'readwrite'); const s = t.objectStore('items');
    for (const id of ids) s.get(id).onsuccess = (e) => { const it = e.target.result; if (!it) return; if (body.read !== undefined) it.read = body.read ? 1 : 0; if (body.starred !== undefined) it.starred = body.starred ? 1 : 0; s.put(it); };
    t.oncomplete = resolve; t.onerror = resolve;
  });
  return { changed: ids.length, queued: true };
}
/** Send queued changes in order. post is api.js's POST. */
export async function flush(post) {
  const d = await db();
  const entries = await new Promise((resolve) => {
    const out = []; const t = d.transaction('queue', 'readonly');
    t.objectStore('queue').openCursor().onsuccess = (e) => { const c = e.target.result; if (c) { out.push([c.key, c.value]); c.continue(); } };
    t.oncomplete = () => resolve(out);
  });
  let sent = 0;
  for (const [key, v] of entries) {
    await post('/api/items/flags', { ids: v.ids, read: v.read, starred: v.starred });
    await tx('queue', 'readwrite', s => s.delete(key));
    sent++;
  }
  return sent;
}
export async function storageEstimate() {
  try { const e = await navigator.storage?.estimate?.(); return e?.usage || 0; } catch { return 0; }
}
