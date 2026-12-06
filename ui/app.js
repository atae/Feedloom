// Feedloom shell: renders the three core regions, applies the active look, runs mods.
import { GET, POST, PATCH, events, reportError, safeMode } from './api.js';
import { createModRuntime } from './mods.js';
import { mountControl } from './control.js';
import { icon, esc, timeAgo, fmtDate, h } from './util.js';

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
  toast, reloadState, reloadLook, reloadFeeds, reloadItems, selectItem, setView, refreshAll, runAction, markAllRead,
};
const S = app.state;
const mods = createModRuntime(app);
app.mods = mods;

// ---------------------------------------------------------------- boot
async function boot() {
  for (const r of CORE) {
    const el = document.createElement('section');
    el.dataset.region = r; el.className = `fl-${r}`; el.setAttribute('aria-label', r);
    app.regions[r] = el;
  }
  buildSidebarSkeleton(); buildListSkeleton(); buildReaderSkeleton();
  await reloadState();
  await Promise.all([reloadFeeds(), reloadItems()]);
  await applyLook();
  mountControl(app);
  bindKeys();
  events({
    'items:new': () => { S.newCount++; reloadFeeds(); updateNewBanner(); },
    'refresh:done': (d) => { reloadFeeds(); mods.emit('refresh', d); if (d.added && S.items.length === 0) reloadItems(); setRefreshing(false); },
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
  document.getElementById('fl-theme').href = look.themeUrl;
  appEl.dataset.look = look.id;
  applyLayout(look.layout);
  S.readerCss = look.readerCss || '';
  S.assetBase = look.assetBase || `/cfg/looks/${look.id}/assets/`;
  renderSidebar(); renderList(); renderReader();
  await mods.load(look);
  mods.emit('feeds', S.feeds); mods.emit('items', S.items); mods.emit('counts', S.counts);
  if (S.article) mods.emit('select', S.article);
  setTimeout(guard, 800);
}
async function reloadLook() { appliedLookKey = ''; await reloadState(); await applyLook(); }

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
  for (const r of CORE) {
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
function setView(v) {
  S.view = { view: v.view || 'all', feedId: v.feedId ?? null, folder: v.folder ?? null, tag: v.tag ?? null };
  S.selectedId = null;
  renderSidebar(); reloadItems();
  mods.emit('view', S.view);
}
async function refreshAll(force = false) {
  setRefreshing(true);
  try { const r = await POST('/api/refresh', { force }); if (r.errors?.length) toast(`${r.errors.length} feed${r.errors.length > 1 ? 's' : ''} failed to update`, { error: true }); await reloadFeeds(); if (r.added) { S.newCount = r.added; updateNewBanner(); } }
  catch (e) { toast(e.message, { error: true }); }
  finally { setRefreshing(false); }
}
function setRefreshing(on) { app.regions.list.querySelector('[data-act="refresh"]')?.classList.toggle('is-on', on); }

async function selectItem(id, { scroll = true } = {}) {
  if (id == null) return;
  S.selectedId = id;
  for (const el of app.regions.list.querySelectorAll('.fl-item')) el.classList.toggle('is-selected', Number(el.dataset.id) === id);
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
  if (!n) return toast('Nothing unread here');
  await POST('/api/items/mark-all-read', S.view);
  toast(`Marked ${n}${S.hasMore ? '+' : ''} as read`);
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
function buildSidebarSkeleton() {
  const el = app.regions.sidebar;
  el.innerHTML = `
    <div class="fl-brand"><span class="fl-brand-mark"></span><span>Feedloom</span></div>
    <nav class="fl-sidebar-scroll fl-scroll"></nav>
    <div class="fl-sidebar-actions">
      <button class="fl-btn" data-act="add" title="Add feed">${icon('plus')}<span>Add</span></button>
      <span style="flex:1"></span>
      <button class="fl-btn" data-act="looks" title="Looks (Ctrl+L)">${icon('palette')}</button>
      <button class="fl-btn" data-act="ai" title="Ask the designer (Ctrl+K)">${icon('sparkle')}</button>
      <button class="fl-btn" data-act="settings" title="Settings (Ctrl+,)">${icon('gear')}</button>
    </div>`;
  el.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.act) return runAction(b.dataset.act === 'add' ? 'add-feed' : b.dataset.act);
    if (b.dataset.view) return setView({ view: b.dataset.view, tag: b.dataset.tag });
    if (b.dataset.feed) return setView({ view: 'feed', feedId: Number(b.dataset.feed) });
    if (b.dataset.folder != null) {
      if (e.target.closest('.fl-caret')) { toggleFolder(b.dataset.folder); return; }
      return setView({ view: 'folder', folder: b.dataset.folder });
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
function renderSidebar() {
  const nav = app.regions.sidebar.querySelector('nav');
  const c = S.counts || {}; const v = S.view;
  const views = [['all', 'All articles', 'inbox', c.unread], ['unread', 'Unread', 'dot', c.unread], ['starred', 'Starred', 'star', c.starred], ['today', 'Today', 'sun', c.today]];
  if (c.podcasts || S.feeds.some(f => /podcast|youtube|video/i.test(f.url))) views.push(['podcasts', 'Podcasts & video', 'play', c.podcasts]);
  const navBtn = (view, label, ic, count, extra = '') => `<button class="fl-nav-item${v.view === view && !v.tag ? ' is-active' : ''}" data-view="${view}"${extra}>${icon(ic)}<span class="fl-feed-title">${esc(label)}</span>${count ? `<span class="fl-count">${count}</span>` : ''}</button>`;
  let html = `<div class="fl-views">${views.map(x => navBtn(...x)).join('')}</div>`;
  const tags = Object.entries(c.tags || {}).sort((a, b) => a[0].localeCompare(b[0]));
  if (tags.length) {
    html += `<div class="fl-section-label">Tags</div>` + tags.map(([t, n]) => `<button class="fl-nav-item${v.view === 'tag' && v.tag === t ? ' is-active' : ''}" data-view="tag" data-tag="${esc(t)}">${icon('tag')}<span class="fl-feed-title">${esc(t)}</span><span class="fl-count">${n}</span></button>`).join('');
  }
  html += `<div class="fl-section-label">Feeds</div>`;
  if (!S.feeds.length) html += `<div class="fl-empty" style="padding:12px 8px;text-align:left">No feeds yet. Click <b>Add</b> below, or import an OPML file in Settings.</div>`;
  const groups = new Map();
  for (const f of S.feeds) { const k = f.folder || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(f); }
  const feedBtn = (f) => `<button class="fl-feed${v.view === 'feed' && v.feedId === f.id ? ' is-active' : ''}${f.last_error && f.error_count > 1 ? ' has-error' : ''}" data-feed="${f.id}" title="${esc(f.last_error ? `Error: ${f.last_error}` : f.url)}">
      ${S.showIcons ? `<img class="fl-feed-icon" src="${esc(f.favicon || '')}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">` : ''}
      <span class="fl-feed-title">${esc(f.display_title)}</span>${f.unread ? `<span class="fl-count">${f.unread}</span>` : ''}</button>`;
  for (const [folder, list] of [...groups].sort((a, b) => (a[0] === '' ? 1 : b[0] === '' ? -1 : a[0].localeCompare(b[0])))) {
    if (!folder) { html += list.map(feedBtn).join(''); continue; }
    const unread = list.reduce((s, f) => s + f.unread, 0);
    html += `<div class="fl-folder${S.collapsed.has(folder) ? ' is-collapsed' : ''}">
      <button class="fl-folder-head${v.view === 'folder' && v.folder === folder ? ' is-active' : ''}" data-folder="${esc(folder)}"><span class="fl-caret">${icon('chevron')}</span><span class="fl-feed-title">${esc(folder)}</span>${unread ? `<span class="fl-count">${unread}</span>` : ''}</button>
      ${list.map(feedBtn).join('')}</div>`;
  }
  nav.innerHTML = html;
  for (const el of nav.querySelectorAll('[data-feed]')) mods.decorate('feed', el, S.feeds.find(f => f.id === Number(el.dataset.feed)));
}

// ---------------------------------------------------------------- list
function viewTitle() {
  const v = S.view;
  if (S.query) return `Search: ${S.query}`;
  if (v.view === 'feed') return S.feeds.find(f => f.id === v.feedId)?.display_title || 'Feed';
  if (v.view === 'folder') return v.folder;
  if (v.view === 'tag') return `#${v.tag}`;
  return { all: 'All articles', unread: 'Unread', starred: 'Starred', today: 'Today', podcasts: 'Podcasts & video' }[v.view] || 'Articles';
}
function buildListSkeleton() {
  const el = app.regions.list;
  el.innerHTML = `
    <header class="fl-list-header">
      <div class="fl-list-title"></div>
      <div class="fl-list-actions">
        <button class="fl-btn" data-act="unread-only" title="Show only unread">${icon('dot')}</button>
        <button class="fl-btn" data-act="search" title="Search (/)">${icon('search')}</button>
        <button class="fl-btn" data-act="mark-all-read" title="Mark all as read (Shift+A)">${icon('checks')}</button>
        <button class="fl-btn" data-act="refresh" title="Refresh (R)">${icon('refresh')}</button>
      </div>
      <div class="fl-search"><input type="search" placeholder="Search all articles…" aria-label="Search"></div>
    </header>
    <div class="fl-new-banner" hidden></div>
    <div class="fl-items fl-scroll" tabindex="-1"><div class="fl-items-inner"></div></div>`;
  el.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act) return runAction(act);
    if (e.target.closest('.fl-more-btn')) return loadMore();
    if (e.target.closest('.fl-new-banner')) { el.querySelector('.fl-new-banner').hidden = true; return reloadItems(); }
    const row = e.target.closest('.fl-item');
    if (row) selectItem(Number(row.dataset.id), { scroll: false });
  });
  el.addEventListener('dblclick', (e) => { const row = e.target.closest('.fl-item'); if (row) runAction('open-original'); });
  const input = el.querySelector('.fl-search input');
  input.addEventListener('input', debounce(() => { S.query = input.value.trim(); reloadItems(); }, 220));
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { input.value = ''; S.query = ''; el.querySelector('.fl-search').classList.remove('is-open'); input.blur(); reloadItems(); } if (e.key === 'Enter' || e.key === 'ArrowDown') { input.blur(); runAction('next'); } });
  const scroller = el.querySelector('.fl-items');
  scroller.addEventListener('scroll', () => { if (S.hasMore && scroller.scrollTop + scroller.clientHeight > scroller.scrollHeight - 400 && !S.loadingMore) { S.loadingMore = true; loadMore().finally(() => { S.loadingMore = false; }); } });
}
function updateNewBanner() {
  const b = app.regions.list.querySelector('.fl-new-banner');
  if (!b || !S.newCount) return;
  b.hidden = false; b.className = 'fl-new-banner fl-btn'; b.style.cssText = 'width:100%;justify-content:center;border-radius:0;border-bottom:1px solid var(--border);color:var(--accent)';
  b.textContent = 'New articles — show';
}
function renderList({ keepScroll = false } = {}) {
  const el = app.regions.list;
  if (!S.newCount) el.querySelector('.fl-new-banner').hidden = true;
  el.querySelector('.fl-list-title').textContent = viewTitle();
  el.querySelector('[data-act="unread-only"]').classList.toggle('is-on', S.unreadOnly);
  el.querySelector('[data-act="unread-only"]').title = S.unreadOnly ? 'Showing unread — click to show all' : 'Showing all — click for unread only';
  const scroller = el.querySelector('.fl-items'); const top = scroller.scrollTop;
  const inner = el.querySelector('.fl-items-inner');
  const o = S.listOpts || {};
  if (!S.items.length) {
    inner.innerHTML = `<div class="fl-empty">${S.query ? 'No matches.' : S.feeds.length ? (S.unreadOnly ? 'All caught up. ✓' : 'Nothing here yet.') : 'Add a feed to get started.'}</div>`;
  } else {
    inner.innerHTML = S.items.map(it => `
      <article class="fl-item${it.read ? '' : ' is-unread'}${it.starred ? ' is-starred' : ''}${it.enclosure_url ? ' has-media' : ''}${it.id === S.selectedId ? ' is-selected' : ''}" data-id="${it.id}" tabindex="-1">
        ${o.showFeed !== false ? `<div class="fl-item-feed">${esc(it.feed_title)}</div>` : ''}
        <div class="fl-item-meta"><span class="fl-star-mark">${icon('star-fill')}</span>${it.enclosure_url ? icon(/video/.test(it.enclosure_type) ? 'play' : 'headphones') : ''}<time datetime="${new Date(it.published).toISOString()}">${timeAgo(it.published)}</time></div>
        <div class="fl-item-title">${esc(it.title)}</div>
        ${o.showSummary !== false && it.summary ? `<div class="fl-item-summary">${esc(it.summary)}</div>` : ''}
        ${it.tags ? `<div class="fl-item-tags">${it.tags.split(',').map(t => `<span class="fl-tag">${esc(t)}</span>`).join('')}</div>` : ''}
        ${o.showImages !== false && it.image ? `<img class="fl-item-thumb" src="${esc(it.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}
      </article>`).join('') + (S.hasMore ? `<div class="fl-more"><button class="fl-btn fl-more-btn">Load more</button></div>` : '');
    for (const row of inner.querySelectorAll('.fl-item')) mods.decorate('item', row, S.items.find(i => i.id === Number(row.dataset.id)));
  }
  scroller.scrollTop = keepScroll ? top : 0;
}

// ---------------------------------------------------------------- reader
function buildReaderSkeleton() {
  const el = app.regions.reader;
  el.innerHTML = `<div class="fl-reader-toolbar"></div><div class="fl-reader-scroll fl-scroll"></div>`;
  el.addEventListener('click', (e) => { const act = e.target.closest('[data-act]')?.dataset.act; if (act) runAction(act); });
}
function renderReaderToolbar() {
  const tb = app.regions.reader.querySelector('.fl-reader-toolbar'); const a = S.article;
  if (!a) { tb.innerHTML = ''; return; }
  tb.innerHTML = `
    <button class="fl-btn" data-act="prev" title="Previous (K)">${icon('up')}</button>
    <button class="fl-btn" data-act="next" title="Next (J)">${icon('down')}</button>
    <span class="fl-spacer"></span>
    <button class="fl-btn${a.starred ? ' is-on' : ''}" data-act="star" title="Star (S)">${icon(a.starred ? 'star-fill' : 'star')}</button>
    <button class="fl-btn" data-act="toggle-read" title="Mark ${a.read ? 'unread' : 'read'} (M)">${icon(a.read ? 'dot' : 'check')}</button>
    <button class="fl-btn${a.showFull ? ' is-on' : ''}" data-act="full-text" title="Full article text (F)" ${a.url ? '' : 'disabled'}>${a.loadingFull ? icon('spinner') : icon('doc')}</button>
    <button class="fl-btn" data-act="open-original" title="Open in browser (O)" ${a.url ? '' : 'disabled'}>${icon('external')}</button>`;
}
function renderReader() {
  const scroll = app.regions.reader.querySelector('.fl-reader-scroll'); const a = S.article;
  renderReaderToolbar();
  if (!a) {
    scroll.innerHTML = `<div class="fl-reader-empty"><div>${S.feeds.length ? 'Pick an article.<br><br><kbd>J</kbd> / <kbd>K</kbd> to move · <kbd>Ctrl</kbd>+<kbd>K</kbd> to reshape this app' : 'Welcome to Feedloom.<br>Add a feed to start reading,<br>then press <kbd>Ctrl</kbd>+<kbd>K</kbd> to redesign the app by asking.'}</div></div>`;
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
      ${a.showFull ? '<p class="fl-extract-note">Showing the full article fetched from the site.</p>' : ''}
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
    frame.addEventListener('load', () => fitFrame(frame), { once: true });
    el.replaceChildren(frame);
  },
};
app.articleHtml = (a) => (a.showFull && a.full_content) || a.content || '';
const TOKEN_NAMES = ['--bg', '--surface', '--surface-2', '--reader-bg', '--text', '--text-muted', '--border', '--accent', '--accent-text', '--font-reader', '--font-mono', '--reader-font-size', '--line-height', '--radius'];
function articleDoc(a) {
  const cs = getComputedStyle(app.regions.reader);
  const tokens = TOKEN_NAMES.map(t => `${t}:${cs.getPropertyValue(t)}`).join(';');
  const body = (a.showFull && a.full_content) || a.content || (a.summary ? `<p>${esc(a.summary)}</p>` : '<p><em>No content in the feed. Use full text (F) or open the original (O).</em></p>');
  const base = a.url ? `<base href="${esc(a.url)}" target="_blank">` : '<base target="_blank">';
  return `<!doctype html><html><head><meta charset="utf-8">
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
      const i = box.querySelector('input'); i.focus(); i.select(); return;
    }
    case 'play-pause': { const m = app.regions.reader.querySelector('audio, video'); if (m) m.paused ? m.play() : m.pause(); return; }
    case 'ai': case 'looks': case 'settings': case 'add-feed': case 'undo': case 'customize': case 'history':
      return app.control?.open(name);
    default: toast(`Unknown action: ${name}`, { error: true });
  }
}
function comboOf(e) {
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase();
  return [e.ctrlKey || e.metaKey ? 'ctrl' : '', e.altKey ? 'alt' : '', e.shiftKey ? 'shift' : '', k].filter(Boolean).join('+');
}
function bindKeys() {
  window.addEventListener('keydown', (e) => {
    const t = e.composedPath()[0];
    const typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    const combo = comboOf(e);
    if (combo === 'ctrl+alt+s' || combo === 'ctrl+alt+shift+s') { e.preventDefault(); location.search = safeMode ? '' : '?safe=1'; return; }
    if (typing && !e.ctrlKey && !e.metaKey) return;
    if (typing && combo === 'ctrl+z') return; // let text fields undo text
    const keys = S.keys || {};
    let action = keys[combo];
    if (!action && e.shiftKey && e.key.length === 1) action = keys[e.key.toLowerCase()] && !/[a-z]/.test(e.key.toLowerCase()) ? keys[e.key.toLowerCase()] : keys[e.key];
    if (!action) return;
    e.preventDefault();
    runAction(action);
  });
}

// ---------------------------------------------------------------- toasts & helpers
function toast(msg, { error = false, ms = 3200 } = {}) {
  const el = h('div', { class: `fl-toast${error ? ' is-error' : ''}` }, msg);
  document.getElementById('fl-toasts').append(el);
  setTimeout(() => el.remove(), ms);
}
function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

boot().catch(e => { reportError('boot', e); document.body.insertAdjacentHTML('beforeend', `<pre style="position:fixed;inset:20px;z-index:9;background:#fff;color:#900;padding:20px;white-space:pre-wrap">Feedloom failed to start:\n${esc(e.stack || e.message)}</pre>`); });
