// FreshRSS sync over the Google Reader API (also works with Miniflux and other GReader-compatible servers).
//
// When sync is on, the server is the source of truth for subscriptions and read/starred state, and it
// fetches the feeds. Feedloom keeps a local mirror so reading works offline. Local read/star changes are
// queued in the database and pushed on the next sync; filter rules, tags, hidden items, full text and
// looks stay local.
import { finishItem } from './parse.js';
import { compileRules, discover } from './feeds.js';

const STATE = 'user/-/state/com.google/';
const READ = `${STATE}read`;
const STARRED = `${STATE}starred`;
const READING_LIST = `${STATE}reading-list`;
const LABEL = 'user/-/label/';
const DEFAULT_FOLDERS = /^(uncategori[sz]ed|non classé|sans catégorie|unkategorisiert|sin categoría|未分類)$/i;
const FIRST_SYNC_DAYS = 30;
const MAX_ITEMS_PER_SYNC = 5000;
const MAX_FETCH_MISSING = 3000;
const TIMEOUT = 30000;

export const DEFAULT_SYNC = { provider: 'freshrss', enabled: false, url: '', username: '', intervalMin: 5 };

export function apiBase(url) {
  let s = String(url || '').trim();
  if (!s) throw new Error('Enter your FreshRSS address');
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  s = s.replace(/\/+$/, '');
  if (/\/api\/greader\.php$/i.test(s)) return s;
  if (/\/api$/i.test(s)) return `${s}/greader.php`;
  if (/\/p$/i.test(s)) return `${s}/api/greader.php`;
  return `${s}/api/greader.php`;
}

// GReader item ids come as 'tag:google.com,2005:reader/item/<16 hex>'; id lists use 64-bit decimals.
export function hexToDec(id) {
  const hex = String(id).split('/').pop();
  if (/^\d+$/.test(hex) && !/^0/.test(hex) && hex.length !== 16) return hex;
  return BigInt('0x' + hex).toString();
}

function friendly(e, base) {
  const m = String(e?.message || e);
  if (e?.status === 401 || e?.status === 403) return 'FreshRSS rejected the login. Check the username and the API password (not your normal password), and that API access is enabled.';
  if (e?.status === 404) return `No Google Reader API at ${base}. Check the address, and that API access is enabled in FreshRSS (Administration → Authentication).`;
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|timeout|aborted|network/i.test(m + (e?.cause?.code || ''))) return `Can't reach ${base}. Is the server up, and is this computer on the same network/tailnet?`;
  if (/certificate|self.signed|CERT/i.test(m + (e?.cause?.code || ''))) return `The server's HTTPS certificate isn't trusted (${e?.cause?.code || m}). Use a trusted certificate, or plain http:// inside your tailnet.`;
  return m;
}

export class SyncService {
  constructor({ store, config, secrets, emit }) {
    Object.assign(this, { store, config, secrets, emit: emit || (() => {}) });
    this.auth = null; this.token = null;
    this.running = null; this.flushTimer = null; this.timer = null;
    this.lastError = null;
    // Local read/star changes on synced items are queued, then pushed shortly after.
    store.onFlags = (ids, flags) => {
      if (!this.enabled()) return;
      const rows = store.remoteIdsFor(ids);
      if (!rows.length) return;
      const ops = [];
      for (const r of rows) {
        if (flags.read !== undefined) ops.push({ remoteId: r.remote_id, tag: 'read', value: !!flags.read });
        if (flags.starred !== undefined) ops.push({ remoteId: r.remote_id, tag: 'starred', value: !!flags.starred });
      }
      store.queueOps(ops);
      clearTimeout(this.flushTimer);
      this.flushTimer = setTimeout(() => this.flush().catch(() => {}), 1500);
    };
  }

  settings() { return { ...DEFAULT_SYNC, ...(this.config.settings().sync || {}) }; }
  enabled() { const s = this.settings(); return !!(s.enabled && s.url && s.username); }
  saveSettings(patch) { this.config.updateSettings({ sync: { ...this.settings(), ...patch } }); }
  password() { return this.secrets.get('sync:freshrss'); }

  status() {
    const s = this.settings();
    return {
      enabled: this.enabled(), url: s.url, username: s.username, hasPassword: !!this.password(),
      lastSync: Number(this.store.kvGet('sync:lastSync')) || null, lastError: this.lastError,
      running: !!this.running, pending: this.store.queuedOps().length, localOnly: this.enabled() ? this.store.localOnlyFeeds().length : 0,
    };
  }
  emitStatus() { this.emit('sync:status', this.status()); }

  // ---------------- HTTP ----------------
  async login(creds = {}) {
    const s = this.settings();
    const base = apiBase(creds.url ?? s.url);
    const username = creds.username ?? s.username;
    const password = creds.password || this.password();
    if (!username || !password) throw new Error('Enter your FreshRSS username and API password');
    let res;
    try {
      res = await fetch(`${base}/accounts/ClientLogin`, { method: 'POST', signal: AbortSignal.timeout(TIMEOUT),
        headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ Email: username, Passwd: password }) });
    } catch (e) { throw new Error(friendly(e, base)); }
    const text = await res.text();
    if (!res.ok) throw new Error(friendly({ status: res.status, message: text.slice(0, 200) }, base));
    const auth = text.match(/^Auth=(.+)$/m)?.[1]?.trim();
    if (!auth) throw new Error(`Unexpected login reply from ${base}. Is this a FreshRSS/Google Reader API address?`);
    return { base, auth };
  }

  async request(method, path, { query, form, json = true, retry = true } = {}) {
    if (!this.auth) this.auth = await this.login();
    const { base, auth } = this.auth;
    const qs = query ? '?' + new URLSearchParams(query.flatMap(([k, v]) => [].concat(v).map(x => [k, String(x)]))) : '';
    let res;
    try {
      res = await fetch(`${base}${path}${qs}`, { method, signal: AbortSignal.timeout(TIMEOUT),
        headers: { Authorization: `GoogleLogin auth=${auth}`, ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
        body: form ? new URLSearchParams(form.flatMap(([k, v]) => [].concat(v).map(x => [k, String(x)]))) : undefined });
    } catch (e) { throw new Error(friendly(e, base)); }
    if (res.status === 401 && retry) { this.auth = null; this.token = null; return this.request(method, path, { query, form, json, retry: false }); }
    const text = await res.text();
    if (!res.ok) throw Object.assign(new Error(friendly({ status: res.status, message: text.slice(0, 300) || res.statusText }, base)), { status: res.status });
    if (!json) return text;
    try { return JSON.parse(text); } catch { throw new Error(`FreshRSS returned something that isn't JSON for ${path}`); }
  }
  get(path, query) { return this.request('GET', path, { query: [...(query || []), ['output', 'json']] }); }
  async post(path, form) {
    if (!this.token) this.token = (await this.request('GET', '/reader/api/0/token', { json: false })).trim();
    try { return await this.request('POST', path, { form: [...form, ['T', this.token]], json: false }); }
    catch (e) { if (e.status === 401) this.token = null; throw e; }
  }

  // ---------------- setup ----------------
  async test({ url, username, password }) {
    const { base, auth } = await this.login({ url, username, password });
    const r = await fetch(`${base}/reader/api/0/subscription/list?output=json`, { headers: { Authorization: `GoogleLogin auth=${auth}` }, signal: AbortSignal.timeout(TIMEOUT) });
    if (!r.ok) throw new Error(friendly({ status: r.status, message: await r.text() }, base));
    const j = await r.json();
    return { ok: true, api: base, feeds: (j.subscriptions || []).length };
  }

  /** localFeeds: 'push' adds Feedloom-only feeds to FreshRSS; 'drop' removes them from Feedloom. */
  async enable({ url, username, password, localFeeds = 'push' }) {
    await this.test({ url, username, password: password || this.password() });
    if (password) await this.secrets.set('sync:freshrss', password);
    this.saveSettings({ enabled: true, url: String(url).trim(), username: String(username).trim() });
    this.auth = null; this.token = null; this.lastError = null;
    this.store.kvSet('sync:lastSync', null);
    // Link local feeds that FreshRSS already has, so their articles merge instead of duplicating.
    const subs = (await this.get('/reader/api/0/subscription/list')).subscriptions || [];
    const byUrl = new Map(subs.map(s => [normUrl(s.url), s]));
    const pushed = []; const failed = []; let dropped = 0;
    for (const f of this.store.localOnlyFeeds()) {
      const match = byUrl.get(normUrl(f.url));
      if (match) { this.store.setFeedRemote(f.id, match.id); continue; }
      if (localFeeds === 'drop') { this.store.deleteFeed(f.id); dropped++; continue; }
      try { const rid = await this.quickAdd(f.url, f.folder); this.store.setFeedRemote(f.id, rid); pushed.push(f.url); }
      catch (e) { failed.push({ url: f.url, error: e.message }); this.store.updateFeed(f.id, { last_error: `Not in FreshRSS: ${e.message}` }); }
    }
    const result = await this.syncNow({ full: true });
    return { ...result, pushed: pushed.length, failed, dropped };
  }

  disable() {
    this.saveSettings({ enabled: false });
    this.stop(); this.auth = null; this.token = null;
    this.emitStatus();
    this.emit('feeds:changed');
  }

  async forget() { this.disable(); await this.secrets.set('sync:freshrss', ''); this.saveSettings({ url: '', username: '' }); this.emitStatus(); }

  // ---------------- feed management (used by FeedService when sync is on) ----------------
  async quickAdd(url, folder) {
    const r = JSON.parse(await this.post('/reader/api/0/subscription/quickadd', [['quickadd', url]]));
    if (!r.numResults || !r.streamId) throw new Error(r.error || 'FreshRSS could not add this feed');
    if (folder) await this.post('/reader/api/0/subscription/edit', [['ac', 'edit'], ['s', r.streamId], ['a', LABEL + folder]]);
    return r.streamId;
  }
  async subscribe(input, { folder } = {}) {
    let url = String(input).trim();
    // Resolve site → feed locally when we can; FreshRSS can also discover on its own.
    try { url = (await discover(input))[0].url; } catch {}
    const rid = await this.quickAdd(url, folder);
    await this.syncNow();
    const feed = this.store.getFeedByRemote(rid);
    if (!feed) throw new Error('Added to FreshRSS, but it did not show up yet. Try syncing again in a moment.');
    return { feed, added: feed ? this.store.listItems({ view: 'feed', feedId: feed.id, limit: 500 }).length : 0 };
  }
  async editFeed(feed, { title, folder }) {
    if (!feed.remote_id) return;
    const form = [['ac', 'edit'], ['s', feed.remote_id]];
    if (title !== undefined && title) form.push(['t', title]);
    if (folder !== undefined) {
      form.push(['a', LABEL + (folder || '')]);
      if (feed.folder) form.push(['r', LABEL + feed.folder]);
    }
    await this.post('/reader/api/0/subscription/edit', form);
  }
  async unsubscribe(feed) {
    if (feed.remote_id) await this.post('/reader/api/0/subscription/edit', [['ac', 'unsubscribe'], ['s', feed.remote_id]]);
  }
  async renameFolder(from, to) {
    await this.post('/reader/api/0/rename-tag', [['s', LABEL + from], ['dest', LABEL + to]]);
  }
  async importList(list) {
    const added = []; const failed = [];
    const queue = [...list];
    await Promise.all(Array.from({ length: 3 }, async () => {
      while (queue.length) {
        const f = queue.shift();
        if (this.store.getFeedByUrl(f.url)) continue;
        try { await this.quickAdd(f.url, f.folder); added.push(f.url); } catch (e) { failed.push({ url: f.url, error: e.message }); }
      }
    }));
    await this.syncNow();
    return { added: added.length, failed };
  }

  // ---------------- push ----------------
  async flush() {
    if (!this.enabled()) return 0;
    const ops = this.store.queuedOps();
    if (!ops.length) return 0;
    const groups = new Map();
    for (const o of ops) { const k = `${o.tag}:${o.value}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(o); }
    let sent = 0;
    for (const [k, list] of groups) {
      const [tag, value] = k.split(':');
      const stateTag = tag === 'read' ? READ : STARRED;
      for (let i = 0; i < list.length; i += 200) {
        const batch = list.slice(i, i + 200);
        await this.post('/reader/api/0/edit-tag', [['i', batch.map(o => o.remote_id)], [value === '1' ? 'a' : 'r', stateTag]]);
        this.store.dequeueOps(batch);
        sent += batch.length;
      }
    }
    this.emitStatus();
    return sent;
  }

  // ---------------- pull ----------------
  syncNow(opts = {}) {
    if (!this.enabled()) return Promise.resolve({ added: 0, errors: [], checked: 0, skipped: true });
    if (this.running) return this.running;
    this.running = this._sync(opts).then((r) => {
      this.lastError = null; return r;
    }, (e) => {
      this.lastError = e.message; this.emit('refresh:done', { added: 0, errors: 1, checked: 0, sync: true, error: e.message });
      return { added: 0, errors: [{ feed: 'FreshRSS', error: e.message }], checked: 0 };
    }).finally(() => { this.running = null; this.emitStatus(); });
    this.emitStatus();
    return this.running;
  }

  async _sync({ full = false } = {}) {
    try { await this.flush(); } catch (e) { if (/reach|rejected/.test(e.message)) throw e; }
    const started = Date.now();
    // 1. subscriptions
    const subs = (await this.get('/reader/api/0/subscription/list')).subscriptions || [];
    const feedByRemote = this.syncFeeds(subs);
    // 2. new and changed articles
    const last = full ? null : Number(this.store.kvGet('sync:lastSync')) || null;
    const since = last ? Math.floor(last / 1000) - 3600 : Math.floor(Date.now() / 1000) - FIRST_SYNC_DAYS * 86400;
    let added = 0;
    const pending = this.store.pendingRemoteIds();
    const rulesFor = new Map();
    const ruleOps = [];
    const ingest = (items) => {
      const byFeed = new Map();
      for (const raw of items) {
        const it = normalizeItem(raw);
        const feed = feedByRemote.get(it.feedRemote);
        if (!feed) continue;
        if (!byFeed.has(feed.id)) byFeed.set(feed.id, { feed, items: [] });
        byFeed.get(feed.id).items.push(it);
      }
      for (const { feed, items: list } of byFeed.values()) {
        if (!rulesFor.has(feed.id)) rulesFor.set(feed.id, compileRules(this.config.rules(), feed));
        const r = this.store.upsertRemoteItems(feed.id, list, rulesFor.get(feed.id), pending);
        added += r.added.length;
        // Queue rule actions right away so the state reconciliation below treats them as pending local changes.
        const ops = [];
        for (const c of r.ruleChanges) {
          if (c.read !== undefined) ops.push({ remoteId: c.remoteId, tag: 'read', value: c.read });
          if (c.starred !== undefined) ops.push({ remoteId: c.remoteId, tag: 'starred', value: c.starred });
        }
        if (ops.length) { this.store.queueOps(ops); ruleOps.push(...ops); }
      }
    };
    await this.pageContents('/reader/api/0/stream/contents/reading-list', [['ot', since]], MAX_ITEMS_PER_SYNC, ingest);
    if (!last) await this.pageContents(`/reader/api/0/stream/contents/${STARRED}`, [], 2000, ingest);
    // 3. read/starred state for everything we hold, and any unread/starred articles we're missing
    const unread = await this.pageIds([['s', READING_LIST], ['xt', READ]], 50000);
    const starred = await this.pageIds([['s', STARRED]], 20000);
    const missing = [...new Set([...unread, ...starred])].filter(id => !this.store.hasRemoteItem(id)).slice(0, MAX_FETCH_MISSING);
    for (let i = 0; i < missing.length; i += 250) {
      const j = JSON.parse(await this.post('/reader/api/0/stream/items/contents', [['i', missing.slice(i, i + 250)]]));
      ingest(j.items || []);
    }
    const pendingNow = this.store.pendingRemoteIds();
    const changes = [];
    for (const row of this.store.remoteItemStates()) {
      if (pendingNow.has(row.remote_id)) continue;
      const read = !unread.has(row.remote_id); const star = starred.has(row.remote_id);
      if (!!row.read !== read || !!row.starred !== star) changes.push({ id: row.id, read, starred: star });
    }
    this.store.applyRemoteState(changes);
    // 4. tell the server about rule actions (e.g. "mark read" rules) on new articles
    if (ruleOps.length) await this.flush().catch(() => {});
    this.store.prune(this.config.settings().retentionDays ?? 90);
    this.store.kvSet('sync:lastSync', started);
    const result = { added, errors: [], checked: subs.length, sync: true, stateChanges: changes.length };
    this.emit('feeds:changed');
    this.emit('refresh:done', result);
    if (added && last) this.emit('items:new', { count: added }); // first sync: the UI reloads itself
    return result;
  }

  syncFeeds(subs) {
    const seen = new Set(); const byRemote = new Map();
    for (const s of subs) {
      seen.add(s.id);
      const label = s.categories?.[0]?.label || '';
      const folder = label && !DEFAULT_FOLDERS.test(label) ? label : null;
      let feed = this.store.getFeedByRemote(s.id);
      if (!feed) {
        const local = s.url && this.store.getFeedByUrl(s.url);
        if (local && !local.remote_id) { this.store.setFeedRemote(local.id, s.id); feed = this.store.getFeed(local.id); }
        else if (!local) feed = this.store.addFeed({ url: s.url || `freshrss:${s.id}`, title: s.title, siteUrl: s.htmlUrl, folder });
        else feed = local;
        this.store.setFeedRemote(feed.id, s.id);
      }
      feed = this.store.updateFeed(feed.id, { title: s.title || feed.title, folder, site_url: s.htmlUrl || feed.site_url,
        favicon: s.iconUrl || feed.favicon, last_error: null, error_count: 0 });
      byRemote.set(s.id, feed);
    }
    // Feeds removed on the server (from another device or the web UI) are removed here too.
    for (const f of this.store.listFeeds()) if (f.remote_id && !seen.has(f.remote_id)) this.store.deleteFeed(f.id);
    return byRemote;
  }

  async pageContents(path, query, cap, onItems) {
    let c = null; let total = 0;
    do {
      const j = await this.get(path, [...query, ['n', 1000], ...(c ? [['c', c]] : [])]);
      const items = j.items || [];
      onItems(items);
      total += items.length;
      c = j.continuation || null;
    } while (c && total < cap);
  }

  async pageIds(query, cap) {
    const out = new Set(); let c = null;
    do {
      const j = await this.get('/reader/api/0/stream/items/ids', [...query, ['n', 10000], ...(c ? [['c', c]] : [])]);
      for (const r of j.itemRefs || []) out.add(String(r.id));
      c = j.continuation || null;
    } while (c && out.size < cap);
    return out;
  }

  // ---------------- scheduling ----------------
  start() {
    this.stop();
    if (!this.enabled()) return;
    const every = Math.max(1, Number(this.settings().intervalMin) || 5) * 60e3;
    setTimeout(() => this.syncNow().catch(() => {}), 1500);
    this.timer = setInterval(() => this.syncNow().catch(() => {}), every);
  }
  stop() { clearInterval(this.timer); this.timer = null; }
}

function normUrl(u) { return String(u || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase(); }

/** Google Reader item → the same shape the local parser produces, plus sync fields. */
export function normalizeItem(raw) {
  const cats = (raw.categories || []).map(String);
  const url = raw.canonical?.[0]?.href || raw.alternate?.[0]?.href || null;
  const html = raw.content?.content ?? raw.summary?.content ?? '';
  const encs = raw.enclosure || [];
  const media = encs.find(e => /^(audio|video)\//.test(e.type || '')) || null;
  const image = encs.find(e => /^image/.test(e.type || '') || e.type === 'image');
  let enclosure = media ? { url: media.href, type: media.type } : null;
  const yt = url && url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/)([\w-]{6,})/);
  if (!enclosure && yt) enclosure = { url: `https://www.youtube-nocookie.com/embed/${yt[1]}`, type: 'video/youtube' };
  const published = raw.published ? raw.published * 1000 : raw.timestampUsec ? Math.floor(Number(raw.timestampUsec) / 1000) : null;
  const it = finishItem({
    guid: null, url, title: raw.title || '', author: raw.author || '', published,
    summary: '', content: html, image: image?.href || null, enclosure,
    categories: cats.filter(c => !c.startsWith('user/')),
  }, raw.origin?.htmlUrl || url || undefined);
  return { ...it, remoteId: hexToDec(raw.id), feedRemote: raw.origin?.streamId,
    read: cats.includes(READ), starred: cats.includes(STARRED) };
}
