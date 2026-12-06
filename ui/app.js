// Feedloom shell: renders the three core regions, applies the active look, runs mods.
import { GET, POST, PATCH, events, reportError, safeMode, cookieMode } from './api.js';
import * as offline from './offline.js';
import { bindTouch } from './touch.js';
import { createModRuntime } from './mods.js';
import { mountControl } from './control.js';
import { icon, esc, timeAgo, fmtDate, h } from './util.js';
import { t, setLanguage } from './i18n.js';
import { createPanelSizer } from './panels.js';

const CORE = ['sidebar', 'list', 'reader'];
const appEl = document.getElementById('app');

export const app = {
  state: {
    settings: {}, look: null, looks: [], keys: {}, counts: {}, providers: {}, desktop: false,
    feeds: [], items: [], view: { view: 'all' }, unreadOnly: true, query: '', selectedId: null,
    article: null, collapsed: new Set(JSON.parse(localStorage.getItem('fl-collapsed') || '[]')),
    hasMore: false, newCount: 0, fullText: new Map(),
  },
  regions: {},
  toast, reloadState, reloadLook, reloadFeeds, reloadItems, selectItem, setView, refreshAll, runAction, markAllRead, setRead, setStar,
};
const S = app.state;
const mods = createModRuntime(app);
app.mods = mods;
app.t = t;
const sizer = createPanelSizer(app);
// Classes on <html>/<body> that belong to the app; anything a look's mods add is dropped on look switch.
const APP_HTML_CLASSES = ['reduce-motion', 'fl-capturing', 'fl-touch', 'fl-offline', 'fl-fs-ui', 'fl-fs-reader', 'fl-fs-display'];

// ---------------------------------------------------------------- boot
async function boot() {
  for (const r of CORE) {
    const el = document.createElement('section');
    el.dataset.region = r; el.className = `fl-${r}`; el.setAttribute('aria-label', r);
    app.regions[r] = el;
  }
  bindSidebar(); bindList(); bindReader();
  buildSkeletons();
  watchNarrow();
  if (cookieMode) await offline.init();
  await reloadState();
  await Promise.all([reloadFeeds(), reloadItems()]);
  await applyLook();
  mountControl(app);
  bindKeys();
  bindTouch(app);
  showPane('list');
  if (cookieMode) startOfflineReading();
  events({
    'items:new': () => { reloadFeeds(); if (!S.items.length) return reloadItems(); S.newCount++; updateNewBanner(); },
    'refresh:done': (d) => { reloadFeeds(); mods.emit('refresh', d); if (d.added && S.items.length === 0) reloadItems(); setRefreshing(false); if (cookieMode && d.added) saveForOffline(); },
    'feeds:changed': () => reloadFeeds(),
    'sync:status': (st) => {
      const was = S.sync; S.sync = st; app.control?.syncStatus?.(st);
      if (st.lastError && st.lastError !== was?.lastError) toast(`Sync: ${st.lastError}`, { error: true, ms: 6000 });
    },
    'config:changed': debounce(async (d) => {
      await reloadState();
      if (!d.paths || d.paths.some(p => p === '*' || p.startsWith('looks/') || p === 'settings.json')) await applyLook();
      app.control?.refresh();
    }, 150),
  });
  setInterval(guard, 3000);
  document.addEventListener('visibilitychange', () => mods.setPaused(document.hidden));
  window.addEventListener('error', (e) => { if (!/ResizeObserver loop/.test(e.message)) reportError('window', e.error || e.message); });
  window.addEventListener('unhandledrejection', (e) => reportError('promise', e.reason));
  if (safeMode) toast('Safe mode: Base look, no mods. Remove ?safe=1 or restart to leave.', { error: false, ms: 6000 });
}

async function reloadState() {
  const st = await GET('/api/state');
  Object.assign(S, { settings: st.settings, looks: st.looks, keys: st.keys, counts: st.counts, providers: st.providers,
    desktop: st.desktop, canScreenshot: st.canScreenshot, look: safeMode ? null : st.look, sync: st.sync });
  document.documentElement.classList.toggle('reduce-motion', !!st.settings.reduceMotion);
  setLanguage(st.settings.uiLanguage);
  const aiBtn = app.regions.sidebar?.querySelector('[data-act="ai"]'); if (aiBtn) aiBtn.hidden = st.settings.aiEnabled === false;
}

// ---------------------------------------------------------------- look: layout + theme + mods
let appliedLookKey = '';
async function applyLook() {
  let look = S.look;
  if (safeMode || !look) {
    const st = await GET('/api/state'); // base bundle for safe mode
    look = st.looks.find(l => l.id === 'base') ? { ...st.look, id: 'base', layout: null, mods: [], themeUrl: '/cfg/looks/base/theme.css', readerCss: '' } : st.look;
    if (!look.layout) look.layout = await fetch('/cfg/looks/base/layout.json').then(r => r.json());
  }
  const key = JSON.stringify([look.id, look.layout, look.themeUrl, look.mods, look.readerCss]);
  if (key === appliedLookKey) return;
  appliedLookKey = key;

  mods.unload();
  resetDom();
  document.getElementById('fl-theme').href = look.themeUrl;
  appEl.dataset.look = look.id;
  S.lookMeta = look.meta || {};
  applyLayout(look.layout);
  applyFontSet(look);
  S.readerCss = look.readerCss || '';
  S.assetBase = look.assetBase || `/look-asset/${look.id}/`;
  buildSkeletons();
  renderSidebar({ force: true }); renderList({ force: true }); renderReader();
  sizer.apply(look);
  await mods.load(look);
  keepLookOffline(look);
  mods.emit('feeds', S.feeds); mods.emit('items', S.items); mods.emit('counts', S.counts);
  if (S.article) mods.emit('select', S.article);
  setTimeout(guard, 800);
}
async function reloadLook() { appliedLookKey = ''; await reloadState(); await applyLook(); }

// Undo whatever the previous look's mods did to the page outside their own tracked changes
// (renamed labels, classes on <html>, inline styles on the regions): rebuild the core regions from scratch.
function resetDom() {
  for (const root of [document.documentElement, document.body]) {
    const keep = [...root.classList].filter(c => APP_HTML_CLASSES.includes(c));
    root.className = keep.join(' ');
    if (root === document.documentElement) root.removeAttribute('style');
  }
  for (const r of CORE) {
    const el = app.regions[r];
    for (const a of [...el.attributes]) if (!['data-region', 'aria-label'].includes(a.name)) el.removeAttribute(a.name);
    el.className = `fl-${r}`;
  }
  appEl.className = '';
  appEl.removeAttribute('style');
}

// ---------------------------------------------------------------- fonts: a look can offer several font sets
// look.json: "fontSets": [{ "name": "Mincho", "ui": "...", "reader": "...", "display": "..." }]
function fontSets(look = S.look) { return Array.isArray(look?.meta?.fontSets) ? look.meta.fontSets.filter(f => f && f.name) : []; }
function applyFontSet(look, { announce = false } = {}) {
  const root = document.documentElement.style;
  for (const v of ['--font-ui', '--font-reader', '--font-display']) root.removeProperty(v);
  document.documentElement.classList.remove('fl-fs-ui', 'fl-fs-reader', 'fl-fs-display');
  const sets = fontSets(look);
  if (!sets.length) return;
  let i = Number(localStorage.getItem(`fl-fontset:${look.id}`) || 0);
  if (!(i >= 0 && i < sets.length)) i = 0;
  const f = sets[i];
  const stack = (v) => Array.isArray(v) ? v.map(n => /[\s,]/.test(n) && !/^["']/.test(n) && !/^(serif|sans-serif|monospace|system-ui|ui-\w+)$/.test(n) ? `"${n}"` : n).join(', ') : String(v);
  for (const role of ['ui', 'reader', 'display']) {
    const v = f[role]; if (!v || !v.length) continue; // a set without a role keeps the theme's own font for it
    root.setProperty(`--font-${role}`, stack(v));
    document.documentElement.classList.add(`fl-fs-${role}`);
  }
  if (announce) toast(t('Font set: {name}', { name: f.name }));
}
// Which fonts of the current font set are installed (fonts must be on the computer; missing ones fall back).
function checkFonts() {
  const look = S.look; const sets = fontSets(look);
  if (!sets.length) return toast('This look has no font sets');
  const f = sets[Number(localStorage.getItem(`fl-fontset:${look.id}`) || 0)] || sets[0];
  const ctx = document.createElement('canvas').getContext('2d');
  const probe = 'あいうえお 漢字 mmmmmmmmmmlli';
  const w = (font) => { ctx.font = `32px ${font}`; return ctx.measureText(probe).width; };
  const has = (n) => w(`"${n}", monospace`) !== w('monospace') || w(`"${n}", serif`) !== w('serif');
  const generic = /^(serif|sans-serif|monospace|system-ui|cursive|fantasy|ui-\w+)$/;
  const names = (v) => (Array.isArray(v) ? v : String(v || '').split(',')).map(x => x.trim().replace(/^["']|["']$/g, '')).filter(n => n && !generic.test(n));
  const line = (label, v) => { const all = names(v); if (!all.length) return null; const got = all.filter(has); return `${label}: ${got.length ? got.join(', ') : 'none installed'}`; };
  toast([`${f.name}`, line('UI', f.ui), line('Reading', f.reader), line('Display', f.display)].filter(Boolean).join(' · '), { ms: 8000 });
}
function cycleFontSet(delta) {
  const look = S.look; const sets = fontSets(look);
  if (!look || !sets.length) return toast('This look has no font sets');
  const i = Number(localStorage.getItem(`fl-fontset:${look.id}`) || 0);
  localStorage.setItem(`fl-fontset:${look.id}`, String((i + delta + sets.length) % sets.length));
  applyFontSet(look, { announce: true });
  if (S.article) renderReader();
}

function applyLayout(layout) {
  const L = layout || {};
  const grid = (L.areas || ['sidebar list reader']).map(r => r.trim().split(/\s+/));
  const names = [...new Set(grid.flat())].filter(n => n !== '.');
  appEl.style.gridTemplateAreas = grid.map(r => `"${r.join(' ')}"`).join(' ');
  appEl.style.gridTemplateColumns = L.columns || '';
  appEl.style.gridTemplateRows = L.rows || '';
  appEl.style.gap = L.gap || '';
  appEl.dataset.listStyle = L.list?.style || 'compact';
  S.listOpts = { showImages: L.list?.showImages !== false, showSummary: L.list?.showSummary !== false, showFeed: L.list?.showFeed !== false };
  appEl.style.setProperty('--reader-max', L.reader?.maxWidth || '700px');
  appEl.toggleAttribute('data-hide-counts', L.sidebar?.showCounts === false);
  S.showIcons = L.sidebar?.showIcons !== false;
  appEl.replaceChildren();
  for (const n of names) {
    let el = app.regions[n];
    if (!el) { el = document.createElement('section'); el.dataset.region = n; el.className = 'fl-panel'; }
    el.style.gridArea = n;
    appEl.append(el);
  }
  // core regions that a broken layout omitted still get placed
  for (const r of CORE) if (!names.includes(r)) { app.regions[r].style.gridArea = 'auto'; appEl.append(app.regions[r]); }
  app.panelSlots = Object.fromEntries(names.filter(n => !CORE.includes(n)).map(n => [n, appEl.querySelector(`[data-region="${n}"]`)]));
}

// ---------------------------------------------------------------- guard: core regions + controls can't be hidden
let guardWarned = false;
function guard() {
  if (document.documentElement.classList.contains('fl-capturing')) return; // controls are hidden on purpose during a screenshot
  const bad = [];
  const phone = document.documentElement.classList.contains('fl-touch');
  for (const r of CORE) {
    if (phone && r !== S.shownPane) continue; // on a phone only the shown pane is on screen
    const el = app.regions[r];
    const cs = getComputedStyle(el); const box = el.getBoundingClientRect();
    if (!el.isConnected || cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.3 || box.width < 60 || box.height < 60
      || box.right < 0 || box.bottom < 0 || box.left > innerWidth || box.top > innerHeight) bad.push(r);
  }
  const ctl = document.getElementById('fl-control');
  const ccs = getComputedStyle(ctl);
  if (ccs.display === 'none' || ccs.visibility === 'hidden' || Number(ccs.opacity) < 0.5) {
    for (const [k, v] of [['display', 'block'], ['visibility', 'visible'], ['opacity', '1']]) ctl.style.setProperty(k, v, 'important');
    bad.push('controls');
  }
  if (!bad.length) return;
  appEl.classList.add('fl-guard');
  for (const r of bad.filter(b => CORE.includes(b))) {
    const el = app.regions[r];
    if (!el.isConnected) appEl.append(el);
    for (const [k, v] of [['display', 'flex'], ['visibility', 'visible'], ['opacity', '1'], ['transform', 'none'], ['min-width', '160px'], ['min-height', '160px']]) el.style.setProperty(k, v, 'important');
  }
  const msg = `The look tried to hide ${bad.join(', ')}; Feedloom put ${bad.length > 1 ? 'them' : 'it'} back.`;
  reportError('guard', msg);
  if (!guardWarned) { guardWarned = true; toast(msg, { error: true }); }
}

// ---------------------------------------------------------------- data
async function reloadFeeds() {
  const [feeds, counts] = await Promise.all([GET('/api/feeds'), GET('/api/counts')]);
  S.feeds = feeds; S.counts = counts;
  renderSidebar();
  mods.emit('feeds', feeds); mods.emit('counts', counts);
}
function itemsQuery(offset = 0) {
  const v = S.view; const q = new URLSearchParams({ view: v.view, limit: '100', offset: String(offset) });
  if (v.feedId != null) q.set('feedId', v.feedId);
  if (v.folder != null) q.set('folder', v.folder);
  if (v.tag) q.set('tag', v.tag);
  if (S.unreadOnly && !['starred', 'unread'].includes(v.view) && !S.query) q.set('unread', '1');
  if (S.query) q.set('q', S.query);
  return `/api/items?${q}`;
}
async function reloadItems({ keepScroll = false } = {}) {
  const items = await GET(itemsQuery());
  S.items = items; S.hasMore = items.length === 100; S.newCount = 0;
  renderList({ keepScroll });
  mods.emit('items', items);
}
async function loadMore() {
  const more = await GET(itemsQuery(S.items.length));
  S.items.push(...more); S.hasMore = more.length === 100;
  renderList({ keepScroll: true });
  mods.emit('items', S.items);
}
function setView(v, { show = false } = {}) {
  S.view = { view: v.view || 'all', feedId: v.feedId ?? null, folder: v.folder ?? null, tag: v.tag ?? null };
  if (show) showPane('list');
  S.selectedId = null;
  renderSidebar(); reloadItems();
  mods.emit('view', S.view);
}
async function refreshAll(force = false) {
  setRefreshing(true);
  try { const r = await POST('/api/refresh', { force }); if (r.errors?.length) toast(r.errors.length > 1 ? t('{n} feeds failed to update', { n: r.errors.length }) : t('1 feed failed to update'), { error: true }); await reloadFeeds(); if (r.added) { S.newCount = r.added; updateNewBanner(); } }
  catch (e) { toast(e.message, { error: true }); }
  finally { setRefreshing(false); }
}
function setRefreshing(on) { app.regions.list.querySelector('[data-act="refresh"]')?.classList.toggle('is-on', on); }

async function selectItem(id, { scroll = true, show = false } = {}) {
  if (id == null) return;
  S.selectedId = id;
  if (show) showPane('reader');
  for (const el of app.regions.list.querySelectorAll('.fl-item')) {
    const on = Number(el.dataset.id) === id;
    el.classList.toggle('is-selected', on);
    if (on) el.setAttribute('aria-selected', 'true'); else el.removeAttribute('aria-selected');
  }
  const row = app.regions.list.querySelector(`.fl-item[data-id="${id}"]`);
  if (scroll) row?.scrollIntoView({ block: 'nearest' });
  const article = await GET(`/api/items/${id}`);
  if (S.selectedId !== id) return;
  S.article = article;
  if (S.settings.markReadOnOpen !== false && !article.read) setRead(id, true, { quiet: true });
  renderReader();
  mods.emit('select', article);
  if (article.feed_full_text && !article.full_content && article.url) fetchFullText();
}

async function setRead(id, read, { quiet } = {}) {
  await POST('/api/items/flags', { ids: [id], read });
  const it = S.items.find(i => i.id === id); if (it) it.read = read ? 1 : 0;
  if (S.article?.id === id) S.article.read = read ? 1 : 0;
  const row = app.regions.list.querySelector(`.fl-item[data-id="${id}"]`); row?.classList.toggle('is-unread', !read);
  reloadFeeds();
  if (!quiet) renderReaderToolbar();
}
async function setStar(id, starred) {
  await POST('/api/items/flags', { ids: [id], starred });
  const it = S.items.find(i => i.id === id); if (it) it.starred = starred ? 1 : 0;
  if (S.article?.id === id) S.article.starred = starred ? 1 : 0;
  app.regions.list.querySelector(`.fl-item[data-id="${id}"]`)?.classList.toggle('is-starred', !!starred);
  renderReaderToolbar(); reloadFeeds();
}
async function markAllRead() {
  const n = S.items.filter(i => !i.read).length;
  if (!n) return toast(t('Nothing unread here'));
  await POST('/api/items/mark-all-read', S.view);
  toast(t('Marked {n} as read', { n: `${n}${S.hasMore ? '+' : ''}` }));
  await Promise.all([reloadItems(), reloadFeeds()]);
}
async function fetchFullText() {
  const a = S.article; if (!a?.url) return;
  if (a.full_content) { a.showFull = !a.showFull; return renderReader(); }
  a.loadingFull = true; renderReaderToolbar();
  try { const r = await POST(`/api/items/${a.id}/extract`); if (S.article?.id === a.id) { a.full_content = r.html; a.showFull = true; } }
  catch (e) { toast(e.message, { error: true }); }
  finally { a.loadingFull = false; if (S.article?.id === a.id) renderReader(); }
}

// ---------------------------------------------------------------- sidebar
// Each region's inner markup is rebuilt on every look switch; its event listeners are bound once at boot.
function buildSkeletons() {
  const brand = S.lookMeta?.brand || 'Feedloom';
  app.regions.sidebar.innerHTML = `
    <div class="fl-brand"><span class="fl-brand-mark"></span><span class="fl-brand-name">${esc(brand)}</span></div>
    <nav class="fl-sidebar-scroll fl-scroll"></nav>
    <div class="fl-sidebar-actions">
      <button class="fl-btn" data-act="add" title="${t('Add feed')}">${icon('plus')}<span>${t('Add')}</span></button>
      <span style="flex:1"></span>
      <button class="fl-btn" data-act="looks" title="${t('Looks (Ctrl+L)')}">${icon('palette')}</button>
      <button class="fl-btn" data-act="ai" title="${t('Ask the designer (Ctrl+K)')}"${S.settings?.aiEnabled === false ? ' hidden' : ''}>${icon('sparkle')}</button>
      <button class="fl-btn" data-act="settings" title="${t('Settings (Ctrl+,)')}">${icon('gear')}</button>
    </div>`;
  app.regions.list.innerHTML = `
    <header class="fl-list-header">
      <button class="fl-btn fl-back" data-act="back" title="${t('Back')}">${icon('left')}</button>
      <div class="fl-list-title"></div>
      <div class="fl-list-actions">
        <button class="fl-btn" data-act="unread-only" title="${t('Show only unread')}">${icon('dot')}</button>
        <button class="fl-btn" data-act="search" title="${t('Search (/)')}">${icon('search')}</button>
        <button class="fl-btn" data-act="mark-all-read" title="${t('Mark all as read (Shift+A)')}">${icon('checks')}</button>
        <button class="fl-btn" data-act="refresh" title="${t('Refresh (R)')}">${icon('refresh')}</button>
      </div>
      <div class="fl-search${S.query ? ' is-open' : ''}"><input type="search" placeholder="${t('Search all articles…')}" aria-label="${t('Search')}" value="${esc(S.query || '')}"></div>
    </header>
    <div class="fl-new-banner" hidden></div>
    <div class="fl-items fl-scroll" tabindex="-1"><div class="fl-items-inner"></div></div>`;
  app.regions.reader.innerHTML = `<div class="fl-reader-toolbar"></div><div class="fl-reader-scroll fl-scroll" tabindex="-1"></div>`;
  lastSidebarHtml = ''; lastListHtml = '';
}
function bindSidebar() {
  const el = app.regions.sidebar;
  el.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.act) return runAction(b.dataset.act === 'add' ? 'add-feed' : b.dataset.act);
    if (b.dataset.view) return setView({ view: b.dataset.view, tag: b.dataset.tag }, { show: true });
    if (b.dataset.feed) return setView({ view: 'feed', feedId: Number(b.dataset.feed) }, { show: true });
    if (b.dataset.folder != null) {
      if (e.target.closest('.fl-caret')) { toggleFolder(b.dataset.folder); return; }
      return setView({ view: 'folder', folder: b.dataset.folder }, { show: true });
    }
  });
  el.addEventListener('contextmenu', (e) => {
    const f = e.target.closest('[data-feed]');
    if (f) { e.preventDefault(); app.control?.openFeed(Number(f.dataset.feed)); }
  });
}
function toggleFolder(name) {
  S.collapsed.has(name) ? S.collapsed.delete(name) : S.collapsed.add(name);
  localStorage.setItem('fl-collapsed', JSON.stringify([...S.collapsed]));
  renderSidebar();
}
let lastSidebarHtml = '';
function renderSidebar({ force = false } = {}) {
  const nav = app.regions.sidebar.querySelector('nav');
  if (!nav) return;
  const c = S.counts || {}; const v = S.view;
  const views = [['all', 'All articles', 'inbox', c.unread], ['unread', 'Unread', 'dot', c.unread], ['starred', 'Starred', 'star', c.starred], ['today', 'Today', 'sun', c.today]];
  if (c.podcasts || S.feeds.some(f => /podcast|youtube|video/i.test(f.url))) views.push(['podcasts', 'Podcasts & video', 'play', c.podcasts]);
  const cur = (on) => on ? ' is-active" aria-current="true' : '';
  const navBtn = (view, label, ic, count) => `<button class="fl-nav-item${cur(v.view === view && !v.tag)}" data-view="${view}" data-k="v:${view}">${icon(ic)}<span class="fl-feed-title">${esc(t(label))}</span>${count ? `<span class="fl-count">${count}</span>` : ''}</button>`;
  let html = `<div class="fl-views">${views.map(x => navBtn(...x)).join('')}</div>`;
  const tags = Object.entries(c.tags || {}).sort((a, b) => a[0].localeCompare(b[0]));
  if (tags.length) {
    html += `<div class="fl-section-label">${t('Tags')}</div>` + tags.map(([tg, n]) => `<button class="fl-nav-item${cur(v.view === 'tag' && v.tag === tg)}" data-view="tag" data-tag="${esc(tg)}" data-k="t:${esc(tg)}">${icon('tag')}<span class="fl-feed-title">${esc(tg)}</span><span class="fl-count">${n}</span></button>`).join('');
  }
  html += `<div class="fl-section-label">${t('Feeds')}</div>`;
  if (!S.feeds.length) html += `<div class="fl-empty" style="padding:12px 8px;text-align:left">${t('No feeds yet. Click <b>Add</b> below, or import an OPML file in Settings.')}</div>`;
  const groups = new Map();
  for (const f of S.feeds) { const k = f.folder || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(f); }
  const feedBtn = (f) => `<button class="fl-feed${f.last_error && f.error_count > 1 ? ' has-error' : ''}${cur(v.view === 'feed' && v.feedId === f.id)}" data-feed="${f.id}" data-k="f:${f.id}" title="${esc(f.last_error ? `Error: ${f.last_error}` : f.url)}">
      ${S.showIcons ? (f.favicon ? `<img class="fl-feed-icon" src="${esc(f.favicon)}" alt="" referrerpolicy="no-referrer" decoding="async" onerror="this.classList.add('is-broken')">` : '<span class="fl-feed-icon is-broken"></span>') : ''}
      <span class="fl-feed-title">${esc(f.display_title)}</span>${f.unread ? `<span class="fl-count">${f.unread}</span>` : ''}</button>`;
  for (const [folder, list] of [...groups].sort((a, b) => (a[0] === '' ? 1 : b[0] === '' ? -1 : a[0].localeCompare(b[0])))) {
    if (!folder) { html += list.map(feedBtn).join(''); continue; }
    const unread = list.reduce((s, f) => s + f.unread, 0);
    html += `<div class="fl-folder${S.collapsed.has(folder) ? ' is-collapsed' : ''}">
      <button class="fl-folder-head${cur(v.view === 'folder' && v.folder === folder)}" data-folder="${esc(folder)}" data-k="d:${esc(folder)}"><span class="fl-caret">${icon('chevron')}</span><span class="fl-feed-title">${esc(folder)}</span>${unread ? `<span class="fl-count">${unread}</span>` : ''}</button>
      ${list.map(feedBtn).join('')}</div>`;
  }
  if (!force && html === lastSidebarHtml) return;
  lastSidebarHtml = html;
  swapContent(nav, html);
  for (const el of nav.querySelectorAll('[data-feed]')) mods.decorate('feed', el, S.feeds.find(f => f.id === Number(el.dataset.feed)));
}

// Replace a container's content without the flicker of a plain innerHTML swap: images that are already
// loaded are moved into the new markup instead of being fetched and decoded again, and keyboard focus
// stays on the same row (matched by data-k / data-id).
function swapContent(container, html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const imgs = new Map();
  for (const img of container.querySelectorAll('img[src]')) {
    if (!img.complete || !img.naturalWidth) continue;
    const k = img.getAttribute('src');
    if (!imgs.has(k)) imgs.set(k, []);
    imgs.get(k).push(img);
  }
  for (const img of tpl.content.querySelectorAll('img[src]')) {
    const old = imgs.get(img.getAttribute('src'))?.shift();
    if (old) { old.className = img.className; img.replaceWith(old); }
  }
  const a = document.activeElement;
  const focusKey = a && container.contains(a) ? (a.dataset.k || a.dataset.id) : null;
  container.replaceChildren(tpl.content);
  if (focusKey) container.querySelector(`[data-k="${CSS.escape(focusKey)}"], [data-id="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}

// ---------------------------------------------------------------- list
function viewTitle() {
  const v = S.view;
  if (S.query) return t('Search: {q}', { q: S.query });
  if (v.view === 'feed') return S.feeds.find(f => f.id === v.feedId)?.display_title || t('Feed');
  if (v.view === 'folder') return v.folder;
  if (v.view === 'tag') return `#${v.tag}`;
  return t({ all: 'All articles', unread: 'Unread', starred: 'Starred', today: 'Today', podcasts: 'Podcasts & video' }[v.view] || 'Articles');
}
function bindList() {
  const el = app.regions.list;
  el.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act) return runAction(act);
    if (e.target.closest('.fl-more-btn')) return loadMore();
    if (e.target.closest('.fl-new-banner')) { el.querySelector('.fl-new-banner').hidden = true; return reloadItems(); }
    const row = e.target.closest('.fl-item');
    if (row) selectItem(Number(row.dataset.id), { scroll: false, show: true });
  });
  el.addEventListener('dblclick', (e) => { const row = e.target.closest('.fl-item'); if (row) runAction('open-original'); });
  const search = debounce((input) => { S.query = input.value.trim(); reloadItems(); }, 220);
  el.addEventListener('input', (e) => { if (e.target.matches('.fl-search input')) search(e.target); });
  el.addEventListener('keydown', (e) => {
    const input = e.target.closest('.fl-search input'); if (!input) return;
    if (e.key === 'Escape') { input.value = ''; S.query = ''; el.querySelector('.fl-search').classList.remove('is-open'); input.blur(); reloadItems(); }
    if (e.key === 'Enter' || e.key === 'ArrowDown') { input.blur(); runAction('next'); }
  });
  // scroll events don't bubble, so listen in the capture phase for the (rebuildable) scroller
  el.addEventListener('scroll', (e) => {
    const scroller = e.target;
    if (!scroller.classList?.contains('fl-items')) return;
    if (S.hasMore && scroller.scrollTop + scroller.clientHeight > scroller.scrollHeight - 400 && !S.loadingMore) { S.loadingMore = true; loadMore().finally(() => { S.loadingMore = false; }); }
  }, true);
}
function updateNewBanner() {
  const b = app.regions.list.querySelector('.fl-new-banner');
  if (!b || !S.newCount) return;
  b.hidden = false; b.className = 'fl-new-banner fl-btn'; b.style.cssText = 'width:100%;justify-content:center;border-radius:0;border-bottom:1px solid var(--border);color:var(--accent)';
  b.textContent = t('New articles — show');
}
let lastListHtml = '';
function renderList({ keepScroll = false, force = false } = {}) {
  const el = app.regions.list;
  if (!el.querySelector('.fl-items-inner')) return;
  if (!S.newCount) el.querySelector('.fl-new-banner').hidden = true;
  el.querySelector('.fl-list-title').textContent = viewTitle();
  el.querySelector('[data-act="unread-only"]').classList.toggle('is-on', S.unreadOnly);
  el.querySelector('[data-act="unread-only"]').title = S.unreadOnly ? t('Showing unread — click to show all') : t('Showing all — click for unread only');
  const scroller = el.querySelector('.fl-items'); const top = scroller.scrollTop;
  const inner = el.querySelector('.fl-items-inner');
  const o = S.listOpts || {};
  let html;
  if (!S.items.length) {
    html = `<div class="fl-empty">${S.query ? t('No matches.') : S.feeds.length ? (S.unreadOnly ? t('All caught up. ✓') : t('Nothing here yet.')) : t('Add a feed to get started.')}</div>`;
  } else {
    html = S.items.map(it => `
      <article class="fl-item${it.read ? '' : ' is-unread'}${it.starred ? ' is-starred' : ''}${it.enclosure_url ? ' has-media' : ''}${it.offline ? ' is-saved' : ''}${it.id === S.selectedId ? ' is-selected" aria-selected="true' : ''}" data-id="${it.id}" tabindex="-1">
        ${o.showFeed !== false ? `<div class="fl-item-feed">${esc(it.feed_title)}</div>` : ''}
        <div class="fl-item-meta"><span class="fl-star-mark">${icon('star-fill')}</span>${it.enclosure_url ? icon(/^video/.test(it.enclosure_type) ? 'play' : /^audio/.test(it.enclosure_type) ? 'headphones' : 'image') : ''}<time datetime="${new Date(it.published).toISOString()}">${timeAgo(it.published)}</time></div>
        <div class="fl-item-title">${esc(it.title)}</div>
        ${o.showSummary !== false && it.summary ? `<div class="fl-item-summary">${esc(it.summary)}</div>` : ''}
        ${it.tags ? `<div class="fl-item-tags">${it.tags.split(',').map(t => `<span class="fl-tag">${esc(t)}</span>`).join('')}</div>` : ''}
        ${o.showImages !== false && it.image ? `<img class="fl-item-thumb" src="${esc(it.image)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}
      </article>`).join('') + (S.hasMore ? `<div class="fl-more"><button class="fl-btn fl-more-btn">${t('Load more')}</button></div>` : '');
  }
  if (force || html !== lastListHtml) {
    lastListHtml = html;
    swapContent(inner, html);
    for (const row of inner.querySelectorAll('.fl-item')) mods.decorate('item', row, S.items.find(i => i.id === Number(row.dataset.id)));
  }
  scroller.scrollTop = keepScroll ? top : 0;
}

// ---------------------------------------------------------------- reader
function bindReader() {
  const el = app.regions.reader;
  el.addEventListener('click', (e) => { const act = e.target.closest('[data-act]')?.dataset.act; if (act) runAction(act); });
}
function renderReaderToolbar() {
  const tb = app.regions.reader.querySelector('.fl-reader-toolbar'); const a = S.article;
  if (!tb) return;
  if (!a) { tb.innerHTML = ''; return; }
  tb.innerHTML = `
    <button class="fl-btn fl-back" data-act="back" title="${t('Back')}">${icon('left')}</button>
    <button class="fl-btn" data-act="prev" title="${t('Previous (K)')}">${icon('up')}</button>
    <button class="fl-btn" data-act="next" title="${t('Next (J)')}">${icon('down')}</button>
    <span class="fl-spacer"></span>
    <button class="fl-btn${a.starred ? ' is-on' : ''}" data-act="star" title="${t('Star (S)')}">${icon(a.starred ? 'star-fill' : 'star')}</button>
    <button class="fl-btn" data-act="toggle-read" title="${t(a.read ? 'Mark unread (M)' : 'Mark read (M)')}">${icon(a.read ? 'dot' : 'check')}</button>
    <button class="fl-btn${a.showFull ? ' is-on' : ''}" data-act="full-text" title="${t('Full article text (F)')}" ${a.url ? '' : 'disabled'}>${a.loadingFull ? icon('spinner') : icon('doc')}</button>
    <button class="fl-btn" data-act="open-original" title="${t('Open in browser (O)')}" ${a.url ? '' : 'disabled'}>${icon('external')}</button>`;
}
function renderReader() {
  const scroll = app.regions.reader.querySelector('.fl-reader-scroll'); const a = S.article;
  if (!scroll) return;
  renderReaderToolbar();
  if (!a) {
    scroll.innerHTML = `<div class="fl-reader-empty"><div>${S.feeds.length ? `${t('Pick an article.')}<br><br>${t('<kbd>J</kbd> / <kbd>K</kbd> to move · <kbd>Ctrl</kbd>+<kbd>K</kbd> to reshape this app')}` : `${t('Welcome to Feedloom.')}<br>${t('Add a feed to start reading,')}<br>${t('then press <kbd>Ctrl</kbd>+<kbd>K</kbd> to redesign the app by asking.')}`}</div></div>`;
    return;
  }
  const kind = mediaKind(a);
  a.kind = kind;
  scroll.innerHTML = `
    <article class="fl-article" data-kind="${kind || 'text'}">
      <header class="fl-article-header">
        <div class="fl-article-feed">${esc(a.feed_title)}</div>
        <h1 class="fl-article-title">${a.url ? `<a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.title)}</a>` : esc(a.title)}</h1>
        <div class="fl-article-meta">${a.author ? `<span>${esc(a.author)}</span>` : ''}<time>${fmtDate(a.published)}</time></div>
      </header>
      ${kind ? `<div class="fl-media" data-kind="${kind}"></div>` : ''}
      ${a.showFull ? `<p class="fl-extract-note">${t('Showing the full article fetched from the site.')}</p>` : ''}
      <div class="fl-body-slot"></div>
    </article>`;
  scroll.scrollTop = 0;
  if (kind) { const slot = scroll.querySelector('.fl-media'); mods.render(kind, slot, a, () => DEFAULT_RENDERERS[kind](slot, a)); }
  const bodySlot = scroll.querySelector('.fl-body-slot');
  mods.render('body', bodySlot, a, () => DEFAULT_RENDERERS.body(bodySlot, a));
  mods.decorate('article', scroll.querySelector('.fl-article-header'), a);
}
app.rerenderReader = () => { if (S.article) renderReader(); };

// What kind of media an article carries. Looks can override the renderer for each kind (api.renderer).
function mediaKind(a) {
  const t = a.enclosure_type || '';
  if (a.enclosure_url && t === 'video/youtube') return 'youtube';
  if (a.enclosure_url && t.startsWith('audio/')) return 'audio';
  if (a.enclosure_url && t.startsWith('video/')) return 'video';
  if (a.enclosure_url && t.startsWith('image/')) return 'image';
  const textLen = (a.content || a.summary || '').replace(/<[^>]+>/g, '').trim().length;
  if (a.image && textLen < 140 && !/<img/i.test(a.content || '')) return 'image';
  return null;
}
// Default renderers: always available, used when a look doesn't override a kind (or its override fails).
const DEFAULT_RENDERERS = {
  youtube(el, a) {
    el.innerHTML = `<iframe class="fl-video" src="${esc(a.enclosure_url)}" allow="encrypted-media; picture-in-picture; fullscreen" sandbox="allow-scripts allow-same-origin allow-presentation allow-popups" referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
  },
  audio(el, a) {
    el.innerHTML = `${a.image ? `<img class="fl-cover" src="${esc(a.image)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}<audio controls preload="none" src="${esc(a.enclosure_url)}"></audio>`;
  },
  video(el, a) {
    el.innerHTML = `<video class="fl-video" controls preload="metadata" src="${esc(a.enclosure_url)}"${a.image ? ` poster="${esc(a.image)}"` : ''}></video>`;
  },
  image(el, a) {
    const src = a.enclosure_type?.startsWith('image/') ? a.enclosure_url : a.image;
    el.innerHTML = `<img class="fl-hero" src="${esc(src)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">`;
  },
  body(el, a) {
    const frame = document.createElement('iframe');
    frame.className = 'fl-article-body'; frame.title = 'Article';
    frame.setAttribute('sandbox', 'allow-same-origin allow-popups allow-popups-to-escape-sandbox');
    frame.srcdoc = articleDoc(a);
    frame.addEventListener('load', () => { fitFrame(frame); forwardFrameKeys(frame); }, { once: true });
    el.replaceChildren(frame);
  },
};
app.articleHtml = (a) => (a.showFull && a.full_content) || a.content || '';
const TOKEN_NAMES = ['--bg', '--surface', '--surface-2', '--reader-bg', '--text', '--text-muted', '--border', '--accent', '--accent-text', '--font-reader', '--font-display', '--font-mono', '--reader-font-size', '--line-height', '--radius'];
// Keys pressed while the article has focus work the same as anywhere else in the app.
function forwardFrameKeys(frame) {
  try {
    const doc = frame.contentDocument; if (!doc) return;
    doc.addEventListener('keydown', (e) => onKey(e, { inReader: true }));
    doc.addEventListener('mousedown', () => setPane('reader', { quiet: true }));
    app.onArticleFrame?.(frame);
  } catch { /* cross-origin frame: nothing to forward */ }
}
function articleDoc(a) {
  const cs = getComputedStyle(app.regions.reader);
  const tokens = TOKEN_NAMES.map(t => `${t}:${cs.getPropertyValue(t)}`).join(';');
  const body = (a.showFull && a.full_content) || a.content || (a.summary ? `<p>${esc(a.summary)}</p>` : `<p><em>${t('No content in the feed. Use full text (F) or open the original (O).')}</em></p>`);
  const base = a.url ? `<base href="${esc(a.url)}" target="_blank">` : '<base target="_blank">';
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src * data: blob:; media-src *; style-src 'unsafe-inline'; font-src * data:; frame-src https://www.youtube-nocookie.com https://www.youtube.com https://player.vimeo.com">
${base}<style>
:root{${tokens}}
html,body{margin:0;background:transparent;color:var(--text);font:var(--reader-font-size)/var(--line-height) var(--font-reader);overflow:hidden;word-wrap:break-word}
.fl-body>*:first-child{margin-top:0}
a{color:var(--accent)} img,video,iframe,svg{max-width:100%;height:auto;border-radius:calc(var(--radius) - 2px)}
figure{margin:1.4em 0} figcaption{font-size:.85em;color:var(--text-muted)}
pre,code{font-family:var(--font-mono);font-size:.86em} pre{background:var(--surface-2);padding:12px 14px;border-radius:var(--radius);overflow:auto}
:not(pre)>code{background:var(--surface-2);padding:.1em .3em;border-radius:4px}
blockquote{margin:1.2em 0;padding:.1em 1em;border-left:3px solid var(--accent);color:var(--text-muted)}
table{border-collapse:collapse;max-width:100%;display:block;overflow:auto} td,th{border:1px solid var(--border);padding:4px 8px}
hr{border:0;border-top:1px solid var(--border);margin:2em 0} h1,h2,h3{line-height:1.25}
${S.readerCss || ''}
</style></head><body><article class="fl-body">${body}</article></body></html>`;
}
function fitFrame(frame) {
  try {
    const doc = frame.contentDocument; if (!doc) return;
    let pending = false; let lastH = 0;
    const fit = () => {
      if (pending) return; pending = true;
      requestAnimationFrame(() => {
        pending = false;
        const hgt = doc.body.scrollHeight + 4;
        if (Math.abs(hgt - lastH) > 1) { lastH = hgt; frame.style.height = `${hgt}px`; }
      });
    };
    fit();
    new ResizeObserver(fit).observe(doc.body);
    for (const img of doc.images) img.addEventListener('load', fit);
  } catch (e) { reportError('reader', e); }
}

// ---------------------------------------------------------------- actions & keys
function moveSelection(delta) {
  if (!S.items.length) return;
  const i = S.items.findIndex(x => x.id === S.selectedId);
  const next = S.items[Math.max(0, Math.min(S.items.length - 1, i < 0 ? 0 : i + delta))];
  if (next) selectItem(next.id);
  if (i >= S.items.length - 5 && S.hasMore && delta > 0) loadMore();
}
function moveFeed(delta) {
  const list = S.feeds; if (!list.length) return;
  const i = list.findIndex(f => S.view.view === 'feed' && f.id === S.view.feedId);
  const f = list[(i + delta + list.length) % list.length];
  setView({ view: 'feed', feedId: f.id });
}
function runAction(name) {
  const a = S.article;
  if (name.startsWith('view:')) return setView({ view: name.slice(5) });
  if (name.startsWith('command:')) return mods.runCommand(name.slice(8));
  switch (name) {
    case 'next': return moveSelection(1);
    case 'prev': return moveSelection(-1);
    case 'next-feed': return moveFeed(1);
    case 'prev-feed': return moveFeed(-1);
    case 'open-original': if (a?.url) window.open(a.url, '_blank', 'noopener'); return;
    case 'star': if (a) setStar(a.id, !a.starred); return;
    case 'toggle-read': if (a) setRead(a.id, !a.read); return;
    case 'full-text': return fetchFullText();
    case 'refresh': return refreshAll(true);
    case 'mark-all-read': return markAllRead();
    case 'unread-only': S.unreadOnly = !S.unreadOnly; return reloadItems();
    case 'search': {
      const box = app.regions.list.querySelector('.fl-search'); box.classList.add('is-open');
      showPane('list');
      const i = box.querySelector('input'); i.focus(); i.select(); return;
    }
    case 'play-pause': { const m = app.regions.reader.querySelector('audio, video'); if (m) m.paused ? m.play() : m.pause(); return; }
    case 'fullscreen': return toggleFullscreen();
    case 'next-font-set': return cycleFontSet(1);
    case 'prev-font-set': return cycleFontSet(-1);
    case 'check-fonts': return checkFonts();
    case 'pane-left': return movePane(-1);
    case 'pane-right': return movePane(1);
    case 'back': return showPane(S.shownPane === 'reader' ? 'list' : 'sidebar');
    case 'reset-panels': return sizer.reset();
    case 'ai': case 'looks': case 'settings': case 'add-feed': case 'undo': case 'customize': case 'history':
      return app.control?.open(name);
    default: toast(`Unknown action: ${name}`, { error: true });
  }
}
async function toggleFullscreen() {
  try { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); }
  catch { toast(t('Fullscreen is not available here')); }
}

// ---------------------------------------------------------------- panes: keyboard focus moves between the three core regions
// Left/Right move between sidebar, list and reader. In the sidebar Up/Down walk the rows and Enter opens one;
// in the list Up/Down change article; in the reader Up/Down scroll the article.
const PANES = ['sidebar', 'list', 'reader'];
function currentPane() {
  const a = document.activeElement;
  if (a?.tagName === 'IFRAME' && app.regions.reader.contains(a)) return 'reader';
  const r = a?.closest?.('[data-region]')?.dataset.region;
  return PANES.includes(r) ? r : (S.pane || 'list');
}
function setPane(name, { quiet = false } = {}) {
  S.pane = name;
  for (const p of PANES) app.regions[p].classList.toggle('fl-pane-focus', !quiet && p === name);
}
function sidebarRows() {
  return [...app.regions.sidebar.querySelectorAll('.fl-nav-item, .fl-folder-head, .fl-feed')].filter(el => el.offsetParent !== null);
}
function focusPane(name) {
  showPane(name);
  let el;
  if (name === 'sidebar') el = app.regions.sidebar.querySelector('[aria-current="true"]') || sidebarRows()[0];
  else if (name === 'list') el = app.regions.list.querySelector('.fl-item.is-selected') || app.regions.list.querySelector('.fl-item') || app.regions.list.querySelector('.fl-items');
  else el = app.regions.reader.querySelector('.fl-reader-scroll');
  if (el && !el.hasAttribute('tabindex') && !/^(BUTTON|A|INPUT)$/.test(el.tagName)) el.tabIndex = -1;
  el?.focus({ preventScroll: true });
  el?.scrollIntoView?.({ block: 'nearest' });
  setPane(name);
}
function movePane(delta) {
  const i = PANES.indexOf(currentPane());
  focusPane(PANES[Math.max(0, Math.min(PANES.length - 1, i + delta))]);
}
// Arrow keys that keys.json doesn't claim. Returns true if handled.
function paneKey(e, combo) {
  if (combo === 'arrowleft') { movePane(-1); return true; }
  if (combo === 'arrowright') { movePane(1); return true; }
  const pane = currentPane();
  if (pane === 'reader' && (combo === 'arrowdown' || combo === 'arrowup')) {
    app.regions.reader.querySelector('.fl-reader-scroll')?.scrollBy({ top: combo === 'arrowdown' ? 70 : -70 });
    return true;
  }
  if (pane === 'list' && (combo === 'arrowdown' || combo === 'arrowup')) { moveSelection(combo === 'arrowdown' ? 1 : -1); return true; }
  if (pane === 'list' && combo === 'enter' && S.article) { runAction('open-original'); return true; }
  if (pane === 'sidebar' && ['arrowdown', 'arrowup', 'enter'].includes(combo)) {
    const rows = sidebarRows(); if (!rows.length) return false;
    let i = rows.indexOf(document.activeElement);
    if (i < 0) i = Math.max(0, rows.findIndex(r => r.getAttribute('aria-current') === 'true'));
    if (combo === 'enter') { rows[i].click(); setTimeout(() => focusPane('sidebar'), 0); return true; }
    const next = rows[Math.max(0, Math.min(rows.length - 1, i + (combo === 'arrowdown' ? 1 : -1)))];
    next.focus({ preventScroll: true }); next.scrollIntoView({ block: 'nearest' });
    setPane('sidebar');
    return true;
  }
  return false;
}

// ---------------------------------------------------------------- narrow screens show one pane at a time
function showPane(name) {
  const was = S.shownPane;
  S.shownPane = name;
  appEl.dataset.pane = name;
  document.getElementById('fl-control').dataset.pane = name;
  if (was !== name && document.documentElement.classList.contains('fl-touch')) {
    mods.emit('pane', name);
  }
}
function watchNarrow() {
  const mq = matchMedia('(max-width: 760px)');
  const apply = () => {
    const was = document.documentElement.classList.contains('fl-touch');
    document.documentElement.classList.toggle('fl-touch', mq.matches);
    if (S.look) sizer.apply(S.look);
    if (!mq.matches) setTimeout(guard, 100);
    if (was !== mq.matches && S.look?.meta?.phone?.disableMods?.length) reloadLook(); // load or drop the phone-off mods
  };
  mq.addEventListener('change', apply);
  apply();
}

// ---------------------------------------------------------------- offline reading (phone / server mode)
async function startOfflineReading() {
  if ('serviceWorker' in navigator) {
    try { await navigator.serviceWorker.register('/sw.js', { scope: '/' }); } catch (e) { reportError('service worker', e); }
  }
  offline.onChange((isOff) => {
    if (isOff) toast(t('Offline — showing saved articles'), { ms: 4000 });
    else backOnline();
  });
  window.addEventListener('online', () => backOnline());
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden) return;
    const last = await offline.lastSync().catch(() => 0);
    if (Date.now() - (last || 0) > 15 * 60e3) saveForOffline();
  });
  setTimeout(saveForOffline, 3000);
}
// Hand the service worker this look's files so the look (theme, mods, images) also works offline.
async function keepLookOffline(look) {
  if (!cookieMode || !('serviceWorker' in navigator) || !look) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const urls = [look.themeUrl, ...(look.mods || []).map(m => m.url), ...(look.assets || [])];
    (navigator.serviceWorker.controller || reg.active)?.postMessage({ type: 'keep-look', urls });
  } catch { /* no service worker: online only */ }
}
let syncing = null;
function saveForOffline() {
  if (syncing) return syncing;
  syncing = (async () => {
    try {
      await navigator.serviceWorker?.ready;
      const r = await offline.sync(GET);
      app.control?.offlineStatus?.(r);
      if (S.items.length) { for (const it of S.items) it.offline = offline.isSaved(it.id); renderList({ keepScroll: true }); }
    } catch { /* offline or server busy: try again later */ }
    finally { syncing = null; }
  })();
  return syncing;
}
app.saveForOffline = saveForOffline;
let backing = false;
async function backOnline() {
  if (backing) return; backing = true;
  try {
    const sent = await offline.flush(POST);
    if (sent) toast(`Sent ${sent} change${sent > 1 ? 's' : ''} made offline`);
    await reloadState(); await Promise.all([reloadFeeds(), reloadItems({ keepScroll: true })]);
    saveForOffline();
  } catch { /* still unreachable */ }
  finally { backing = false; }
}
app.showPane = showPane;

function comboOf(e) {
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase();
  return [e.ctrlKey || e.metaKey ? 'ctrl' : '', e.altKey ? 'alt' : '', e.shiftKey ? 'shift' : '', k].filter(Boolean).join('+');
}
function onKey(e, { inReader = false } = {}) {
  if (e.isComposing || e.defaultPrevented) return;
  const t0 = e.composedPath()[0];
  const typing = t0 && (t0.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t0.tagName) || ['textbox', 'searchbox', 'combobox'].includes(t0.getAttribute?.('role')));
  const combo = comboOf(e);
  if (combo === 'ctrl+alt+s' || combo === 'ctrl+alt+shift+s') { e.preventDefault(); toggleSafeMode(); return; }
  if (typing && !e.ctrlKey && !e.metaKey) return;
  if (typing && combo === 'ctrl+z') return; // let text fields undo text
  if (inReader) setPane('reader', { quiet: true });
  const keys = S.keys || {};
  let action = keys[combo];
  if (!action && e.shiftKey && e.key.length === 1) action = keys[e.key.toLowerCase()] && !/[a-z]/.test(e.key.toLowerCase()) ? keys[e.key.toLowerCase()] : keys[e.key];
  if (!action) {
    if (!typing && paneKey(e, combo)) { e.preventDefault(); e.stopPropagation(); }
    return;
  }
  e.preventDefault();
  runAction(action);
}
function toggleSafeMode() {
  const q = new URLSearchParams(location.search);
  if (safeMode) q.delete('safe'); else q.set('safe', '1');
  location.search = q.toString();
}
function bindKeys() {
  window.addEventListener('keydown', (e) => onKey(e));
  // mouse use hides the keyboard pane outline until the keyboard is used again
  window.addEventListener('mousedown', () => setPane(S.pane || 'list', { quiet: true }), true);
}

// ---------------------------------------------------------------- toasts & helpers
function toast(msg, { error = false, ms = 3200 } = {}) {
  const el = h('div', { class: `fl-toast${error ? ' is-error' : ''}` }, msg);
  document.getElementById('fl-toasts').append(el);
  setTimeout(() => el.remove(), ms);
}
function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

boot().catch(e => { reportError('boot', e); document.body.insertAdjacentHTML('beforeend', `<pre style="position:fixed;inset:20px;z-index:9;background:#fff;color:#900;padding:20px;white-space:pre-wrap">Feedloom failed to start:\n${esc(e.stack || e.message)}</pre>`); });
