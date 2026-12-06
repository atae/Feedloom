// Resizable panels: drag the borders between sidebar | list | reader. Widths are remembered per look;
// double-click a border to go back to the look's own widths. Works for any layout where the three core
// regions sit side by side in one row. Grips live in <body> so no look can cover or disable them.
const MIN = { sidebar: 160, list: 260, reader: 360 };
const MAX = { sidebar: 520, list: 820 };

export function createPanelSizer(app) {
  const appEl = document.getElementById('app');
  let grips = [];
  let look = null;
  let cols = null;       // track list currently applied
  let idx = null;        // { sidebar: n, list: n } column indexes in the grid
  let ro = null;

  const key = () => `fl-panels:${look?.id}`;
  const load = () => { try { return JSON.parse(localStorage.getItem(key())) || {}; } catch { return {}; } };
  const save = (v) => { try { localStorage.setItem(key(), JSON.stringify(v)); } catch {} };

  function tracks(str) { return String(str || '').trim().split(/\s+(?![^(]*\))/).filter(Boolean); }

  function columnsFor(layout) {
    const rows = (layout?.areas || ['sidebar list reader']).map(r => r.trim().split(/\s+/));
    const row = rows.find(r => r.includes('sidebar') && r.includes('list') && r.includes('reader'));
    if (!row) return null;
    const s = row.lastIndexOf('sidebar'); const l = row.lastIndexOf('list'); const r = row.indexOf('reader');
    if (!(s < l && l < r) || row.indexOf('list') !== s + 1 || r !== l + 1) return null; // not side by side
    return { sidebar: s, list: l, width: row.length };
  }

  function apply(nextLook) {
    look = nextLook;
    clear();
    if (document.documentElement.classList.contains('fl-touch')) return;
    idx = columnsFor(look?.layout);
    if (!idx) return;
    const base = tracks(look.layout?.columns);
    cols = base.length === idx.width ? base : Array.from({ length: idx.width }, (_, i) => (i === idx.sidebar ? '250px' : i === idx.list ? '380px' : '1fr'));
    const saved = load();
    if (saved.sidebar) cols[idx.sidebar] = `${saved.sidebar}px`;
    if (saved.list) cols[idx.list] = `${saved.list}px`;
    if (saved.sidebar || saved.list) appEl.style.gridTemplateColumns = cols.join(' ');
    for (const region of ['sidebar', 'list']) {
      const g = document.createElement('div');
      g.className = 'fl-grip'; g.dataset.edge = region; g.title = 'Drag to resize · double-click to reset';
      g.addEventListener('pointerdown', (e) => drag(e, region));
      g.addEventListener('dblclick', reset);
      document.body.append(g);
      grips.push(g);
    }
    place();
    ro = new ResizeObserver(place);
    ro.observe(appEl);
    window.addEventListener('resize', place);
  }

  function place() {
    for (const g of grips) {
      const r = app.regions[g.dataset.edge].getBoundingClientRect();
      const visible = r.width > 0 && getComputedStyle(appEl).display !== 'none';
      g.style.display = visible ? '' : 'none';
      g.style.left = `${Math.round(r.right - 3)}px`; g.style.top = `${Math.round(r.top)}px`; g.style.height = `${Math.round(r.height)}px`;
    }
  }

  function drag(e, region) {
    e.preventDefault();
    const g = e.currentTarget; g.setPointerCapture(e.pointerId);
    document.documentElement.classList.add('fl-resizing');
    const start = app.regions[region].getBoundingClientRect().width; const x0 = e.clientX;
    const other = region === 'sidebar' ? 'list' : 'sidebar';
    const otherW = app.regions[other].getBoundingClientRect().width;
    const move = (ev) => {
      const readerRoom = appEl.clientWidth - otherW - MIN.reader;
      const w = Math.round(Math.max(MIN[region], Math.min(MAX[region], readerRoom, start + ev.clientX - x0)));
      cols[idx[region]] = `${w}px`;
      if (cols[idx[other]].endsWith('fr') || cols[idx[other]].includes('(')) cols[idx[other]] = `${Math.round(otherW)}px`;
      appEl.style.gridTemplateColumns = cols.join(' ');
      place();
    };
    const up = () => {
      g.removeEventListener('pointermove', move); g.removeEventListener('pointerup', up);
      document.documentElement.classList.remove('fl-resizing');
      save({ sidebar: parseInt(cols[idx.sidebar], 10) || undefined, list: parseInt(cols[idx.list], 10) || undefined });
    };
    g.addEventListener('pointermove', move); g.addEventListener('pointerup', up);
  }

  function reset() {
    try { localStorage.removeItem(key()); } catch {}
    appEl.style.gridTemplateColumns = look?.layout?.columns || '';
    apply(look);
  }

  function clear() {
    for (const g of grips) g.remove();
    grips = [];
    ro?.disconnect(); ro = null;
    window.removeEventListener('resize', place);
  }

  return { apply, reset, place };
}
