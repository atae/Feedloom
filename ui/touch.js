// Touch gestures for the one-pane-at-a-time phone layout:
//   reader: swipe right → back to the list, swipe left → next article
//   list:   swipe a row left → read/unread, right → star; pull down at the top → refresh;
//           swipe right from the left edge → feeds
const H_MIN = 70;    // px of horizontal travel that counts as a swipe
const V_MAX = 45;    // ...as long as the finger didn't move this far vertically
const EDGE = 28;     // px from the left edge for the "back" edge swipe

export function bindTouch(app) {
  const S = app.state;
  const narrow = () => document.documentElement.classList.contains('fl-touch');

  // ---------- reader + edge swipes (also inside the article iframe) ----------
  let start = null;
  const down = (x, y, target) => { start = { x, y, t: Date.now(), target }; };
  const up = (x, y) => {
    if (!start || !narrow()) return;
    const dx = x - start.x; const dy = y - start.y; const fromEdge = start.x < EDGE;
    const fast = Date.now() - start.t < 700;
    start = null;
    if (Math.abs(dy) > V_MAX || Math.abs(dx) < H_MIN || !fast) return;
    if (S.shownPane === 'reader') {
      if (dx > 0) app.showPane('list');
      else app.runAction('next');
    } else if (S.shownPane === 'list' && fromEdge && dx > 0) app.showPane('sidebar');
  };
  const onStart = (e) => { if (e.touches.length === 1 && !e.target.closest?.('.fl-item')) down(e.touches[0].clientX, e.touches[0].clientY, e.target); };
  const onEnd = (e) => { const t = e.changedTouches[0]; if (t) up(t.clientX, t.clientY); };
  for (const r of ['reader', 'list']) {
    app.regions[r].addEventListener('touchstart', onStart, { passive: true });
    app.regions[r].addEventListener('touchend', onEnd, { passive: true });
  }
  // the article body is a same-origin iframe; its touches don't bubble to the page
  app.onArticleFrame = (frame) => {
    try {
      const doc = frame.contentDocument;
      doc.addEventListener('touchstart', (e) => { if (e.touches.length === 1) down(e.touches[0].screenX, e.touches[0].screenY, null); }, { passive: true });
      doc.addEventListener('touchend', (e) => { const t = e.changedTouches[0]; if (t) up(t.screenX, t.screenY); }, { passive: true });
    } catch {}
  };

  // ---------- list rows: swipe to mark read / star ----------
  let row = null;
  const list = app.regions.list;
  list.addEventListener('touchstart', (e) => {
    const el = e.target.closest('.fl-item');
    if (!el || !narrow() || e.touches.length !== 1) return;
    row = { el, x: e.touches[0].clientX, y: e.touches[0].clientY, dx: 0, locked: null };
  }, { passive: true });
  list.addEventListener('touchmove', (e) => {
    if (!row) return;
    const t = e.touches[0];
    const dx = t.clientX - row.x; const dy = t.clientY - row.y;
    if (row.locked == null && (Math.abs(dx) > 10 || Math.abs(dy) > 10)) row.locked = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    if (row.locked !== 'x') return;
    row.dx = Math.max(-140, Math.min(140, dx));
    row.el.style.transform = `translateX(${row.dx}px)`;
    row.el.dataset.swipe = row.dx > H_MIN ? 'star' : row.dx < -H_MIN ? 'read' : '';
  }, { passive: true });
  list.addEventListener('touchend', () => {
    if (!row) return;
    const { el, dx, locked } = row; row = null;
    el.style.transition = 'transform .18s ease-out'; el.style.transform = '';
    setTimeout(() => { el.style.transition = ''; delete el.dataset.swipe; }, 200);
    if (locked !== 'x' || Math.abs(dx) < H_MIN) return;
    const id = Number(el.dataset.id); const it = S.items.find(i => i.id === id); if (!it) return;
    if (dx < 0) app.setRead(id, !it.read);
    else app.setStar(id, !it.starred);
  });

  // ---------- pull to refresh ----------
  let pull = null;
  const scroller = () => list.querySelector('.fl-items');
  list.addEventListener('touchstart', (e) => {
    const sc = scroller();
    if (narrow() && sc && sc.scrollTop <= 0 && e.touches.length === 1) pull = { y: e.touches[0].clientY, d: 0 };
  }, { passive: true });
  list.addEventListener('touchmove', (e) => {
    if (!pull) return;
    pull.d = Math.max(0, e.touches[0].clientY - pull.y);
    list.style.setProperty('--fl-pull', `${Math.min(pull.d, 110)}px`);
    list.classList.toggle('fl-pull-ready', pull.d > 80);
  }, { passive: true });
  list.addEventListener('touchend', () => {
    if (!pull) return;
    const go = pull.d > 80; pull = null;
    list.style.removeProperty('--fl-pull'); list.classList.remove('fl-pull-ready');
    if (go) app.refreshAll(true);
  });
}
