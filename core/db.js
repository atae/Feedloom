// SQLite storage (node:sqlite, built into Node 22+/Electron 45+), with FTS5 search.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS feeds (
  id INTEGER PRIMARY KEY,
  url TEXT NOT NULL UNIQUE,
  site_url TEXT,
  title TEXT,
  custom_title TEXT,
  folder TEXT,
  favicon TEXT,
  etag TEXT,
  last_modified TEXT,
  last_fetched INTEGER,
  last_error TEXT,
  error_count INTEGER NOT NULL DEFAULT 0,
  interval_min INTEGER,
  full_text INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY,
  feed_id INTEGER NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
  guid TEXT NOT NULL,
  url TEXT,
  title TEXT,
  author TEXT,
  published INTEGER,
  summary TEXT,
  content TEXT,
  full_content TEXT,
  image TEXT,
  enclosure_url TEXT,
  enclosure_type TEXT,
  categories TEXT,
  tags TEXT NOT NULL DEFAULT '',
  read INTEGER NOT NULL DEFAULT 0,
  starred INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE(feed_id, guid)
);
CREATE INDEX IF NOT EXISTS items_feed_pub ON items(feed_id, published DESC);
CREATE INDEX IF NOT EXISTS items_pub ON items(published DESC);
CREATE INDEX IF NOT EXISTS items_unread ON items(read, hidden);

CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(
  title, summary, author, content='items', content_rowid='id', tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS items_ai AFTER INSERT ON items BEGIN
  INSERT INTO items_fts(rowid, title, summary, author) VALUES (new.id, new.title, new.summary, new.author);
END;
CREATE TRIGGER IF NOT EXISTS items_ad AFTER DELETE ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, title, summary, author) VALUES ('delete', old.id, old.title, old.summary, old.author);
END;
CREATE TRIGGER IF NOT EXISTS items_au AFTER UPDATE OF title, summary, author ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, title, summary, author) VALUES ('delete', old.id, old.title, old.summary, old.author);
  INSERT INTO items_fts(rowid, title, summary, author) VALUES (new.id, new.title, new.summary, new.author);
END;
`;

// Columns and tables added after v0.1 — applied to existing databases on open.
function migrate(db) {
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
  if (!cols('feeds').includes('remote_id')) db.exec('ALTER TABLE feeds ADD COLUMN remote_id TEXT');
  if (!cols('items').includes('remote_id')) db.exec('ALTER TABLE items ADD COLUMN remote_id TEXT');
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS feeds_remote ON feeds(remote_id) WHERE remote_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS items_remote ON items(remote_id) WHERE remote_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS sync_queue (
      remote_id TEXT NOT NULL, tag TEXT NOT NULL, value INTEGER NOT NULL, created INTEGER NOT NULL,
      PRIMARY KEY (remote_id, tag));
    CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);`);
}

export function openDb(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'feedloom.db'));
  db.exec(SCHEMA);
  migrate(db);
  return new Store(db);
}

const LIST_COLS = `i.id, i.feed_id, i.url, i.title, i.author, i.published, i.summary, i.image,
  i.enclosure_url, i.enclosure_type, i.tags, i.read, i.starred,
  COALESCE(f.custom_title, f.title, f.url) AS feed_title, f.favicon AS feed_favicon, f.folder AS feed_folder`;

export class Store {
  constructor(db) { this.db = db; this.onFlags = null; }

  tx(fn) {
    this.db.exec('BEGIN');
    try { const r = fn(); this.db.exec('COMMIT'); return r; }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  // ---------- feeds ----------
  listFeeds() {
    return this.db.prepare(`
      SELECT f.*, COALESCE(f.custom_title, f.title, f.url) AS display_title,
        (SELECT COUNT(*) FROM items i WHERE i.feed_id = f.id AND i.read = 0 AND i.hidden = 0) AS unread,
        (SELECT COUNT(*) FROM items i WHERE i.feed_id = f.id) AS total
      FROM feeds f ORDER BY COALESCE(f.folder, ''), LOWER(COALESCE(f.custom_title, f.title, f.url))`).all();
  }
  getFeed(id) { return this.db.prepare('SELECT * FROM feeds WHERE id = ?').get(id); }
  getFeedByUrl(url) { return this.db.prepare('SELECT * FROM feeds WHERE url = ?').get(url); }
  addFeed({ url, title = null, siteUrl = null, folder = null }) {
    const r = this.db.prepare(`INSERT INTO feeds (url, title, site_url, folder, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run(url, title, siteUrl, folder || null, Date.now());
    return this.getFeed(Number(r.lastInsertRowid));
  }
  updateFeed(id, patch) {
    const allowed = ['url', 'site_url', 'title', 'custom_title', 'folder', 'favicon', 'etag', 'last_modified',
      'last_fetched', 'last_error', 'error_count', 'interval_min', 'full_text', 'remote_id'];
    const keys = Object.keys(patch).filter(k => allowed.includes(k));
    if (!keys.length) return this.getFeed(id);
    const vals = keys.map(k => patch[k] === undefined ? null : patch[k]);
    this.db.prepare(`UPDATE feeds SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`).run(...vals, id);
    return this.getFeed(id);
  }
  deleteFeed(id) { this.db.prepare('DELETE FROM feeds WHERE id = ?').run(id); }
  renameFolder(from, to) { this.db.prepare('UPDATE feeds SET folder = ? WHERE folder = ?').run(to || null, from); }

  // ---------- items ----------
  insertItems(feedId, items, applyRules) {
    const exists = this.db.prepare('SELECT id FROM items WHERE feed_id = ? AND guid = ?');
    const ins = this.db.prepare(`INSERT INTO items (feed_id, guid, url, title, author, published, summary, content,
      image, enclosure_url, enclosure_type, categories, tags, read, starred, hidden, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const upd = this.db.prepare(`UPDATE items SET title = ?, summary = ?, content = ?, image = COALESCE(?, image) WHERE id = ?`);
    const added = [];
    const now = Date.now();
    this.tx(() => {
      for (const it of items) {
        const row = exists.get(feedId, it.guid);
        if (row) { upd.run(it.title, it.summary, it.content, it.image, row.id); continue; }
        const flags = applyRules ? applyRules(it) : {};
        const r = ins.run(feedId, it.guid, it.url, it.title, it.author, it.published ?? now, it.summary, it.content,
          it.image, it.enclosure?.url ?? null, it.enclosure?.type ?? null, JSON.stringify(it.categories || []),
          (flags.tags || []).join(','), flags.read ? 1 : 0, flags.starred ? 1 : 0, flags.hidden ? 1 : 0, now);
        added.push({ id: Number(r.lastInsertRowid), ...it, feed_id: feedId });
      }
    });
    return added;
  }

  /**
   * view: all | unread | starred | today | podcasts | feed | folder | tag
   */
  listItems({ view = 'all', feedId, folder, tag, unreadOnly = false, q, limit = 100, before, offset = 0 } = {}) {
    const where = ['i.hidden = 0'];
    const args = [];
    if (view === 'feed' && feedId != null) { where.push('i.feed_id = ?'); args.push(Number(feedId)); }
    if (view === 'folder') { where.push('COALESCE(f.folder, \'\') = ?'); args.push(folder || ''); }
    if (view === 'tag' && tag) { where.push("(',' || i.tags || ',') LIKE ?"); args.push(`%,${tag},%`); }
    if (view === 'starred') where.push('i.starred = 1');
    if (view === 'today') { where.push('i.published >= ?'); args.push(Date.now() - 24 * 3600e3); }
    if (view === 'podcasts') where.push("i.enclosure_url IS NOT NULL AND (i.enclosure_type LIKE 'audio/%' OR i.enclosure_type LIKE 'video/%')");
    if (view === 'unread' || unreadOnly) where.push('i.read = 0');
    if (before) { where.push('i.published < ?'); args.push(Number(before)); }
    let from = 'items i JOIN feeds f ON f.id = i.feed_id';
    if (q && q.trim()) {
      from += ' JOIN items_fts s ON s.rowid = i.id';
      where.push('items_fts MATCH ?');
      args.push(toFtsQuery(q));
    }
    const sql = `SELECT ${LIST_COLS} FROM ${from} WHERE ${where.join(' AND ')}
      ORDER BY i.published DESC, i.id DESC LIMIT ? OFFSET ?`;
    return this.db.prepare(sql).all(...args, Math.min(Number(limit) || 100, 500), Number(offset) || 0);
  }

  getItem(id) {
    return this.db.prepare(`SELECT i.*, COALESCE(f.custom_title, f.title, f.url) AS feed_title,
      f.site_url AS feed_site_url, f.favicon AS feed_favicon, f.full_text AS feed_full_text
      FROM items i JOIN feeds f ON f.id = i.feed_id WHERE i.id = ?`).get(id);
  }
  setFlags(ids, { read, starred, hidden }) {
    const list = [].concat(ids).map(Number).filter(Boolean);
    if (!list.length) return 0;
    const sets = []; const vals = [];
    if (read !== undefined) { sets.push('read = ?'); vals.push(read ? 1 : 0); }
    if (starred !== undefined) { sets.push('starred = ?'); vals.push(starred ? 1 : 0); }
    if (hidden !== undefined) { sets.push('hidden = ?'); vals.push(hidden ? 1 : 0); }
    if (!sets.length) return 0;
    const r = this.db.prepare(`UPDATE items SET ${sets.join(', ')} WHERE id IN (${list.map(() => '?').join(',')})`)
      .run(...vals, ...list);
    if (read !== undefined || starred !== undefined) this.onFlags?.(list, { read, starred });
    return Number(r.changes);
  }
  markAllRead({ view, feedId, folder, tag, olderThan }) {
    // reuse listItems filters through a subquery on ids
    const rows = this.listItems({ view, feedId, folder, tag, unreadOnly: true, limit: 500 });
    let total = 0; let batch = rows;
    while (batch.length) {
      const ids = batch.filter(r => !olderThan || r.published < olderThan).map(r => r.id);
      if (!ids.length) break;
      total += this.setFlags(ids, { read: true });
      if (batch.length < 500) break;
      batch = this.listItems({ view, feedId, folder, tag, unreadOnly: true, limit: 500 });
    }
    return total;
  }
  setFullContent(id, html) { this.db.prepare('UPDATE items SET full_content = ? WHERE id = ?').run(html, id); }
  counts() {
    const c = this.db.prepare(`SELECT
      SUM(CASE WHEN read = 0 AND hidden = 0 THEN 1 ELSE 0 END) AS unread,
      SUM(CASE WHEN starred = 1 THEN 1 ELSE 0 END) AS starred,
      SUM(CASE WHEN read = 0 AND hidden = 0 AND published >= ? THEN 1 ELSE 0 END) AS today,
      SUM(CASE WHEN hidden = 0 AND read = 0 AND enclosure_url IS NOT NULL AND (enclosure_type LIKE 'audio/%' OR enclosure_type LIKE 'video/%') THEN 1 ELSE 0 END) AS podcasts,
      COUNT(*) AS total FROM items`).get(Date.now() - 24 * 3600e3);
    const tagRows = this.db.prepare("SELECT tags FROM items WHERE tags != '' AND hidden = 0").all();
    const tags = {};
    for (const r of tagRows) for (const t of r.tags.split(',')) if (t) tags[t] = (tags[t] || 0) + 1;
    return { ...c, tags };
  }
  // ---------- sync support ----------
  kvGet(k) { return this.db.prepare('SELECT v FROM kv WHERE k = ?').get(k)?.v ?? null; }
  kvSet(k, v) { this.db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v == null ? null : String(v)); }
  getFeedByRemote(rid) { return this.db.prepare('SELECT * FROM feeds WHERE remote_id = ?').get(rid); }
  setFeedRemote(id, rid) { this.db.prepare('UPDATE feeds SET remote_id = ? WHERE id = ?').run(rid, id); }
  localOnlyFeeds() { return this.db.prepare('SELECT * FROM feeds WHERE remote_id IS NULL').all(); }
  remoteIdsFor(ids) {
    const list = [].concat(ids).map(Number).filter(Boolean);
    if (!list.length) return [];
    return this.db.prepare(`SELECT id, remote_id FROM items WHERE remote_id IS NOT NULL AND id IN (${list.map(() => '?').join(',')})`).all(...list);
  }
  remoteItemStates() { return this.db.prepare('SELECT id, remote_id, read, starred FROM items WHERE remote_id IS NOT NULL').all(); }
  hasRemoteItem(rid) { return !!this.db.prepare('SELECT 1 FROM items WHERE remote_id = ?').get(rid); }

  /**
   * Insert or update items that came from the sync server. Each item: normalized fields plus
   * remoteId, read, starred. Server read/star state is applied unless a local change is still queued.
   * Returns { added, ruleChanges: [{remoteId, read?, starred?}] } — rule actions the server must be told about.
   */
  upsertRemoteItems(feedId, items, applyRules, pending = new Set()) {
    const byRemote = this.db.prepare('SELECT id FROM items WHERE remote_id = ?');
    const byUrl = this.db.prepare('SELECT id FROM items WHERE feed_id = ? AND url = ? AND remote_id IS NULL');
    const byGuid = this.db.prepare('SELECT id FROM items WHERE feed_id = ? AND guid = ?');
    const ins = this.db.prepare(`INSERT INTO items (feed_id, guid, url, title, author, published, summary, content,
      image, enclosure_url, enclosure_type, categories, tags, read, starred, hidden, created_at, remote_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const upd = this.db.prepare(`UPDATE items SET remote_id = ?, title = ?, summary = ?, content = ?, image = COALESCE(?, image),
      enclosure_url = COALESCE(?, enclosure_url), enclosure_type = COALESCE(?, enclosure_type) WHERE id = ?`);
    const updState = this.db.prepare('UPDATE items SET read = ?, starred = ? WHERE id = ?');
    const added = []; const ruleChanges = [];
    const now = Date.now();
    this.tx(() => {
      for (const it of items) {
        const row = byRemote.get(it.remoteId) || (it.url && byUrl.get(feedId, it.url)) || byGuid.get(feedId, `gr:${it.remoteId}`);
        if (row) {
          upd.run(it.remoteId, it.title, it.summary, it.content, it.image, it.enclosure?.url ?? null, it.enclosure?.type ?? null, row.id);
          if (!pending.has(it.remoteId)) updState.run(it.read ? 1 : 0, it.starred ? 1 : 0, row.id);
          continue;
        }
        const flags = applyRules ? applyRules(it) : {};
        const read = it.read || !!flags.read; const starred = it.starred || !!flags.starred;
        if (read !== it.read || starred !== it.starred) ruleChanges.push({ remoteId: it.remoteId, ...(read !== it.read ? { read } : {}), ...(starred !== it.starred ? { starred } : {}) });
        const r = ins.run(feedId, `gr:${it.remoteId}`, it.url, it.title, it.author, it.published ?? now, it.summary, it.content,
          it.image, it.enclosure?.url ?? null, it.enclosure?.type ?? null, JSON.stringify(it.categories || []),
          (flags.tags || []).join(','), read ? 1 : 0, starred ? 1 : 0, flags.hidden ? 1 : 0, now, it.remoteId);
        added.push({ id: Number(r.lastInsertRowid), feed_id: feedId });
      }
    });
    return { added, ruleChanges };
  }
  // Apply server read/star state to many items at once (ids are local item ids). No onFlags callback: this IS the sync.
  applyRemoteState(changes) {
    const st = this.db.prepare('UPDATE items SET read = ?, starred = ? WHERE id = ?');
    this.tx(() => { for (const c of changes) st.run(c.read ? 1 : 0, c.starred ? 1 : 0, c.id); });
  }
  queueOps(ops) {
    const st = this.db.prepare(`INSERT INTO sync_queue (remote_id, tag, value, created) VALUES (?, ?, ?, ?)
      ON CONFLICT(remote_id, tag) DO UPDATE SET value = excluded.value, created = excluded.created`);
    const now = Date.now();
    this.tx(() => { for (const o of ops) st.run(o.remoteId, o.tag, o.value ? 1 : 0, now); });
  }
  queuedOps() { return this.db.prepare('SELECT remote_id, tag, value FROM sync_queue ORDER BY created').all(); }
  dequeueOps(ops) {
    const st = this.db.prepare('DELETE FROM sync_queue WHERE remote_id = ? AND tag = ? AND value = ?');
    this.tx(() => { for (const o of ops) st.run(o.remote_id, o.tag, o.value); });
  }
  pendingRemoteIds() { return new Set(this.db.prepare('SELECT DISTINCT remote_id FROM sync_queue').all().map(r => r.remote_id)); }

  prune(retentionDays) {
    if (!retentionDays || retentionDays <= 0) return 0;
    const cutoff = Date.now() - retentionDays * 86400e3;
    const r = this.db.prepare('DELETE FROM items WHERE starred = 0 AND read = 1 AND published < ?').run(cutoff);
    return Number(r.changes);
  }
}

// Turn free text into a safe FTS5 query: each word becomes a prefix term.
export function toFtsQuery(q) {
  const terms = String(q).match(/[\p{L}\p{N}_]+/gu) || [];
  if (!terms.length) return '""';
  return terms.map(t => `"${t}"*`).join(' ');
}
