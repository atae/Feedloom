// The malleable layer: a folder of plain files that the UI renders from and the AI edits.
//
// config/
//   AGENTS.md            regenerated on start (read-only)
//   settings.json        app settings (active look, refresh interval...)
//   keys.json            keyboard shortcuts
//   rules.json           filter rules applied to new articles
//   looks/
//     base/              the plain look, regenerated on start (read-only)
//     <look-id>/         look.json, layout.json, theme.css, mods/*.js
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULTS_DIR = path.join(here, '..', 'defaults', 'config');
export const CORE_REGIONS = ['sidebar', 'list', 'reader'];
const READ_ONLY = [/^AGENTS\.md$/, /^looks\/base(\/|$)/];
const MAX_FILE = 256 * 1024;

const DEFAULT_SETTINGS = {
  look: 'base',
  startupLook: 'last',
  refreshMinutes: 30,
  retentionDays: 90,
  markReadOnOpen: true,
  aiEnabled: true,
  sync: { provider: 'freshrss', enabled: false, url: '', username: '', intervalMin: 5 },
  ai: { provider: 'claude-code', model: '', baseUrl: '' },
};

export class Config {
  constructor({ configDir, dataDir, emit }) {
    this.dir = configDir;
    this.dataDir = dataDir;
    this.historyDir = path.join(dataDir, 'history');
    this.emit = emit || (() => {});
    this.watcher = null;
    this.selfWrites = 0;
  }

  init() {
    fs.mkdirSync(path.join(this.dir, 'looks'), { recursive: true });
    fs.mkdirSync(this.historyDir, { recursive: true });
    // Always refresh the read-only parts from the shipped defaults.
    fs.cpSync(path.join(DEFAULTS_DIR, 'AGENTS.md'), path.join(this.dir, 'AGENTS.md'));
    fs.rmSync(path.join(this.dir, 'looks', 'base'), { recursive: true, force: true });
    fs.cpSync(path.join(DEFAULTS_DIR, 'looks', 'base'), path.join(this.dir, 'looks', 'base'), { recursive: true });
    for (const f of ['keys.json', 'rules.json']) {
      const p = path.join(this.dir, f);
      if (!fs.existsSync(p)) fs.cpSync(path.join(DEFAULTS_DIR, f), p);
    }
    this.migrateKeys();
    const sp = path.join(this.dir, 'settings.json');
    const current = fs.existsSync(sp) ? safeJson(fs.readFileSync(sp, 'utf8')) || {} : {};
    const merged = { ...DEFAULT_SETTINGS, ...current, ai: { ...DEFAULT_SETTINGS.ai, ...(current.ai || {}) } };
    // startupLook: "last" reopens the last look; any look id opens that look on every launch.
    if (merged.startupLook !== 'last' && this.lookExists(merged.startupLook)) merged.look = merged.startupLook;
    else if (merged.startupLook !== 'last') merged.startupLook = 'last';
    if (!this.lookExists(merged.look)) merged.look = 'base';
    fs.writeFileSync(sp, JSON.stringify(merged, null, 2) + '\n');
  }

  // 0.1 bound the arrow keys and Enter globally; they now move between panes (see AGENTS.md).
  // Drop those old defaults and add the new built-in shortcuts, keeping anything the user changed.
  migrateKeys() {
    const p = path.join(this.dir, 'keys.json');
    const marker = path.join(this.dataDir, 'migrations.json');
    const done = safeJson(this.readAbs(marker)) || {};
    if (done.keys2) return;
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.writeFileSync(marker, JSON.stringify({ ...done, keys2: true }));
    const keys = safeJson(this.readAbs(p));
    if (!keys) return;
    const old = { arrowdown: 'next', arrowup: 'prev', enter: 'open-original' };
    for (const [k, v] of Object.entries(old)) if (keys[k] === v) delete keys[k];
    for (const [k, v] of Object.entries({ 'shift+f': 'fullscreen', 'shift+g': 'next-font-set', 'shift+h': 'prev-font-set' })) if (!(k in keys)) keys[k] = v;
    fs.writeFileSync(p, JSON.stringify(keys, null, 2) + '\n');
  }

  // ---------- paths ----------
  resolve(rel) {
    const clean = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const full = path.resolve(this.dir, clean);
    if (full !== this.dir && !full.startsWith(this.dir + path.sep)) throw new Error(`Path escapes the config folder: ${rel}`);
    return { full, rel: path.relative(this.dir, full).split(path.sep).join('/') };
  }
  isReadOnly(rel) { return READ_ONLY.some(re => re.test(rel)); }

  // ---------- reading ----------
  settings() { return safeJson(this.readText('settings.json')) || { ...DEFAULT_SETTINGS }; }
  keys() { return safeJson(this.readText('keys.json')) || {}; }
  rules() { return safeJson(this.readText('rules.json')) || []; }
  readText(rel) {
    const { full } = this.resolve(rel);
    return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
  }
  listFiles(sub = '') {
    const { full: root } = this.resolve(sub);
    const out = [];
    const walk = (d) => {
      if (!fs.existsSync(d)) return;
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else out.push({ path: path.relative(this.dir, p).split(path.sep).join('/'), size: fs.statSync(p).size });
      }
    };
    walk(root);
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  // ---------- looks ----------
  lookExists(id) { return !!id && /^[a-z0-9][a-z0-9-]{0,48}$/.test(id) && fs.existsSync(path.join(this.dir, 'looks', id, 'look.json')); }
  listLooks() {
    const dir = path.join(this.dir, 'looks');
    return fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory() && this.lookExists(e.name)).map(e => {
      const meta = safeJson(fs.readFileSync(path.join(dir, e.name, 'look.json'), 'utf8')) || {};
      return { id: e.name, name: meta.name || e.name, description: meta.description || '', created: meta.created || null,
        readOnly: e.name === 'base', mods: this.listFiles(`looks/${e.name}/mods`).filter(f => f.path.endsWith('.js')).map(f => path.basename(f.path)) };
    }).sort((a, b) => (a.id === 'base' ? -1 : b.id === 'base' ? 1 : (b.created || 0) - (a.created || 0)));
  }
  activeLook() { const s = this.settings(); return this.lookExists(s.look) ? s.look : 'base'; }
  lookBundle(id = this.activeLook()) {
    const base = `looks/${id}`;
    const layout = safeJson(this.readText(`${base}/layout.json`)) || safeJson(this.readText('looks/base/layout.json'));
    const mods = this.listFiles(`${base}/mods`).filter(f => f.path.endsWith('.js') && !path.basename(f.path).startsWith('_'));
    const stat = (rel) => { try { return Math.floor(fs.statSync(this.resolve(rel).full).mtimeMs); } catch { return 0; } };
    return {
      id, meta: safeJson(this.readText(`${base}/look.json`)) || { name: id },
      layout, themeUrl: `/cfg/${base}/theme.css?v=${stat(`${base}/theme.css`)}`,
      readerCss: this.readText(`${base}/reader.css`) || '',
      assetBase: `/cfg/${base}/assets/`,
      mods: mods.map(m => ({ name: path.basename(m.path), url: `/cfg/${m.path}?v=${stat(m.path)}` })),
    };
  }
  slugify(name) {
    let s = String(name || 'look').toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 40) || 'look';
    if (s === 'base') s = 'base-copy';
    let id = s; let n = 2;
    while (fs.existsSync(path.join(this.dir, 'looks', id))) id = `${s}-${n++}`;
    return id;
  }
  createLook({ name, from = 'base', description = '' }) {
    if (!this.lookExists(from)) throw new Error(`No look named "${from}"`);
    const id = this.slugify(name);
    const dest = path.join(this.dir, 'looks', id);
    this.snapshot(`create look ${name || id}`, { coalesce: true });
    this.selfWrites++;
    fs.cpSync(path.join(this.dir, 'looks', from), dest, { recursive: true });
    fs.writeFileSync(path.join(dest, 'look.json'), JSON.stringify({ name: name || id, description, created: Date.now(), from }, null, 2) + '\n');
    return id;
  }
  exportLook(id) {
    if (!this.lookExists(id)) throw new Error(`No look named "${id}"`);
    const files = {};
    for (const f of this.listFiles(`looks/${id}`)) {
      const rel = f.path.slice(`looks/${id}/`.length);
      if (rel === 'look.json' || rel.endsWith('.keep')) continue;
      const full = this.resolve(f.path).full;
      files[rel] = /\.(png|jpe?g|webp|gif)$/i.test(rel) ? { base64: fs.readFileSync(full).toString('base64') } : fs.readFileSync(full, 'utf8');
    }
    const meta = safeJson(this.readText(`looks/${id}/look.json`)) || {};
    return { format: 'feedloom-look', version: 1, look: { name: meta.name || id, description: meta.description || '' }, files };
  }
  // Validates every file first; nothing is written unless all files pass.
  importLook(bundle) {
    if (bundle?.format !== 'feedloom-look' || typeof bundle.files !== 'object') throw new Error('Not a .feedloom-look file');
    const entries = Object.entries(bundle.files);
    const tmpId = '__import__';
    for (const [rel, content] of entries) {
      if (!/^(layout\.json|theme\.css|reader\.css|mods\/[\w.-]+\.js|assets\/[\w.-]+\.(svg|css|json|txt|png|jpe?g|webp|gif))$/i.test(rel)) throw new Error(`Unexpected file in look: ${rel}`);
      if (typeof content === 'string') {
        const look = rel === 'layout.json' ? 'layout' : null;
        if (look) validateLayout(parseOrThrow(content));
        else if (rel.endsWith('.js')) checkModuleSyntax(content);
      } else if (!content?.base64) throw new Error(`Bad file entry: ${rel}`);
    }
    if (!entries.some(([r]) => r === 'layout.json')) throw new Error('Look is missing layout.json');
    void tmpId;
    this.snapshot(`import look ${bundle.look?.name || ''}`);
    const id = this.createLook({ name: bundle.look?.name || 'Imported look', from: 'base', description: bundle.look?.description || '' });
    const dir = path.join(this.dir, 'looks', id);
    this.selfWrites++;
    for (const [rel, content] of entries) {
      const full = path.join(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, typeof content === 'string' ? content : Buffer.from(content.base64, 'base64'));
    }
    this.emit('config:changed', { paths: [`looks/${id}`] });
    return { id, mods: entries.filter(([r]) => r.endsWith('.js')).map(([r]) => r) };
  }
  deleteLook(id) {
    if (id === 'base') throw new Error('The Base look cannot be deleted');
    if (!this.lookExists(id)) throw new Error(`No look named "${id}"`);
    this.snapshot(`before deleting look ${id}`);
    fs.rmSync(path.join(this.dir, 'looks', id), { recursive: true, force: true });
    if (this.activeLook() === id || this.settings().look === id) this.updateSettings({ look: 'base' });
  }
  renameLook(id, name) {
    if (id === 'base') throw new Error('The Base look cannot be renamed');
    const p = `looks/${id}/look.json`;
    const meta = safeJson(this.readText(p)) || {};
    this.writeFile(p, JSON.stringify({ ...meta, name }, null, 2) + '\n', { skipSnapshot: true });
  }
  setActiveLook(id) {
    if (!this.lookExists(id)) throw new Error(`No look named "${id}"`);
    if (this.batch) this.snapshot('switch look', { coalesce: true });
    this.updateSettings({ look: id });
  }
  updateSettings(patch) {
    const s = this.settings();
    const next = { ...s, ...patch, ai: { ...s.ai, ...(patch.ai || {}) } };
    this.selfWrites++;
    fs.writeFileSync(this.resolve('settings.json').full, JSON.stringify(next, null, 2) + '\n');
    this.emit('config:changed', { paths: ['settings.json'] });
    return next;
  }

  // ---------- writing (used by the AI tools and the UI) ----------
  validate(rel, content) {
    if (typeof content !== 'string') throw new Error('Content must be a string');
    if (Buffer.byteLength(content) > MAX_FILE) throw new Error(`File too large (max ${MAX_FILE / 1024} KB)`);
    if (rel === 'settings.json') throw new Error('settings.json is managed by the app; use the set_active_look tool to switch looks');
    const look = rel.match(/^looks\/([a-z0-9][a-z0-9-]*)\/(.+)$/);
    if (rel === 'keys.json') {
      const j = parseOrThrow(content);
      if (typeof j !== 'object' || Array.isArray(j)) throw new Error('keys.json must be an object of "key": "action"');
    } else if (rel === 'rules.json') {
      const j = parseOrThrow(content);
      if (!Array.isArray(j)) throw new Error('rules.json must be an array of rules');
      j.forEach((r, i) => { if (!r?.match || !r?.actions) throw new Error(`Rule ${i} needs "match" and "actions"`); });
    } else if (look) {
      const file = look[2];
      if (file === 'layout.json') validateLayout(parseOrThrow(content));
      else if (file === 'look.json') validateLookMeta(parseOrThrow(content));
      else if (file === 'theme.css' || file === 'reader.css') { /* any CSS */ }
      else if (/^mods\/[\w.-]+\.js$/.test(file)) checkModuleSyntax(content);
      else if (/^assets\/[\w.-]+\.(svg|css|json|txt)$/.test(file)) { /* small text assets */ }
      else throw new Error(`Looks can only contain look.json, layout.json, theme.css, reader.css, mods/*.js and assets/*. Images go in assets/ via save_image_asset. Got: ${file}`);
      if (!this.lookExists(look[1]) && file !== 'look.json') throw new Error(`Look "${look[1]}" does not exist yet; create it with create_look first`);
    } else {
      throw new Error(`You can only write keys.json, rules.json, or files inside looks/<look-id>/. Got: ${rel}`);
    }
  }
  writeFile(relIn, content, { skipSnapshot = false } = {}) {
    const { full, rel } = this.resolve(relIn);
    if (this.isReadOnly(rel)) throw new Error(`${rel} is read-only. Create a new look (create_look) and edit that instead.`);
    this.validate(rel, content);
    if (!skipSnapshot) this.snapshot(`edit ${rel}`, { coalesce: true });
    fs.mkdirSync(path.dirname(full), { recursive: true });
    this.selfWrites++;
    fs.writeFileSync(full, content);
    this.emit('config:changed', { paths: [rel] });
    return rel;
  }
  // Binary image assets (from chat attachments). Only images, only inside a non-base look.
  writeAsset(lookId, filename, buffer) {
    if (lookId === 'base') throw new Error('The Base look is read-only; create a new look first');
    if (!this.lookExists(lookId)) throw new Error(`No look named "${lookId}"`);
    if (!/^[\w.-]+\.(png|jpe?g|webp|gif)$/i.test(filename)) throw new Error('Asset name must look like name.png / .jpg / .webp / .gif');
    if (buffer.length > 8 * 1024 * 1024) throw new Error('Image too large (max 8 MB)');
    const rel = `looks/${lookId}/assets/${filename}`;
    const { full } = this.resolve(rel);
    this.snapshot(`add ${rel}`, { coalesce: true });
    fs.mkdirSync(path.dirname(full), { recursive: true });
    this.selfWrites++;
    fs.writeFileSync(full, buffer);
    this.emit('config:changed', { paths: [rel] });
    return rel;
  }
  deleteFile(relIn) {
    const { full, rel } = this.resolve(relIn);
    if (this.isReadOnly(rel)) throw new Error(`${rel} is read-only`);
    if (/^looks\/[^/]+\/(look|layout)\.json$/.test(rel)) throw new Error('look.json and layout.json are required; edit them instead');
    if (!fs.existsSync(full)) throw new Error(`No such file: ${rel}`);
    this.snapshot(`delete ${rel}`, { coalesce: true });
    this.selfWrites++;
    fs.rmSync(full);
    this.emit('config:changed', { paths: [rel] });
    return rel;
  }

  // ---------- history (undo) ----------
  // Snapshots copy everything except the regenerated read-only parts. A "coalesce" snapshot is
  // skipped if one was taken in the last few seconds, so one AI turn = one undo step.
  snapshot(label, { coalesce = false, pinned = false } = {}) {
    let now = Date.now();
    // Inside an AI turn, the first change takes one snapshot labeled with the request; later ones reuse it.
    if (coalesce && this.batch) {
      if (this.batch.taken) return null;
      this.batch.taken = true; label = this.batch.label; coalesce = false;
    }
    if (fs.existsSync(path.join(this.historyDir, String(now)))) now += 1;
    if (coalesce && this.lastSnapshot && now - this.lastSnapshot < (this.coalesceMs ?? 4000)) { this.lastSnapshot = now; return null; }
    this.lastSnapshot = now;
    const id = `${now}`;
    const dest = path.join(this.historyDir, id);
    fs.mkdirSync(dest, { recursive: true });
    for (const f of ['settings.json', 'keys.json', 'rules.json']) {
      const p = path.join(this.dir, f); if (fs.existsSync(p)) fs.cpSync(p, path.join(dest, f));
    }
    const looks = path.join(this.dir, 'looks');
    for (const e of fs.readdirSync(looks, { withFileTypes: true })) {
      if (e.isDirectory() && e.name !== 'base') fs.cpSync(path.join(looks, e.name), path.join(dest, 'looks', e.name), { recursive: true });
    }
    fs.writeFileSync(path.join(dest, 'snapshot.json'), JSON.stringify({ label, time: now, pinned, look: this.activeLook() }));
    this.trimHistory(60);
    return id;
  }
  // Group consecutive writes (an AI turn) under one snapshot by holding the window open.
  // Group the changes of one AI turn into a single undo step. Nothing is recorded if the turn changes nothing.
  beginBatch(label) { this.batch = { label, taken: false }; }
  endBatch() { this.batch = null; this.lastSnapshot = 0; }
  history() {
    if (!fs.existsSync(this.historyDir)) return [];
    return fs.readdirSync(this.historyDir).filter(n => /^\d+$/.test(n)).sort((a, b) => b - a).map(id => {
      const meta = safeJson(this.readAbs(path.join(this.historyDir, id, 'snapshot.json'))) || {};
      return { id, label: meta.label || '', time: Number(id), pinned: !!meta.pinned, look: meta.look || null };
    });
  }
  nameVersion(label) {
    const id = String(Date.now() + 1);
    this.lastSnapshot = 0;
    const made = this.snapshot(label || 'Named version', { pinned: true });
    return made || id;
  }
  readAbs(p) { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } }
  restore(id) {
    const src = path.join(this.historyDir, String(id));
    if (!/^\d+$/.test(String(id)) || !fs.existsSync(src)) throw new Error('No such history entry');
    this.snapshot('before restore');
    this.selfWrites++;
    const looks = path.join(this.dir, 'looks');
    for (const e of fs.readdirSync(looks, { withFileTypes: true })) {
      if (e.isDirectory() && e.name !== 'base') fs.rmSync(path.join(looks, e.name), { recursive: true, force: true });
    }
    if (fs.existsSync(path.join(src, 'looks'))) fs.cpSync(path.join(src, 'looks'), looks, { recursive: true });
    for (const f of ['keys.json', 'rules.json', 'settings.json']) {
      const p = path.join(src, f); if (fs.existsSync(p)) fs.cpSync(p, path.join(this.dir, f));
    }
    const s = this.settings();
    if (!this.lookExists(s.look)) this.updateSettings({ look: 'base' });
    this.emit('config:changed', { paths: ['*'] });
  }
  undo() {
    const h = this.history().find(x => x.label !== 'before restore' && !x.pinned);
    if (!h) throw new Error('Nothing to undo');
    this.restore(h.id);
    // drop the snapshot we just restored plus the "before restore" one so repeated undo keeps walking back
    fs.rmSync(path.join(this.historyDir, h.id), { recursive: true, force: true });
    const br = this.history().find(x => x.label === 'before restore');
    if (br) fs.rmSync(path.join(this.historyDir, br.id), { recursive: true, force: true });
    return h;
  }
  trimHistory(max) {
    const unpinned = this.history().filter(h => !h.pinned);
    for (const h of unpinned.slice(max)) fs.rmSync(path.join(this.historyDir, h.id), { recursive: true, force: true });
  }

  // ---------- hot reload ----------
  watch() {
    try {
      let timer = null; const changed = new Set();
      this.watcher = fs.watch(this.dir, { recursive: true }, (_ev, file) => {
        if (file) changed.add(String(file).split(path.sep).join('/'));
        clearTimeout(timer);
        timer = setTimeout(() => {
          const paths = [...changed]; changed.clear();
          if (this.selfWrites > 0) { this.selfWrites = 0; return; } // our own writes already emitted
          this.emit('config:changed', { paths, external: true });
        }, 200);
      });
    } catch (e) { console.warn('[feedloom] config watching unavailable:', e.message); }
  }
  close() { this.watcher?.close(); }
}

export function validateLayout(j) {
  if (!j || typeof j !== 'object') throw new Error('layout.json must be an object');
  if (!Array.isArray(j.areas) || !j.areas.length || !j.areas.every(r => typeof r === 'string'))
    throw new Error('layout.json needs "areas": an array of strings like ["sidebar list reader"]');
  const grid = j.areas.map(r => r.trim().split(/\s+/));
  const width = grid[0].length;
  if (!grid.every(r => r.length === width)) throw new Error('Every row in "areas" must have the same number of cells');
  for (const name of new Set(grid.flat())) {
    if (name !== '.' && !/^[a-z][a-z0-9-]*$/.test(name)) throw new Error(`Bad area name "${name}" (use lowercase letters, digits, dashes)`);
    if (name === '.') continue;
    // CSS grid areas must be rectangles
    const cells = []; grid.forEach((r, y) => r.forEach((c, x) => { if (c === name) cells.push([x, y]); }));
    const xs = cells.map(c => c[0]); const ys = cells.map(c => c[1]);
    const w = Math.max(...xs) - Math.min(...xs) + 1; const h = Math.max(...ys) - Math.min(...ys) + 1;
    if (w * h !== cells.length) throw new Error(`Area "${name}" must form a rectangle`);
  }
  const missing = CORE_REGIONS.filter(r => !grid.flat().includes(r));
  if (missing.length) throw new Error(`Layouts must keep the core regions: ${CORE_REGIONS.join(', ')}. Missing: ${missing.join(', ')}`);
  if (j.columns != null && typeof j.columns !== 'string') throw new Error('"columns" must be a CSS grid-template-columns string');
  if (j.rows != null && typeof j.rows !== 'string') throw new Error('"rows" must be a CSS grid-template-rows string');
  if (j.columns && j.columns.trim().split(/\s+(?![^(]*\))/).length !== width) throw new Error(`"columns" has a different number of tracks than "areas" has columns (${width})`);
  if (j.rows && j.rows.trim().split(/\s+(?![^(]*\))/).length !== grid.length) throw new Error(`"rows" has a different number of tracks than "areas" has rows (${grid.length})`);
  return true;
}

export function validateLookMeta(j) {
  if (!j || typeof j !== 'object' || !j.name) throw new Error('look.json needs a "name"');
  if (j.brand != null && (typeof j.brand !== 'string' || j.brand.length > 40)) throw new Error('"brand" must be a short string (the app name shown in the sidebar)');
  if (j.fontSets != null) {
    if (!Array.isArray(j.fontSets)) throw new Error('"fontSets" must be an array of { name, ui, reader, display }');
    const font = (v) => v == null || typeof v === 'string' || (Array.isArray(v) && v.every(x => typeof x === 'string'));
    j.fontSets.forEach((f, i) => {
      if (!f?.name) throw new Error(`fontSets[${i}] needs a "name"`);
      for (const k of ['ui', 'reader', 'display']) if (!font(f[k])) throw new Error(`fontSets[${i}].${k} must be a font stack string or an array of font names`);
    });
  }
  return true;
}

function checkModuleSyntax(code) {
  const tmp = path.join(os.tmpdir(), `feedloom-check-${process.pid}-${Date.now()}.mjs`);
  fs.writeFileSync(tmp, code);
  try {
    const r = spawnSync(process.execPath, ['--check', tmp], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 10000 });
    if (r.status !== 0) {
      const msg = (r.stderr || '').split('\n').filter(l => l && !l.includes(tmp)).slice(0, 4).join('\n');
      throw new Error(`Syntax error in mod:\n${msg}`);
    }
    if (!/export\s+default/.test(code)) throw new Error('Mods must `export default function (api) { ... }`');
  } finally { fs.rmSync(tmp, { force: true }); }
}

function safeJson(s) { try { return s == null ? null : JSON.parse(s); } catch { return null; } }
function parseOrThrow(s) { try { return JSON.parse(s); } catch (e) { throw new Error(`Invalid JSON: ${e.message}`); } }
