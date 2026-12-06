// Local HTTP server: serves the UI, the config folder (read-only) and a token-protected JSON API.
// Runs inside Electron's main process, or standalone with `node core/server.js` for development.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { FeedService, discover } from './feeds.js';
import { Config } from './config.js';
import { parseOpml, buildOpml } from './opml.js';
import { Agent, PROVIDERS } from './ai/agent.js';
import { SyncService } from './sync.js';
import { Auth, sessionFrom, sessionCookie } from './auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');
const UI_DIR = path.join(ROOT, 'ui');
const THREE_DIR = path.join(ROOT, 'node_modules', 'three');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };

// API keys live outside the config folder. With a crypt (Electron safeStorage → system keyring) they are
// encrypted at rest; values are decrypted once at startup and kept in memory.
class Secrets {
  constructor(file, crypt) { this.file = file; this.crypt = crypt; this.raw = {}; this.plain = {}; }
  async load() {
    try { this.raw = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.raw = {}; }
    for (const [k, v] of Object.entries(this.raw)) {
      try { this.plain[k] = this.crypt && v.startsWith('enc:') ? await this.crypt.decrypt(v) : v; } catch { this.plain[k] = ''; }
    }
  }
  get(k) { return this.plain[k] || ''; }
  has(k) { return !!this.plain[k]; }
  async set(k, v) {
    if (!v) { delete this.raw[k]; delete this.plain[k]; }
    else { this.plain[k] = v; this.raw[k] = this.crypt ? await this.crypt.encrypt(v) : v; }
    fs.writeFileSync(this.file, JSON.stringify(this.raw, null, 2), { mode: 0o600 });
  }
}

/**
 * serverMode: run for other devices (the phone web app). Logins use a password and a session cookie,
 * any Host header is accepted (put it behind HTTPS, e.g. `tailscale serve`), and the config folder
 * is only served to signed-in devices.
 */
export async function startServer({ dataDir, configDir, port = 0, host = '127.0.0.1', token, capture = null, crypt = null, desktop = false, onEvent, openPath = null, serverMode = false, allowedHosts = null } = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const auth = serverMode ? new Auth(dataDir) : null;
  token = token || crypto.randomBytes(24).toString('hex');
  const clients = new Set();
  const emit = (type, data = {}) => {
    const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(msg);
    onEvent?.(type, data);
  };

  const store = openDb(path.join(dataDir, 'db'));
  const config = new Config({ configDir, dataDir, emit });
  config.init();
  config.watch();
  const feeds = new FeedService(store, { getRules: () => config.rules(), getSettings: () => config.settings(), emit });
  const secrets = new Secrets(path.join(dataDir, 'secrets.json'), crypt);
  await secrets.load();
  const sync = new SyncService({ store, config, secrets, emit });
  feeds.sync = sync;
  const clientErrors = [];
  const agent = new Agent({ config, store, feeds, secrets, capture, clientErrors, dataDir });
  feeds.startScheduler();
  sync.start();

  const state = () => {
    const s = config.settings();
    return {
      settings: s,
      look: config.lookBundle(),
      looks: config.listLooks(),
      keys: config.keys(),
      counts: store.counts(),
      providers: Object.fromEntries(Object.entries(PROVIDERS).map(([id, p]) => [id, { ...p, hasKey: secrets.has(`apiKey:${id}`) }])),
      desktop,
      server: serverMode,
      canScreenshot: !!capture,
      sync: sync.status(),
    };
  };

  // ---------------- routing ----------------
  const routes = [];
  const route = (method, pattern, handler) => {
    const keys = []; const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
    routes.push({ method, re, keys, handler });
  };

  route('GET', '/api/state', () => state());
  route('GET', '/api/feeds', () => store.listFeeds());
  route('POST', '/api/discover', async (_p, b) => discover(b.url));
  route('POST', '/api/feeds', async (_p, b) => feeds.subscribe(b.url, { folder: b.folder }));
  route('PATCH', '/api/feeds/:id', async (p, b) => {
    const feed = store.getFeed(Number(p.id));
    if (!feed) throw httpError(404, 'No such feed');
    const patch = {};
    for (const k of ['custom_title', 'folder', 'interval_min', 'full_text']) if (k in b) patch[k] = b[k] === '' ? null : b[k];
    if ('full_text' in patch) patch.full_text = patch.full_text ? 1 : 0;
    if (feeds.syncing() && feed.remote_id) {
      // Name and folder live on the server so every device sees them.
      const titleChanged = 'custom_title' in patch && (patch.custom_title || null) !== (feed.custom_title || null) && patch.custom_title;
      const folderChanged = 'folder' in patch && (patch.folder || null) !== (feed.folder || null);
      if (titleChanged || folderChanged) await sync.editFeed(feed, { title: titleChanged ? patch.custom_title : undefined, folder: folderChanged ? (patch.folder || '') : undefined });
      if (titleChanged) { patch.title = patch.custom_title; }
      delete patch.custom_title;
    }
    return store.updateFeed(feed.id, patch);
  });
  route('DELETE', '/api/feeds/:id', async (p) => {
    const feed = store.getFeed(Number(p.id));
    if (feed && feeds.syncing()) await sync.unsubscribe(feed);
    store.deleteFeed(Number(p.id)); emit('feeds:changed'); return { ok: true };
  });
  route('POST', '/api/feeds/:id/refresh', async (p) => feeds.refreshFeed(Number(p.id), { force: true }));
  route('POST', '/api/refresh', async (_p, b) => feeds.refreshAll({ force: !!b.force }));
  route('POST', '/api/folders/rename', async (_p, b) => {
    if (feeds.syncing()) await sync.renameFolder(b.from, b.to);
    store.renameFolder(b.from, b.to); return { ok: true };
  });
  route('GET', '/api/items', (_p, _b, q) => store.listItems({
    view: q.get('view') || 'all', feedId: q.get('feedId'), folder: q.get('folder'), tag: q.get('tag'),
    unreadOnly: q.get('unread') === '1', q: q.get('q'), limit: q.get('limit'), offset: q.get('offset') }));
  route('GET', '/api/items/:id', (p) => { const it = store.getItem(Number(p.id)); if (!it) throw httpError(404, 'Not found'); return it; });
  route('POST', '/api/items/flags', (_p, b) => ({ changed: store.setFlags(b.ids, b) }));
  route('POST', '/api/items/mark-all-read', (_p, b) => ({ changed: store.markAllRead(b) }));
  route('POST', '/api/items/:id/extract', async (p) => ({ html: await feeds.extract(Number(p.id)) }));
  route('GET', '/api/counts', () => store.counts());
  route('GET', '/api/opml', () => ({ __raw: buildOpml(store.listFeeds()), __type: 'text/x-opml; charset=utf-8', __file: 'feedloom-subscriptions.opml' }));
  route('POST', '/api/opml', async (_p, b) => {
    const list = parseOpml(b.text || '');
    if (feeds.syncing()) { const r = await sync.importList(list); return { found: list.length, added: r.added, failed: r.failed }; }
    let added = 0;
    for (const f of list) if (!store.getFeedByUrl(f.url)) { store.addFeed(f); added++; }
    emit('feeds:changed');
    feeds.refreshAll({ onlyDue: true }).catch(() => {});
    return { found: list.length, added };
  });
  route('GET', '/api/sync', () => sync.status());
  route('POST', '/api/sync/test', async (_p, b) => sync.test({ url: b.url, username: b.username, password: b.password || sync.password() }));
  route('POST', '/api/sync/enable', async (_p, b) => {
    const r = await sync.enable({ url: b.url, username: b.username, password: b.password, localFeeds: b.localFeeds === 'drop' ? 'drop' : 'push' });
    sync.start();
    return r;
  });
  route('POST', '/api/sync/disable', () => { sync.disable(); return sync.status(); });
  route('POST', '/api/sync/forget', async () => { await sync.forget(); return sync.status(); });
  route('POST', '/api/sync/now', async () => sync.syncNow());
  route('PATCH', '/api/sync', (_p, b) => {
    if (b.intervalMin != null) sync.saveSettings({ intervalMin: Math.max(1, Math.min(240, Number(b.intervalMin) || 5)) });
    sync.start(); return sync.status();
  });
  route('GET', '/api/looks', () => config.listLooks());
  route('GET', '/api/library', () => config.listLibrary());
  route('POST', '/api/looks', (_p, b) => ({ id: config.createLook({ name: b.name, from: b.from || config.activeLook(), description: b.description || '', mode: b.mode === 'extend' ? 'extend' : 'copy' }) }));
  route('POST', '/api/looks/:id/activate', (p) => { config.setActiveLook(p.id); return { ok: true }; });
  route('PATCH', '/api/looks/:id', (p, b) => { config.renameLook(p.id, b.name); return { ok: true }; });
  route('DELETE', '/api/looks/:id', (p) => { config.deleteLook(p.id); return { ok: true }; });
  route('GET', '/api/looks/:id/export', (p) => {
    const b = config.exportLook(p.id);
    return { __raw: JSON.stringify(b, null, 1), __type: 'application/json', __file: `${p.id}.feedloom-look` };
  });
  route('POST', '/api/looks/import', (_p, b) => config.importLook(b.bundle, { replace: !!b.replace }));
  route('GET', '/api/files', (_p, _b, q) => ({ path: q.get('path'), content: config.readText(q.get('path')) }));
  route('PUT', '/api/files', (_p, b) => ({ path: config.writeFile(b.path, b.content) }));
  route('GET', '/api/config-dir', () => ({ path: configDir }));
  route('POST', '/api/open-config', () => { if (!openPath) throw httpError(400, `Open this folder in your editor: ${configDir}`); openPath(configDir); return { ok: true }; });
  route('GET', '/api/history', () => config.history());
  route('POST', '/api/history/undo', () => config.undo());
  route('POST', '/api/history', (_p, b) => ({ id: config.nameVersion(String(b.label || '').slice(0, 80)) }));
  route('POST', '/api/history/:id/restore', (p) => { config.restore(p.id); return { ok: true }; });
  route('PATCH', '/api/settings', (_p, b) => {
    const allowed = {};
    for (const k of ['refreshMinutes', 'retentionDays', 'markReadOnOpen', 'startupLook', 'reduceMotion', 'aiEnabled']) if (k in b) allowed[k] = b[k];
    if ('uiLanguage' in b) allowed.uiLanguage = ['auto', 'en', 'ja'].includes(b.uiLanguage) ? b.uiLanguage : 'auto';
    if (b.ai) allowed.ai = { provider: b.ai.provider, model: b.ai.model, baseUrl: b.ai.baseUrl };
    if (allowed.startupLook && allowed.startupLook !== 'last' && !config.lookExists(allowed.startupLook)) throw httpError(400, 'Unknown look');
    return config.updateSettings(allowed);
  });
  route('POST', '/api/secrets', async (_p, b) => {
    if (!PROVIDERS[b.provider]) throw httpError(400, 'Unknown provider');
    await secrets.set(`apiKey:${b.provider}`, String(b.apiKey || '').trim());
    return { ok: true, hasKey: secrets.has(`apiKey:${b.provider}`) };
  });
  route('POST', '/api/client-errors', (_p, b) => {
    clientErrors.push({ time: Date.now(), source: String(b.source || 'ui').slice(0, 200), message: String(b.message || '').slice(0, 2000) });
    if (clientErrors.length > 50) clientErrors.splice(0, clientErrors.length - 50);
    return { ok: true };
  });
  route('GET', '/api/ai/tools', () => ({ tools: agent.tools() }));
  // Everything the phone needs to read offline: recent unread and starred articles with their full text.
  route('GET', '/api/offline', (_p, _b, q) => {
    const limit = Math.max(0, Math.min(1000, Number(q.get('limit') ?? 150)));
    const seen = new Set(); const out = [];
    for (const it of [...store.listItems({ view: 'unread', limit }), ...store.listItems({ view: 'starred', limit: 500 })]) {
      if (seen.has(it.id)) continue; seen.add(it.id);
      const full = store.getItem(it.id); if (full) out.push(full);
    }
    return { items: out, feeds: store.listFeeds(), counts: store.counts(), time: Date.now() };
  });
  route('GET', '/api/ai/claude-code/status', () => agent.claudeStatus());
  // Tool calls coming back from the Claude Code MCP bridge.
  route('POST', '/api/ai/tool', async (_p, b) => {
    if (config.settings().aiEnabled === false) throw httpError(403, 'AI features are turned off in Settings');
    const sess = agent.session(String(b.sessionId || 'default'));
    try {
      const out = await agent.runTool(String(b.name || '').replace(/^mcp__feedloom__/, ''), b.input || {}, sess);
      return { content: Array.isArray(out) ? out : [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out) }] };
    } catch (e) { return { isError: true, content: [{ type: 'text', text: e.message }] }; }
  });
  route('POST', '/api/ai/stop', (_p, b) => { agent.stop(b.sessionId); return { ok: true }; });
  route('POST', '/api/ai/reset', (_p, b) => { agent.reset(b.sessionId); return { ok: true }; });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const p = decodeURIComponent(url.pathname);
    try {
      // Desktop: reject requests whose Host isn't ours (DNS rebinding). Server mode relies on the login instead.
      const hostName = String(req.headers.host || '').replace(/:\d+$/, '');
      const hostOk = serverMode ? (!allowedHosts || allowedHosts.includes(hostName) || hostName === '127.0.0.1' || hostName === 'localhost')
        : /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || '');
      if (!hostOk) return send(res, 403, 'Forbidden');
      const sess = auth ? sessionFrom(req) : null;
      const signedIn = auth ? auth.valid(sess) : true;

      // Installable web app files and the login page are public.
      if (p === '/manifest.webmanifest') return sendFile(res, path.join(UI_DIR, 'manifest.webmanifest'), { type: 'application/manifest+json' });
      if (p === '/sw.js') return sendFile(res, path.join(UI_DIR, 'sw.js'), { noCache: true });
      if (p.startsWith('/icons/')) return sendFile(res, safeJoin(path.join(UI_DIR, 'icons'), p.slice(7)));
      if (auth && p === '/login') return sendFile(res, path.join(UI_DIR, 'login.html'), { noCache: true });
      if (auth && p === '/api/login' && req.method === 'POST') {
        const b = await readBody(req, 4096);
        const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
        const raw = auth.login(b.password, { ip, device: req.headers['user-agent'] });
        res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': sessionCookie(raw, req), 'cache-control': 'no-store' });
        return res.end('{"ok":true}');
      }
      if (auth && p === '/api/logout' && req.method === 'POST') {
        auth.logout(sess);
        res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': sessionCookie('', req, { clear: true }) });
        return res.end('{"ok":true}');
      }

      if (p === '/' || p === '/index.html') {
        if (auth && !signedIn) { res.writeHead(302, { location: '/login', 'cache-control': 'no-store' }); return res.end(); }
        return sendFile(res, path.join(UI_DIR, 'index.html'), { noCache: !!auth });
      }
      if (p.startsWith('/ui/')) return sendFile(res, safeJoin(UI_DIR, p.slice(4)));
      // In server mode the config folder (looks, keys, settings) is for signed-in devices only.
      if (auth && !signedIn && /^\/(cfg|look-theme|look-asset|vendor)\//.test(p)) return send(res, 401, 'Sign in first');
      if (p.startsWith('/vendor/three/addons/')) return sendFile(res, safeJoin(path.join(THREE_DIR, 'examples', 'jsm'), p.slice('/vendor/three/addons/'.length)));
      if (p.startsWith('/vendor/three/')) return sendFile(res, safeJoin(path.join(THREE_DIR, 'build'), p.slice('/vendor/three/'.length)));
      if (p.startsWith('/cfg/')) return sendFile(res, safeJoin(configDir, p.slice(5)), { noCache: true });
      const la = p.match(/^\/look-asset\/([a-z0-9][a-z0-9-]{0,48})\/([\w.-]+)$/);
      if (la) { const f = config.assetPath(la[1], la[2]); return f ? sendFile(res, f) : send(res, 404, 'Not found'); }
      const lt = p.match(/^\/look-theme\/([a-z0-9][a-z0-9-]{0,48})\.css$/);
      if (lt) {
        if (!config.lookExists(lt[1])) return send(res, 404, 'Not found');
        res.writeHead(200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-store' });
        return res.end(config.resolvedTheme(lt[1]));
      }

      if (!p.startsWith('/api/')) return send(res, 404, 'Not found');
      const given = req.headers['x-feedloom-token'] || url.searchParams.get('token');
      const byToken = !!given && timingSafeEq(String(given), token);
      if (!byToken && !(auth && signedIn)) return sendJson(res, 401, { error: auth ? 'Sign in first' : 'Bad token' });
      // A cookie is sent by the browser on its own, so changes need a header that only our page sends
      // (cross-site pages can't add custom headers without a CORS preflight, which this server never allows).
      if (!byToken && req.method !== 'GET' && req.headers['x-feedloom-client'] !== '1') return sendJson(res, 403, { error: 'Missing client header' });

      if (p === '/api/events' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        res.write(': hello\n\n');
        clients.add(res);
        const ping = setInterval(() => res.write(': ping\n\n'), 25000);
        req.on('close', () => { clearInterval(ping); clients.delete(res); });
        return;
      }
      if (p === '/api/ai/chat' && req.method === 'POST') {
        if (config.settings().aiEnabled === false) return sendJson(res, 403, { error: 'AI features are turned off in Settings' });
        const body = await readBody(req, 40 * 1024 * 1024);
        res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-cache' });
        for await (const ev of agent.chat(String(body.sessionId || 'default'), { text: body.text, images: sanitizeImages(body.images) })) {
          res.write(JSON.stringify(ev) + '\n');
        }
        return res.end();
      }

      const r = routes.find(r => r.method === req.method && r.re.test(p));
      if (!r) return sendJson(res, 404, { error: 'No such endpoint' });
      const m = p.match(r.re); const params = {}; r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      const body = ['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) ? await readBody(req, 20 * 1024 * 1024) : {};
      const out = await r.handler(params, body, url.searchParams);
      if (out && out.__raw != null) {
        res.writeHead(200, { 'content-type': out.__type, 'content-disposition': `attachment; filename="${out.__file}"` });
        return res.end(out.__raw);
      }
      return sendJson(res, 200, out ?? { ok: true });
    } catch (e) {
      if (!res.headersSent) sendJson(res, e.status || 400, { error: e.message || String(e) });
      else res.end();
    }
  });

  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
  const actualPort = server.address().port;
  agent.endpoint = { url: `http://127.0.0.1:${actualPort}`, token };
  return {
    port: actualPort, token, url: `http://127.0.0.1:${actualPort}/?token=${token}`,
    config, store, feeds, agent, sync, auth,
    close: () => { feeds.stopScheduler(); sync.stop(); config.close(); for (const c of clients) c.end(); server.close(); },
  };
}

// ---------------- helpers ----------------
function httpError(status, message) { return Object.assign(new Error(message), { status }); }
function timingSafeEq(a, b) { const x = Buffer.from(a); const y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); }
function safeJoin(root, rel) {
  const full = path.resolve(root, rel.replace(/^\/+/, ''));
  if (full !== root && !full.startsWith(root + path.sep)) throw httpError(403, 'Forbidden');
  return full;
}
function send(res, status, text) { res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' }); res.end(text); }
function sendJson(res, status, obj) { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); }
function sendFile(res, file, { noCache = false, type = null } = {}) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'Not found');
    res.writeHead(200, { 'content-type': type || MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'cache-control': noCache ? 'no-store' : 'no-cache', 'x-content-type-options': 'nosniff' });
    fs.createReadStream(file).pipe(res);
  });
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(httpError(413, 'Request too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(httpError(400, 'Body must be JSON')); }
    });
    req.on('error', reject);
  });
}
function sanitizeImages(list) {
  return (Array.isArray(list) ? list : []).filter(i => i && /^image\/(png|jpeg|webp|gif)$/.test(i.mediaType) && typeof i.data === 'string')
    .map(i => ({ mediaType: i.mediaType, data: i.data.replace(/^data:[^,]+,/, '') }));
}

// Standalone dev mode: node core/server.js [--port 5173]
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const portArg = process.argv.indexOf('--port');
  const devRoot = path.join(ROOT, '.devdata');
  const s = await startServer({ dataDir: path.join(devRoot, 'data'), configDir: path.join(devRoot, 'config'),
    port: portArg > 0 ? Number(process.argv[portArg + 1]) : 5180, token: process.env.FEEDLOOM_TOKEN });
  console.log(`Feedloom dev server: ${s.url}`);
}
