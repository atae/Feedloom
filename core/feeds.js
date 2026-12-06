// Fetching, subscribing, refreshing and full-text extraction.
import { parseFeed, discoverFeeds, detectKind } from './parse.js';
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';

const UA = 'Feedloom/1.0 (+https://github.com/) RSS reader';
const TIMEOUT = 20000;

async function get(url, { etag, lastModified, accept } = {}) {
  const headers = { 'User-Agent': UA, Accept: accept || 'application/rss+xml, application/atom+xml, application/feed+json, application/json, application/xml;q=0.9, text/xml;q=0.9, text/html;q=0.8, */*;q=0.5' };
  if (etag) headers['If-None-Match'] = etag;
  if (lastModified) headers['If-Modified-Since'] = lastModified;
  const res = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT) });
  if (res.status === 304) return { notModified: true, url: res.url || url };
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`.trim());
  const body = await res.text();
  return { body, url: res.url || url, contentType: res.headers.get('content-type') || '',
    etag: res.headers.get('etag'), lastModified: res.headers.get('last-modified') };
}

function normalizeInput(input) {
  let s = String(input || '').trim();
  if (!s) throw new Error('Enter a feed or site URL');
  if (s.startsWith('feed://')) s = 'https://' + s.slice(7);
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  return new URL(s).href;
}

/** Resolve a URL (feed or website) to one or more candidate feeds. */
export async function discover(input) {
  let url = normalizeInput(input);
  let r;
  try { r = await get(url); }
  catch (e) {
    // "example.com" was typed without a scheme and HTTPS failed: try plain HTTP before giving up.
    if (/^https?:\/\//i.test(String(input).trim())) throw e;
    url = url.replace(/^https:/, 'http:');
    r = await get(url);
  }
  const kind = detectKind(r.body, r.contentType);
  if (kind !== 'html') {
    const parsed = parseFeed(r.body, { url: r.url, contentType: r.contentType });
    return [{ url: r.url, title: parsed.title || r.url, items: parsed.items.length }];
  }
  const { feeds } = discoverFeeds(r.body, r.url);
  const results = [];
  for (const f of feeds.slice(0, 8)) {
    try {
      const fr = await get(f.url);
      const p = parseFeed(fr.body, { url: fr.url, contentType: fr.contentType });
      results.push({ url: fr.url, title: p.title || f.title || fr.url, items: p.items.length });
    } catch { if (!f.guess) results.push({ url: f.url, title: f.title || f.url, items: null, error: true }); }
    if (results.length && feeds[0].guess) break;
  }
  if (!results.length) throw new Error('No feed found on that page');
  return results;
}

export class FeedService {
  constructor(store, { getRules, getSettings, emit }) {
    this.store = store;
    this.getRules = getRules;
    this.getSettings = getSettings;
    this.emit = emit || (() => {});
    this.inflight = new Map();
    this.timer = null;
  }

  // When FreshRSS sync is on, the server owns subscriptions and fetching; these methods hand off to it.
  syncing() { return !!this.sync?.enabled(); }

  async subscribe(input, { folder } = {}) {
    if (this.syncing()) {
      const url0 = normalizeInput(input);
      const have = this.store.getFeedByUrl(url0);
      if (have?.remote_id) return { feed: have, existed: true };
      return this.sync.subscribe(input, { folder });
    }
    const url = normalizeInput(input);
    let target;
    let existing = this.store.getFeedByUrl(url);
    if (existing) return { feed: existing, existed: true };
    // If it's a site rather than a feed, pick the first discovered feed.
    const found = await discover(input);
    target = found[0].url;
    existing = this.store.getFeedByUrl(target);
    if (existing) return { feed: existing, existed: true };
    const feed = this.store.addFeed({ url: target, title: found[0].title, folder });
    const res = await this.refreshFeed(feed.id);
    return { feed: this.store.getFeed(feed.id), added: res.added, alternatives: found.slice(1) };
  }

  async refreshFeed(id, { force = false } = {}) {
    if (this.syncing()) { const r = await this.sync.syncNow(); return { added: r.added, error: r.errors?.[0]?.error }; }
    if (this.inflight.has(id)) return this.inflight.get(id);
    const p = this._refresh(id, force).finally(() => this.inflight.delete(id));
    this.inflight.set(id, p);
    return p;
  }

  async _refresh(id, force) {
    const feed = this.store.getFeed(id);
    if (!feed) return { added: 0 };
    try {
      const r = await get(feed.url, force ? {} : { etag: feed.etag, lastModified: feed.last_modified });
      if (r.notModified) {
        this.store.updateFeed(id, { last_fetched: Date.now(), last_error: null, error_count: 0 });
        return { added: 0 };
      }
      const parsed = parseFeed(r.body, { url: r.url, contentType: r.contentType });
      const rules = compileRules(this.getRules(), feed);
      const added = this.store.insertItems(id, parsed.items, rules);
      const patch = { last_fetched: Date.now(), last_error: null, error_count: 0, etag: r.etag, last_modified: r.lastModified };
      if (parsed.title && !feed.title) patch.title = parsed.title;
      if (parsed.siteUrl) patch.site_url = parsed.siteUrl;
      if (!feed.favicon) patch.favicon = faviconFor(parsed.siteUrl || r.url, parsed.image);
      this.store.updateFeed(id, patch);
      if (feed.full_text && added.length) this.extractMany(added.slice(0, 15).map(a => a.id));
      if (added.length) this.emit('items:new', { feedId: id, count: added.length });
      return { added: added.length };
    } catch (e) {
      this.store.updateFeed(id, { last_fetched: Date.now(), last_error: String(e.message || e), error_count: (feed.error_count || 0) + 1 });
      return { added: 0, error: String(e.message || e) };
    }
  }

  async refreshAll({ force = false, onlyDue = false } = {}) {
    if (this.syncing()) { if (onlyDue) return { added: 0, errors: [], checked: 0 }; return this.sync.syncNow(); }
    const settings = this.getSettings();
    const feeds = this.store.listFeeds();
    const now = Date.now();
    const due = feeds.filter(f => {
      if (!onlyDue || force) return true;
      const interval = (f.interval_min || settings.refreshMinutes || 30) * 60e3;
      const backoff = Math.min(2 ** Math.min(f.error_count, 6), 48); // failing feeds back off
      return !f.last_fetched || now - f.last_fetched >= interval * backoff;
    });
    let added = 0; const errors = [];
    const queue = [...due];
    const workers = Array.from({ length: Math.min(6, queue.length) }, async () => {
      while (queue.length) {
        const f = queue.shift();
        const r = await this.refreshFeed(f.id, { force });
        added += r.added || 0;
        if (r.error) errors.push({ feed: f.display_title, error: r.error });
      }
    });
    await Promise.all(workers);
    this.store.prune(settings.retentionDays ?? 90);
    this.emit('refresh:done', { added, errors: errors.length, checked: due.length });
    return { added, errors, checked: due.length };
  }

  startScheduler() {
    this.stopScheduler();
    const tick = () => this.refreshAll({ onlyDue: true }).catch(() => {});
    setTimeout(tick, 1500);
    this.timer = setInterval(tick, 60e3);
  }
  stopScheduler() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  async extract(itemId) {
    const item = this.store.getItem(itemId);
    if (!item?.url) throw new Error('This article has no link to fetch');
    if (item.full_content) return item.full_content;
    const r = await get(item.url, { accept: 'text/html,application/xhtml+xml' });
    const { document } = parseHTML(r.body);
    // Give Readability a base so relative links/images resolve
    try { const base = document.createElement('base'); base.setAttribute('href', r.url); document.head?.appendChild(base); } catch {}
    const art = new Readability(document, { keepClasses: false }).parse();
    if (!art?.content) throw new Error('Could not extract the article text');
    const html = absolutize(art.content, r.url);
    this.store.setFullContent(itemId, html);
    return html;
  }
  extractMany(ids) {
    (async () => { for (const id of ids) { try { await this.extract(id); } catch {} } })();
  }
}

function absolutize(html, base) {
  return html.replace(/\s(src|href)=("([^"]*)"|'([^']*)')/g, (m, attr, _q, a, b) => {
    const v = a ?? b;
    try { return ` ${attr}="${new URL(v, base).href}"`; } catch { return m; }
  });
}

function faviconFor(siteUrl, image) {
  try { return `${new URL(siteUrl).origin}/favicon.ico`; } catch { return image || null; }
}

/**
 * rules.json entries:
 * { "name": "...", "enabled": true,
 *   "match": { "feed": "substring of feed title or url", "folder": "Tech",
 *              "title": "word", "text": "word in title/summary", "regex": "pattern", "author": "x" },
 *   "any": false,  // true = any condition matches; default all
 *   "actions": { "read": true, "star": true, "hide": true, "tag": "name" or ["a","b"] } }
 */
export function compileRules(rules, feed) {
  const list = (Array.isArray(rules) ? rules : []).filter(r => r && r.enabled !== false && r.match && r.actions);
  if (!list.length) return null;
  const feedName = `${feed.custom_title || ''} ${feed.title || ''} ${feed.url}`.toLowerCase();
  const compiled = list.map(r => {
    let re = null;
    if (r.match.regex) { try { re = new RegExp(r.match.regex, 'i'); } catch { re = null; } }
    return { r, re };
  });
  return (it) => {
    const out = { tags: [] };
    const title = (it.title || '').toLowerCase();
    const body = `${title} ${(it.summary || '').toLowerCase()}`;
    for (const { r, re } of compiled) {
      const m = r.match; const checks = [];
      if (m.feed) checks.push(feedName.includes(String(m.feed).toLowerCase()));
      if (m.folder) checks.push((feed.folder || '').toLowerCase() === String(m.folder).toLowerCase());
      if (m.title) checks.push(title.includes(String(m.title).toLowerCase()));
      if (m.text) checks.push(body.includes(String(m.text).toLowerCase()));
      if (m.author) checks.push((it.author || '').toLowerCase().includes(String(m.author).toLowerCase()));
      if (m.regex) checks.push(!!re && re.test(`${it.title} ${it.summary}`));
      if (!checks.length) continue;
      const hit = r.any ? checks.some(Boolean) : checks.every(Boolean);
      if (!hit) continue;
      const a = r.actions;
      if (a.read) out.read = true;
      if (a.star) out.starred = true;
      if (a.hide) out.hidden = true;
      if (a.tag) out.tags.push(...[].concat(a.tag).map(t => String(t).trim().replace(/,/g, '')).filter(Boolean));
    }
    out.tags = [...new Set(out.tags)];
    return out;
  };
}
