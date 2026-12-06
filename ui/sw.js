// Service worker for the installable (phone) version.
// - The app shell and the active look's files are cached so the app opens without a connection.
// - Article images the app asked to keep are served from the cache when offline.
// API data is not handled here: ui/offline.js keeps articles in IndexedDB.
const SHELL = 'fl-shell-v3';
const LOOK = 'fl-look-v1';
const IMAGES = 'fl-images-v1';
const SHELL_FILES = ['/', '/ui/app.js', '/ui/api.js', '/ui/mods.js', '/ui/control.js', '/ui/util.js', '/ui/i18n.js', '/ui/panels.js',
  '/ui/offline.js', '/ui/touch.js', '/ui/base.css', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(SHELL);
    // best effort: a file that fails (e.g. "/" before signing in) is fetched again later
    await Promise.all(SHELL_FILES.map(async (u) => { try { const r = await fetch(u, { credentials: 'same-origin' }); if (r.ok && !r.redirected) await c.put(u, r); } catch {} }));
    self.skipWaiting();
  })());
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (![SHELL, LOOK, IMAGES].includes(k)) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const same = url.origin === self.location.origin;
  if (same && url.pathname.startsWith('/api/')) return;              // live data: handled by the app
  if (same && url.pathname === '/login') return;
  if (req.mode === 'navigate') return e.respondWith(networkFirst(req, SHELL, '/'));
  if (same && /^\/(ui|icons|vendor)\//.test(url.pathname)) return e.respondWith(staleWhileRevalidate(req, SHELL));
  if (same && /^\/(cfg|look-theme|look-asset)\//.test(url.pathname)) return e.respondWith(networkFirst(req, LOOK));
  if (req.destination === 'image') return e.respondWith(imageFromCache(req));
});

async function networkFirst(req, cacheName, fallbackKey = null) {
  const c = await caches.open(cacheName);
  try {
    const r = await fetch(req);
    if (r.ok && !r.redirected) c.put(fallbackKey || req, r.clone());
    return r;
  } catch (err) {
    const hit = await c.match(fallbackKey || req, { ignoreSearch: false }) || (fallbackKey ? null : await c.match(req, { ignoreSearch: true }));
    if (hit) return hit;
    throw err;
  }
}
async function staleWhileRevalidate(req, cacheName) {
  const c = await caches.open(cacheName);
  const hit = await c.match(req, { ignoreSearch: true });
  const fresh = fetch(req).then((r) => { if (r.ok) c.put(req, r.clone()); return r; }).catch(() => null);
  return hit || (await fresh) || new Response('', { status: 504 });
}
async function imageFromCache(req) {
  const c = await caches.open(IMAGES);
  const hit = await c.match(req.url);
  if (hit) return hit;
  return fetch(req);
}

// The app sends the images of saved articles: { type: 'keep-images', urls: [...] }.
// Images no longer listed are dropped so the cache doesn't grow forever.
self.addEventListener('message', (e) => {
  const m = e.data || {};
  if (m.type === 'keep-look') {
    e.waitUntil((async () => {
      const c = await caches.open(LOOK);
      await Promise.all((m.urls || []).slice(0, 500).map(async (u) => {
        if (await c.match(u)) return;
        try { const r = await fetch(u, { credentials: 'same-origin' }); if (r.ok) await c.put(u, r); } catch {}
      }));
    })());
    return;
  }
  if (m.type !== 'keep-images') return;
  e.waitUntil((async () => {
    const c = await caches.open(IMAGES);
    const want = new Set((m.urls || []).slice(0, 3000));
    for (const k of await c.keys()) if (!want.has(k.url)) await c.delete(k);
    let saved = 0;
    for (const u of want) {
      if (await c.match(u)) { saved++; continue; }
      try {
        const r = await fetch(u, { mode: 'no-cors', referrerPolicy: 'no-referrer', credentials: 'omit' });
        if (r.ok || r.type === 'opaque') { await c.put(u, r); saved++; }
      } catch {}
    }
    e.source?.postMessage({ type: 'images-kept', saved, total: want.size });
  })());
});
