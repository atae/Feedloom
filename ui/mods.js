// Mod runtime: loads a look's mods/*.js and gives each one a scoped `api` (documented in AGENTS.md).
// Everything a mod registers is tracked so a reload removes it cleanly.
import { reportError, POST } from './api.js';
import { h } from './util.js';

export const API_VERSION = 2; // 2: api.options, api.look.brand, library mods, assets resolved through "extends"
export const RENDER_KINDS = ['body', 'audio', 'video', 'youtube', 'image'];

export function createModRuntime(app) {
  let scopes = [];          // one per loaded mod
  let paused = false;
  const listeners = new Map();   // event -> Set<{fn, mod}>
  const decorators = { item: [], feed: [], article: [] };
  const commands = new Map();
  const renderers = new Map();   // kind -> { fn, mod }

  function newScope(name, look, { assetBase = null, options = null } = {}) {
    const scope = { name, cleanups: [], panels: [] };
    const guardFn = (fn, where) => (...args) => {
      try { return fn(...args); } catch (e) { report(`${name} (${where})`, e); }
    };
    const store = {
      get: (k) => { try { return JSON.parse(localStorage.getItem(`fl-mod:${look.id}:${k}`)); } catch { return null; } },
      set: (k, v) => { try { localStorage.setItem(`fl-mod:${look.id}:${k}`, JSON.stringify(v)); } catch {} },
    };
    const api = {
      version: API_VERSION,
      look: { id: look.id, name: look.meta?.name || look.id, brand: look.meta?.brand || 'Feedloom' },
      options: Object.freeze({ ...(options || {}) }),
      get reduceMotion() { return document.documentElement.classList.contains('reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches; },
      el: h,
      store,
      toast: (msg) => app.toast(String(msg)),
      asset: (file) => `${assetBase || look.assetBase || `/look-asset/${look.id}/`}${String(file).replace(/^\/+/, '').replace(/^assets\//, '')}`,
      lib: (spec) => import(/* @vite-ignore */ spec === 'three' ? 'three' : spec.startsWith('three/addons/') ? spec : `three/addons/${spec}`),
      css(text) {
        const s = h('style', { 'data-mod': name }); s.textContent = String(text);
        document.head.append(s);
        scope.cleanups.push(() => s.remove());
        return () => s.remove();
      },
      on(event, fn) {
        const entry = { fn: guardFn(fn, `on ${event}`) };
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event).add(entry);
        const off = () => listeners.get(event)?.delete(entry);
        scope.cleanups.push(off);
        return off;
      },
      decorate(target, fn) {
        if (!decorators[target]) throw new Error(`decorate target must be one of: ${Object.keys(decorators).join(', ')}`);
        const entry = guardFn(fn, `decorate ${target}`);
        decorators[target].push(entry);
        scope.cleanups.push(() => { const i = decorators[target].indexOf(entry); if (i >= 0) decorators[target].splice(i, 1); });
        // decorate what is already on screen
        rerender(target);
      },
      renderer(kind, fn) {
        if (!RENDER_KINDS.includes(kind)) throw new Error(`renderer kind must be one of: ${RENDER_KINDS.join(', ')}`);
        if (typeof fn !== 'function') throw new Error('renderer needs a function (el, article, { renderDefault }) => {}');
        const entry = { fn, mod: name };
        renderers.set(kind, entry);
        scope.cleanups.push(() => { if (renderers.get(kind) === entry) renderers.delete(kind); });
        app.rerenderReader?.();
      },
      command({ id, title, run, key }) {
        if (!id || typeof run !== 'function') throw new Error('command needs { id, run }');
        commands.set(id, { id, title: title || id, run: guardFn(run, `command ${id}`), mod: name });
        if (key) app.state.keys = { ...app.state.keys, [String(key).toLowerCase()]: `command:${id}` };
        scope.cleanups.push(() => commands.delete(id));
      },
      registerPanel(area, spec = {}) {
        const slot = app.panelSlots?.[area];
        if (!slot) { report(name, new Error(`registerPanel("${area}"): the layout has no area named "${area}". Add it to layout.json "areas".`)); return; }
        slot.replaceChildren();
        const el = h('div', { class: 'fl-panel-inner', style: { height: '100%' } });
        slot.append(el);
        try { spec.mount?.(el); } catch (e) { report(`${name} (panel ${area})`, e); }
        scope.cleanups.push(() => { try { spec.unmount?.(el); } catch (e) { report(name, e); } el.remove(); });
      },
      layer(which, spec = {}) {
        const host = document.getElementById(which === 'front' ? 'fl-layer-front' : 'fl-layer-back');
        const el = h('div', { class: 'fl-layer', 'data-mod': name, style: { position: 'absolute', inset: '0' } });
        host.append(el);
        try { const r = spec.mount?.(el); if (r?.catch) r.catch(e => report(`${name} (layer)`, e)); } catch (e) { report(`${name} (layer)`, e); }
        scope.cleanups.push(() => { try { spec.unmount?.(el); } catch (e) { report(name, e); } el.remove(); });
      },
      raf(fn) {
        let id = 0; let last = performance.now(); let stopped = false;
        const tick = (t) => {
          if (stopped) return;
          const dt = Math.min((t - last) / 1000, 0.1); last = t;
          if (!paused && !api.reduceMotion) { try { fn(dt, t / 1000); } catch (e) { stopped = true; report(`${name} (raf)`, e); return; } }
          id = requestAnimationFrame(tick);
        };
        id = requestAnimationFrame(tick);
        const stop = () => { stopped = true; cancelAnimationFrame(id); };
        scope.cleanups.push(stop);
        return stop;
      },
      data: {
        items: () => app.state.items.slice(),
        feeds: () => app.state.feeds.slice(),
        selected: () => app.state.article,
        counts: () => ({ ...app.state.counts }),
        view: () => ({ ...app.state.view }),
        open: (id) => app.selectItem(Number(id)),
        markRead: async (id, read = true) => { await POST('/api/items/flags', { ids: [id], read }); },
        star: async (id, starred = true) => { await POST('/api/items/flags', { ids: [id], starred }); },
        refresh: () => app.refreshAll(true),
        setView: (v) => app.setView(v),
        search: (text) => { app.state.query = String(text || ''); return app.reloadItems(); },
      },
    };
    scope.api = api;
    return scope;
  }

  function rerender(target) {
    const R = app.regions;
    if (target === 'item') for (const el of R.list.querySelectorAll('.fl-item')) runDecorators('item', el, app.state.items.find(i => i.id === Number(el.dataset.id)));
    if (target === 'feed') for (const el of R.sidebar.querySelectorAll('[data-feed]')) runDecorators('feed', el, app.state.feeds.find(f => f.id === Number(el.dataset.feed)));
    if (target === 'article' && app.state.article) { const hd = R.reader.querySelector('.fl-article-header'); if (hd) runDecorators('article', hd, app.state.article); }
  }
  function runDecorators(target, el, data) { if (el && data) for (const fn of decorators[target]) fn(el, data); }

  function report(where, e) {
    reportError(`mod ${where}`, e);
    app.toast(`Mod "${where}" hit an error: ${e?.message || e}`, { error: true, ms: 5000 });
  }

  return {
    async load(look) {
      // look.json "phone": { "disableMods": [...] } — effects that don't fit the one-pane phone layout
      const phoneOff = document.documentElement.classList.contains('fl-touch') ? (look.meta?.phone?.disableMods || []).map(n => String(n).replace(/\.js$/, '')) : [];
      for (const m of look.mods || []) {
        if (phoneOff.includes(m.name.replace(/\.js$/, '')) || phoneOff.includes(m.name.replace(/^library:/, ''))) continue;
        const scope = newScope(m.name, look, m);
        scopes.push(scope);
        try {
          const mod = await import(m.url);
          if (typeof mod.default !== 'function') throw new Error('mod must `export default function (api) {}`');
          const ret = await mod.default(scope.api);
          if (typeof ret === 'function') scope.cleanups.push(ret);
        } catch (e) { report(m.name, e); }
      }
    },
    unload() {
      for (const s of scopes.reverse()) for (const c of s.cleanups.reverse()) { try { c(); } catch (e) { reportError(`mod ${s.name} cleanup`, e); } }
      scopes = [];
      listeners.clear(); commands.clear(); renderers.clear();
      for (const k of Object.keys(decorators)) decorators[k] = [];
      document.querySelectorAll('style[data-mod]').forEach(s => s.remove());
      document.getElementById('fl-layer-back').replaceChildren();
      document.getElementById('fl-layer-front').replaceChildren();
    },
    // Render one part of the reader with the look's override if any, falling back to the default on error.
    render(kind, el, article, renderDefault) {
      const r = renderers.get(kind);
      if (!r) return renderDefault();
      try {
        const out = r.fn(el, article, { renderDefault });
        if (out?.catch) out.catch(e => { report(`${r.mod} (renderer ${kind})`, e); el.replaceChildren(); renderDefault(); });
      } catch (e) { report(`${r.mod} (renderer ${kind})`, e); el.replaceChildren(); renderDefault(); }
    },
    emit(event, data) { for (const l of listeners.get(event) || []) l.fn(data); },
    decorate: runDecorators,
    runCommand(id) { const c = commands.get(id); if (!c) return app.toast(`No command "${id}" in this look`, { error: true }); c.run(); },
    commands: () => [...commands.values()],
    setPaused(p) { paused = p; },
  };
}
