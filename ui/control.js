// The control center: AI chat, looks, customize, rules, settings, history.
// It lives in a shadow root with its own palette, so no look can hide or restyle it into uselessness.
import { GET, POST, PATCH, PUT, DEL, download, chatStream, safeMode, cookieMode } from './api.js';
import * as offline from './offline.js';
import { icon, esc, h, timeAgo } from './util.js';

const CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.wrap { --c-bg: #fbfbfa; --c-bg2: #f0f0ee; --c-text: #1c1c1a; --c-muted: #6c6c66; --c-border: #dededa; --c-accent: var(--accent, #2f6fde);
  --c-on-accent: #fff; --c-danger: #c43d3d; font: 13.5px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, Cantarell, sans-serif; color: var(--c-text); }
@media (prefers-color-scheme: dark) { .wrap { --c-bg: #1b1b1a; --c-bg2: #262625; --c-text: #ececE7; --c-muted: #9b9b94; --c-border: #343432; } }
.launcher { position: fixed; right: 16px; bottom: 16px; width: 44px; height: 44px; border-radius: 50%; border: 0; cursor: pointer;
  background: var(--c-accent); color: var(--c-on-accent); box-shadow: 0 6px 22px rgb(0 0 0 / .28); display: grid; place-items: center; transition: transform .15s; }
.launcher:hover { transform: scale(1.06); }
.launcher.hidden { transform: scale(0); }
.drawer { position: fixed; top: 0; right: 0; height: 100vh; width: min(440px, 100vw); background: var(--c-bg); border-left: 1px solid var(--c-border);
  box-shadow: -12px 0 40px rgb(0 0 0 / .18); display: flex; flex-direction: column; transform: translateX(105%); transition: transform .2s ease; }
.drawer.open { transform: none; }
@media (max-width: 760px) {
  .launcher { right: 14px; bottom: calc(14px + env(safe-area-inset-bottom)); width: 40px; height: 40px; }
  :host(:not([data-pane="sidebar"])) .launcher { transform: scale(0); }
  .drawer { width: 100vw; height: 100dvh; padding-top: env(safe-area-inset-top); padding-bottom: env(safe-area-inset-bottom); border-left: 0; }
  .body { -webkit-overflow-scrolling: touch; }
  input, select, textarea { font-size: 16px !important; }
}
.top { display: flex; align-items: center; gap: 2px; padding: 8px; border-bottom: 1px solid var(--c-border); }
.tab { border: 0; background: none; padding: 7px 9px; border-radius: 7px; cursor: pointer; color: var(--c-muted); display: inline-flex; align-items: center; gap: 5px; font: inherit; }
.tab:hover { background: var(--c-bg2); color: var(--c-text); }
.tab.on { background: var(--c-bg2); color: var(--c-text); font-weight: 600; }
.tab .lbl { display: none; } .tab.on .lbl { display: inline; }
.grow { flex: 1; }
.body { flex: 1; min-height: 0; overflow: auto; padding: 14px; }
.body.chat { display: flex; flex-direction: column; padding: 0; }
svg { width: 16px; height: 16px; stroke: currentColor; fill: none; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; flex: none; }
.fl-spin { animation: spin 1s linear infinite; } @keyframes spin { to { transform: rotate(360deg); } }
button.b { border: 1px solid var(--c-border); background: var(--c-bg); color: var(--c-text); border-radius: 7px; padding: 6px 10px; cursor: pointer; font: inherit; display: inline-flex; gap: 6px; align-items: center; }
button.b:hover { background: var(--c-bg2); }
button.b.primary { background: var(--c-accent); color: var(--c-on-accent); border-color: transparent; }
button.b.danger { color: var(--c-danger); }
button.b:disabled { opacity: .5; cursor: default; }
button.icon { border: 0; background: none; padding: 6px; border-radius: 7px; cursor: pointer; color: var(--c-muted); display: inline-flex; }
button.icon:hover { background: var(--c-bg2); color: var(--c-text); }
input, select, textarea { font: inherit; color: var(--c-text); background: var(--c-bg); border: 1px solid var(--c-border); border-radius: 7px; padding: 6px 9px; outline: none; }
input:focus, select:focus, textarea:focus { border-color: var(--c-accent); }
input[type=color] { padding: 0; width: 34px; height: 28px; border-radius: 6px; cursor: pointer; }
label.f { display: grid; gap: 4px; margin: 0 0 12px; color: var(--c-muted); font-size: 12.5px; }
label.f > input, label.f > select, label.f > textarea { color: var(--c-text); font-size: 13.5px; }
.row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.h { font-weight: 650; font-size: 14px; margin: 18px 0 8px; } .h:first-child { margin-top: 0; }
.muted { color: var(--c-muted); } .small { font-size: 12px; }
.card { border: 1px solid var(--c-border); border-radius: 10px; padding: 10px 12px; margin-bottom: 8px; background: var(--c-bg); }
.card.on { border-color: var(--c-accent); box-shadow: 0 0 0 1px var(--c-accent) inset; }
.badge { font-size: 11px; padding: 1px 7px; border-radius: 99px; background: var(--c-bg2); color: var(--c-muted); }
.badge.acc { background: var(--c-accent); color: var(--c-on-accent); }
.note { background: var(--c-bg2); border-radius: 8px; padding: 10px 12px; margin-bottom: 12px; }
.grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 14px; }
.tok { display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--c-muted); }
/* chat */
.msgs { flex: 1; overflow: auto; padding: 14px; display: flex; flex-direction: column; gap: 10px; }
.msg { max-width: 92%; padding: 9px 12px; border-radius: 12px; white-space: pre-wrap; word-wrap: break-word; }
.msg.user { align-self: flex-end; background: var(--c-accent); color: var(--c-on-accent); border-bottom-right-radius: 4px; }
.msg.ai { align-self: flex-start; background: var(--c-bg2); border-bottom-left-radius: 4px; }
.msg.err { align-self: stretch; background: color-mix(in srgb, var(--c-danger) 14%, var(--c-bg)); color: var(--c-text); }
.msg img { max-width: 120px; max-height: 90px; border-radius: 6px; display: inline-block; margin: 0 4px 4px 0; }
.msg code { font-family: ui-monospace, monospace; font-size: 12px; background: rgb(127 127 127 / .18); padding: 0 4px; border-radius: 4px; }
.tool { align-self: flex-start; font-size: 12px; color: var(--c-muted); display: flex; gap: 6px; align-items: center; font-family: ui-monospace, monospace; }
.tool.bad { color: var(--c-danger); }
.composer { border-top: 1px solid var(--c-border); padding: 10px; display: grid; gap: 8px; }
.composer textarea { resize: none; min-height: 44px; max-height: 180px; width: 100%; }
.thumbs { display: flex; gap: 6px; flex-wrap: wrap; } .thumbs:empty { display: none; }
.thumb { position: relative; } .thumb img { width: 54px; height: 54px; object-fit: cover; border-radius: 6px; border: 1px solid var(--c-border); }
.thumb button { position: absolute; top: -6px; right: -6px; width: 18px; height: 18px; border-radius: 50%; border: 0; background: #000a; color: #fff; cursor: pointer; font-size: 11px; line-height: 1; }
.suggest { display: flex; flex-wrap: wrap; gap: 6px; }
.suggest button { border: 1px solid var(--c-border); background: var(--c-bg); border-radius: 99px; padding: 5px 10px; cursor: pointer; font: inherit; font-size: 12.5px; color: var(--c-text); }
.suggest button:hover { border-color: var(--c-accent); }
.drop { outline: 2px dashed var(--c-accent); outline-offset: -8px; }
/* modal */
.modal-bg { position: fixed; inset: 0; background: rgb(0 0 0 / .35); display: grid; place-items: center; }
.modal { background: var(--c-bg); border: 1px solid var(--c-border); border-radius: 12px; width: min(460px, calc(100vw - 32px)); padding: 18px; box-shadow: 0 20px 60px rgb(0 0 0 / .3); max-height: 90vh; overflow: auto; }
.modal h2 { margin: 0 0 14px; font-size: 16px; }
.hist { display: flex; align-items: center; gap: 8px; padding: 7px 0; border-bottom: 1px solid var(--c-border); }
.hist .lbl { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
kbd { font: 11.5px ui-monospace, monospace; background: var(--c-bg2); border: 1px solid var(--c-border); border-radius: 4px; padding: 0 5px; }
`;

const TABS = [['chat', 'sparkle', 'Designer'], ['looks', 'palette', 'Looks'], ['customize', 'sliders', 'Customize'], ['rules', 'filter', 'Rules'], ['history', 'history', 'History'], ['settings', 'gear', 'Settings']];
const SUGGESTIONS = ['Give me 3 different themes to choose from', 'Add a scrolling headline ticker across the top', 'Make it look like a 90s terminal', 'Cozy reading mode with a warm paper background', 'A slow 3D starfield behind everything', 'Mix the bar from one look with another look\'s background'];

export function mountControl(app) {
  const host = document.getElementById('fl-control');
  const root = host.attachShadow({ mode: 'open' });
  const S = app.state;
  let tab = 'chat'; let isOpen = false;
  let chat = { sessionId: newId(), log: [], busy: false, images: [], abort: null, draft: '' };

  root.innerHTML = `<style>${CSS}</style><div class="wrap">
    <button class="launcher" title="Designer &amp; settings (Ctrl+K)">${icon('sparkle')}</button>
    <aside class="drawer" role="dialog" aria-label="Feedloom controls">
      <div class="top">${TABS.map(([id, ic, label]) => `<button class="tab" data-tab="${id}" title="${label}">${icon(ic)}<span class="lbl">${label}</span></button>`).join('')}
        <span class="grow"></span><button class="icon close" title="Close (Esc)">${icon('x')}</button></div>
      <div class="body"></div>
    </aside><div class="modals"></div></div>`;
  const $ = (s) => root.querySelector(s);
  let body = $('.body');
  $('.launcher').onclick = () => (isOpen ? close() : open('ai'));
  $('.close').onclick = close;
  syncAiChrome();
  root.querySelector('.top').addEventListener('click', (e) => { const t = e.target.closest('[data-tab]'); if (t) { tab = t.dataset.tab; render(); } });
  root.addEventListener('keydown', (e) => { if (e.key === 'Escape') { if (root.querySelector('.modal-bg')) closeModal(); else close(); e.stopPropagation(); } });

  function open(what) {
    if (what === 'add-feed') return addFeedModal();
    if (what === 'undo') return undo();
    tab = { ai: 'chat', looks: 'looks', settings: 'settings', customize: 'customize', history: 'history' }[what] || what || 'chat';
    if (tab === 'chat' && !aiOn()) tab = what === 'ai' ? 'settings' : 'looks';
    isOpen = true; $('.drawer').classList.add('open'); $('.launcher').classList.add('hidden');
    render();
    if (tab === 'chat') setTimeout(() => root.querySelector('textarea')?.focus(), 220);
  }
  function close() { isOpen = false; $('.drawer').classList.remove('open'); $('.launcher').classList.remove('hidden'); }
  async function undo() {
    try { const h0 = await POST('/api/history/undo'); app.toast(`Undid: ${h0.label}`); await app.reloadLook(); if (isOpen) render(); }
    catch (e) { app.toast(e.message, { error: true }); }
  }

  function aiOn() { return S.settings.aiEnabled !== false; }
  function syncAiChrome() {
    root.querySelector('[data-tab="chat"]').hidden = !aiOn();
    const l = $('.launcher'); l.innerHTML = icon(aiOn() ? 'sparkle' : 'gear'); l.title = aiOn() ? 'Designer & settings (Ctrl+K)' : 'Settings';
  }
  function render() {
    syncAiChrome();
    if (tab === 'chat' && !aiOn()) tab = 'looks';
    for (const t of root.querySelectorAll('.tab')) t.classList.toggle('on', t.dataset.tab === tab);
    // fresh element per render so listeners from the previous tab never linger
    const fresh = body.cloneNode(false); body.replaceWith(fresh); body = fresh;
    body.className = `body ${tab === 'chat' ? 'chat' : ''}`;
    ({ chat: renderChat, looks: renderLooks, customize: renderCustomize, rules: renderRules, history: renderHistory, settings: renderSettings })[tab]();
  }

  // ============================================================ chat
  function providerLine() {
    const ai = S.settings.ai || {}; const p = S.providers[ai.provider];
    if (!p) return 'No AI provider set';
    const ready = !p.needsKey || p.hasKey;
    return `${p.label} · ${ai.model || p.defaultModel || 'default model'}${ready ? '' : ' · <b>add an API key in Settings</b>'}`;
  }
  function renderChat() {
    const fresh = body.cloneNode(false); body.replaceWith(fresh); body = fresh;
    body.innerHTML =`<div class="msgs"></div>
      <div class="composer">
        <div class="thumbs"></div>
        <textarea rows="2" placeholder="Describe a change… (paste or drop reference images)"></textarea>
        <div class="row"><button class="icon attach" title="Attach reference images">${icon('image')}</button>
          <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden>
          <span class="small muted grow">${providerLine()}</span>
          <button class="icon newchat" title="New conversation">${icon('plus')}</button>
          <button class="b primary send">${chat.busy ? icon('stop') + 'Stop' : icon('send') + 'Send'}</button></div>
      </div>`;
    const msgs = body.querySelector('.msgs'); const ta = body.querySelector('textarea');
    ta.value = chat.draft;
    ta.addEventListener('input', () => { chat.draft = ta.value; ta.style.height = 'auto'; ta.style.height = `${Math.min(ta.scrollHeight, 180)}px`; });
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
    ta.addEventListener('paste', (e) => { const files = [...e.clipboardData.files].filter(f => f.type.startsWith('image/')); if (files.length) { e.preventDefault(); addImages(files); } });
    body.addEventListener('dragover', (e) => { e.preventDefault(); body.classList.add('drop'); });
    body.addEventListener('dragleave', () => body.classList.remove('drop'));
    body.addEventListener('drop', (e) => { e.preventDefault(); body.classList.remove('drop'); addImages([...e.dataTransfer.files].filter(f => f.type.startsWith('image/'))); });
    const file = body.querySelector('input[type=file]');
    body.querySelector('.attach').onclick = () => file.click();
    file.onchange = () => { addImages([...file.files]); file.value = ''; };
    body.querySelector('.send').onclick = () => (chat.busy ? stop() : send());
    body.querySelector('.newchat').onclick = async () => { await POST('/api/ai/reset', { sessionId: chat.sessionId }); chat = { ...chat, sessionId: newId(), log: [], images: [] }; renderChat(); };
    renderThumbs(); renderLog(msgs);
  }
  function renderThumbs() {
    const box = body.querySelector('.thumbs'); if (!box) return;
    box.innerHTML = chat.images.map((im, i) => `<div class="thumb"><img src="data:${im.mediaType};base64,${im.data}" alt=""><button data-i="${i}" title="Remove">×</button></div>`).join('');
    box.onclick = (e) => { const b = e.target.closest('button[data-i]'); if (b) { chat.images.splice(Number(b.dataset.i), 1); renderThumbs(); } };
  }
  function renderLog(msgs = body.querySelector('.msgs')) {
    if (!msgs) return;
    if (!chat.log.length) {
      msgs.innerHTML = `<div class="muted" style="margin:auto 0 0">Tell me how you want Feedloom to look or behave, e.g. a theme, a layout, an animation, a new panel. I only change this app, and every change can be undone.${S.look?.id === 'base' || !S.look ? ' Your first change makes a new look, so Base stays as it is.' : ''}</div>
        <div class="suggest">${SUGGESTIONS.map(s => `<button>${esc(s)}</button>`).join('')}</div>`;
      msgs.querySelector('.suggest').onclick = (e) => { const b = e.target.closest('button'); if (b) { const ta = body.querySelector('textarea'); ta.value = chat.draft = b.textContent; ta.focus(); } };
      return;
    }
    msgs.innerHTML = chat.log.map(m => {
      if (m.kind === 'user') return `<div class="msg user">${m.images.map(src => `<img src="${src}" alt="">`).join('')}${esc(m.text)}</div>`;
      if (m.kind === 'ai') return `<div class="msg ai">${md(m.text)}</div>`;
      if (m.kind === 'err') return `<div class="msg err">${esc(m.text)}</div>`;
      if (m.kind === 'tool') return `<div class="tool${m.ok === false ? ' bad' : ''}" title="${esc(m.detail || '')}">${m.ok == null ? icon('spinner') : m.ok ? icon('check') : icon('x')}${esc(m.label)}</div>`;
      if (m.kind === 'undo') return `<div class="row"><button class="b undo-btn">${icon('undo')} Undo these changes</button></div>`;
      return '';
    }).join('');
    msgs.querySelectorAll('.undo-btn').forEach(b => { b.onclick = () => { b.disabled = true; undo(); }; });
    msgs.scrollTop = msgs.scrollHeight;
  }
  async function addImages(files) {
    for (const f of files.slice(0, 6 - chat.images.length)) {
      if (f.size > 10 * 1024 * 1024) { app.toast(`${f.name} is over 10 MB`, { error: true }); continue; }
      const data = await downscale(f);
      chat.images.push(data);
    }
    renderThumbs();
  }
  async function send() {
    const ta = body.querySelector('textarea');
    const text = ta.value.trim();
    if (!text && !chat.images.length) return;
    const images = chat.images; chat.images = []; chat.draft = ''; ta.value = '';
    chat.log.push({ kind: 'user', text, images: images.map(i => `data:${i.mediaType};base64,${i.data}`) });
    chat.busy = true; chat.abort = new AbortController(); let changed = false;
    renderChat();
    try {
      for await (const ev of chatStream({ sessionId: chat.sessionId, text, images }, chat.abort.signal)) {
        if (ev.type === 'text') chat.log.push({ kind: 'ai', text: ev.text });
        else if (ev.type === 'tool') chat.log.push({ kind: 'tool', name: ev.name, label: toolLabel(ev.name, ev.input), ok: null });
        else if (ev.type === 'tool_result') {
          const t = [...chat.log].reverse().find(m => m.kind === 'tool' && m.name === ev.name && m.ok == null);
          if (t) { t.ok = ev.ok; t.detail = ev.summary; if (!ev.ok) t.label += ` — ${ev.summary.split('\n')[0].slice(0, 90)}`; }
          if (ev.ok && /write_file|delete_file|create_look|set_active_look|save_image_asset/.test(ev.name)) changed = true;
        } else if (ev.type === 'error') chat.log.push({ kind: 'err', text: ev.error });
        else if (ev.type === 'stopped') chat.log.push({ kind: 'err', text: 'Stopped.' });
        renderLog();
      }
    } catch (e) { if (e.name !== 'AbortError') chat.log.push({ kind: 'err', text: e.message }); }
    chat.busy = false; chat.abort = null;
    if (changed) chat.log.push({ kind: 'undo' });
    if (tab === 'chat' && isOpen) renderChat();
  }
  function stop() { chat.abort?.abort(); POST('/api/ai/stop', { sessionId: chat.sessionId }).catch(() => {}); }

  // ============================================================ looks
  async function renderLooks() {
    const looks = S.looks; const active = S.look?.id || 'base'; const startup = S.settings.startupLook || 'last';
    body.innerHTML = `
      <div class="row" style="margin-bottom:12px"><button class="b primary new">${icon('plus')} New look from current</button><button class="b import">${icon('upload')} Import…</button><input type="file" accept=".feedloom-look,application/json" hidden></div>
      <label class="f">Open on launch<select class="startup"><option value="last">The last look I used</option>${looks.map(l => `<option value="${esc(l.id)}"${startup === l.id ? ' selected' : ''}>${esc(l.name)}</option>`).join('')}</select></label>
      ${safeMode ? '<div class="note">Safe mode is on, so the Base look is shown. Press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>S</kbd> to leave.</div>' : ''}
      ${looks.map(l => `<div class="card${l.id === active ? ' on' : ''}" data-id="${esc(l.id)}">
        <div class="row"><b class="grow">${esc(l.name)}</b>${l.id === active ? '<span class="badge acc">active</span>' : ''}${startup === l.id ? '<span class="badge">default</span>' : ''}${l.readOnly ? '<span class="badge">read-only</span>' : ''}</div>
        ${l.description ? `<div class="small muted" style="margin:4px 0">${esc(l.description)}</div>` : ''}
        ${l.extends ? `<div class="small muted" style="margin:4px 0">Builds on ${esc(looks.find(x => x.id === l.extends)?.name || l.extends)}</div>` : ''}
        ${l.mods.length || l.library.length ? `<div class="small muted" style="margin:4px 0">Mods: ${[...l.mods, ...l.library.map(n => `${n} (shared)`)].map(esc).join(', ')}</div>` : ''}
        <div class="row" style="margin-top:8px">
          ${l.id !== active ? '<button class="b use">Use</button>' : ''}
          <button class="icon dup" title="Duplicate">${icon('copy')}</button>
          ${!l.readOnly ? `<button class="icon ren" title="Rename">${icon('doc')}</button>` : ''}
          <button class="icon exp" title="Export as .feedloom-look">${icon('download')}</button>
          <button class="icon def" title="Open this look on launch">${icon('pin')}</button>
          ${!l.readOnly ? `<button class="icon del" title="Delete">${icon('trash')}</button>` : ''}
        </div></div>`).join('')}`;
    body.querySelector('.startup').onchange = async (e) => { await PATCH('/api/settings', { startupLook: e.target.value }); await refreshState(); };
    body.querySelector('.new').onclick = async () => {
      let mode = 'copy';
      if (active !== 'base') {
        mode = await choose('New look', `Start from "${S.look?.meta?.name || active}" as a copy, or as a variation that keeps following it? A variation only stores what you change, and picks up later changes to the original.`, [['extend', 'Variation'], ['copy', 'Copy']]);
        if (!mode) return;
      }
      const name = await prompt('Name the new look', `${S.look?.meta?.name || 'Base'} ${mode === 'extend' ? 'variation' : 'copy'}`); if (!name) return;
      const { id } = await POST('/api/looks', { name, from: active, mode }); await POST(`/api/looks/${id}/activate`); await app.reloadLook(); renderLooks();
    };
    const fi = body.querySelector('input[type=file]');
    body.querySelector('.import').onclick = () => fi.click();
    fi.onchange = async () => {
      const f = fi.files[0]; if (!f) return;
      try {
        const bundle = JSON.parse(await f.text());
        const all = [...(bundle.parents || []), { look: bundle.look, files: bundle.files }];
        const mods = [...all.flatMap(p => Object.keys(p.files || {}).filter(k => k.endsWith('.js')).map(k => k.split('/').pop())), ...Object.keys(bundle.library || {}).map(n => `library/${n}`)];
        if (mods.length && !(await confirm(`"${bundle.look?.name}" includes ${mods.length} mod${mods.length > 1 ? 's' : ''} (code that runs inside Feedloom): ${[...new Set(mods)].join(', ')}. Only import looks from people you trust. Import?`))) return;
        // Looks in the file that have the same id as one of yours (e.g. a newer version of a look you exported)
        const clash = all.map(p => p.look?.id).filter(id => id && S.looks.some(l => l.id === id));
        let replace = false;
        if (clash.length) {
          const pick = await choose('Replace existing looks?', `You already have ${clash.map(id => `"${S.looks.find(l => l.id === id).name}"`).join(', ')}. Replace ${clash.length > 1 ? 'them' : 'it'} with the version${clash.length > 1 ? 's' : ''} in this file? (Undo brings the old one back.)`, [['replace', 'Replace'], ['keep', 'Keep both']]);
          if (!pick) return;
          replace = pick === 'replace';
        }
        const r = await POST('/api/looks/import', { bundle, replace });
        const notes = [r.alreadyHad ? `You already had "${bundle.look?.name}"` : `Imported "${bundle.look?.name}"`];
        if (r.libraryAdded?.length) notes.push(`added library mods: ${r.libraryAdded.join(', ')}`);
        if (r.libraryKept?.length) notes.push(`kept your versions of: ${r.libraryKept.join(', ')}`);
        app.toast(notes.join(' · '), { ms: 6000 }); await refreshState(); renderLooks();
      } catch (e) { app.toast(e.message, { error: true }); }
      fi.value = '';
    };
    body.onclick = async (e) => {
      const card = e.target.closest('.card'); const b = e.target.closest('button'); if (!card || !b) return;
      const id = card.dataset.id; const l = looks.find(x => x.id === id);
      try {
        if (b.classList.contains('use')) { await POST(`/api/looks/${id}/activate`); await app.reloadLook(); }
        if (b.classList.contains('dup')) { const name = await prompt('Name the copy', `${l.name} copy`); if (!name) return; await POST('/api/looks', { name, from: id }); }
        if (b.classList.contains('ren')) { const name = await prompt('Rename look', l.name); if (!name) return; await PATCH(`/api/looks/${id}`, { name }); }
        if (b.classList.contains('exp')) download(`/api/looks/${id}/export`);
        if (b.classList.contains('def')) { await PATCH('/api/settings', { startupLook: id }); app.toast(`"${l.name}" opens on launch`); }
        if (b.classList.contains('del')) { if (!(await confirm(`Delete "${l.name}"? You can bring it back from History.`))) return; await DEL(`/api/looks/${id}`); await app.reloadLook(); }
        await refreshState(); renderLooks();
      } catch (err) { app.toast(err.message, { error: true }); }
    };
  }

  // ============================================================ customize (no AI needed)
  const COLOR_TOKENS = [['--bg', 'Window'], ['--surface', 'Panels'], ['--surface-2', 'Hover / raised'], ['--sidebar-bg', 'Sidebar'], ['--list-bg', 'List'], ['--reader-bg', 'Reader'],
    ['--text', 'Text'], ['--text-muted', 'Muted text'], ['--border', 'Lines'], ['--accent', 'Accent'], ['--accent-text', 'Text on accent'], ['--selection-bg', 'Selected row'], ['--unread', 'Unread dot'], ['--star', 'Star']];
  const FONTS = { 'System sans': 'system-ui, -apple-system, "Segoe UI", Roboto, Cantarell, "Noto Sans", sans-serif', 'Humanist sans': '"Gill Sans", "Gill Sans MT", Calibri, "Noto Sans", sans-serif',
    'Serif': 'Charter, "Bitstream Charter", "Iowan Old Style", Georgia, "Noto Serif", serif', 'Old style': '"Palatino Linotype", Palatino, "Book Antiqua", "URW Palladio L", serif',
    'Monospace': 'ui-monospace, "JetBrains Mono", "Fira Code", "DejaVu Sans Mono", monospace', 'Rounded': 'ui-rounded, "SF Pro Rounded", "Nunito", "Quicksand", system-ui, sans-serif' };
  async function renderCustomize() {
    const id = S.look?.id || 'base';
    if (id === 'base' || safeMode) {
      body.innerHTML = `<div class="note">The Base look is read-only so you can always get back to a clean app. Make a copy to customize it.</div><button class="b primary copy">${icon('copy')} Copy Base and customize</button>`;
      body.querySelector('.copy').onclick = async () => { const { id: nid } = await POST('/api/looks', { name: 'My look', from: 'base' }); await POST(`/api/looks/${nid}/activate`); await app.reloadLook(); renderCustomize(); };
      return;
    }
    const layout = S.look.layout || {};
    const cs = getComputedStyle(document.documentElement);
    const tokenHex = (t) => toHex(t);
    const fontKey = (v) => Object.entries(FONTS).find(([, f]) => f === v.trim())?.[0] || '';
    body.innerHTML = `
      <div class="small muted" style="margin-bottom:12px">Editing <b>${esc(S.look.meta?.name || id)}</b>. Changes apply live and are saved to this look's theme.css and layout.json. AI and hand edits mix freely.</div>
      <div class="h">Colors</div>
      <div class="grid2">${COLOR_TOKENS.map(([t, label]) => `<label class="tok"><input type="color" data-tok="${t}" value="${tokenHex(t)}">${label}</label>`).join('')}</div>
      <div class="h">Type</div>
      <div class="grid2">
        <label class="f">Interface font<select data-font="--font-ui"><option value="">(look's own)</option>${Object.keys(FONTS).map(k => `<option${fontKey(cs.getPropertyValue('--font-ui')) === k ? ' selected' : ''}>${k}</option>`).join('')}</select></label>
        <label class="f">Reading font<select data-font="--font-reader"><option value="">(look's own)</option>${Object.keys(FONTS).map(k => `<option${fontKey(cs.getPropertyValue('--font-reader')) === k ? ' selected' : ''}>${k}</option>`).join('')}</select></label>
        <label class="f">Interface size (px)<input type="number" min="11" max="20" data-px="--font-size" value="${parseFloat(cs.getPropertyValue('--font-size')) || 14}"></label>
        <label class="f">Reading size (px)<input type="number" min="13" max="28" data-px="--reader-font-size" value="${parseFloat(cs.getPropertyValue('--reader-font-size')) || 18}"></label>
        <label class="f">Corner radius (px)<input type="range" min="0" max="20" data-px="--radius" value="${parseFloat(cs.getPropertyValue('--radius')) || 8}"></label>
        <label class="f">Row padding (px)<input type="range" min="4" max="20" data-px="--row-pad" value="${parseFloat(cs.getPropertyValue('--row-pad')) || 10}"></label>
      </div>
      <div class="h">Layout</div>
      <label class="f">Article list style<select class="liststyle">${['compact', 'cards', 'magazine', 'titles'].map(s => `<option${(layout.list?.style || 'compact') === s ? ' selected' : ''}>${s}</option>`).join('')}</select></label>
      <label class="f">Column widths <span class="small">(CSS grid tracks, one per column in: ${esc((layout.areas || []).join(' / '))})</span><input class="cols" value="${esc(layout.columns || '')}"></label>
      <div class="row" style="margin-bottom:12px">
        <label class="tok"><input type="checkbox" class="opt" data-k="list.showImages"${layout.list?.showImages !== false ? ' checked' : ''}> Thumbnails</label>
        <label class="tok"><input type="checkbox" class="opt" data-k="list.showSummary"${layout.list?.showSummary !== false ? ' checked' : ''}> Summaries</label>
        <label class="tok"><input type="checkbox" class="opt" data-k="sidebar.showCounts"${layout.sidebar?.showCounts !== false ? ' checked' : ''}> Unread counts</label>
        <label class="tok"><input type="checkbox" class="opt" data-k="sidebar.showIcons"${layout.sidebar?.showIcons !== false ? ' checked' : ''}> Feed icons</label>
      </div>
      <div class="h">Motion</div>
      <label class="tok"><input type="checkbox" class="motion"${S.settings.reduceMotion ? ' checked' : ''}> Reduce motion (pauses animations and 3D)</label>
      <div class="row" style="margin-top:18px"><button class="b primary save">Save to look</button><button class="b reset">Discard</button><span class="small muted grow" style="text-align:right">or <a href="#" class="openfolder">open the files</a></span></div>`;
    const live = {};
    const setLive = (k, v) => { live[k] = v; document.documentElement.style.setProperty(k, v); };
    body.querySelectorAll('[data-tok]').forEach(i => { i.oninput = () => setLive(i.dataset.tok, i.value); });
    body.querySelectorAll('[data-px]').forEach(i => { i.oninput = () => setLive(i.dataset.px, `${i.value}px`); });
    body.querySelectorAll('[data-font]').forEach(s => { s.onchange = () => { if (s.value) setLive(s.dataset.font, FONTS[s.value]); }; });
    body.querySelector('.motion').onchange = async (e) => { await PATCH('/api/settings', { reduceMotion: e.target.checked }); };
    body.querySelector('.openfolder').onclick = (e) => { e.preventDefault(); openFolder(); };
    const clearLive = () => { for (const k of Object.keys(live)) document.documentElement.style.removeProperty(k); };
    body.querySelector('.reset').onclick = () => { clearLive(); renderCustomize(); };
    body.querySelector('.save').onclick = async () => {
      try {
        const themePath = `looks/${id}/theme.css`;
        const cur = (await GET(`/api/files?path=${encodeURIComponent(themePath)}`)).content || '';
        const prev = parseCustomizeBlock(cur);
        const merged = { ...prev, ...live };
        const block = `/* @part: customize — written by the Customize panel */\n:root {\n${Object.entries(merged).map(([k, v]) => `  ${k}: ${v};`).join('\n')}\n}\n/* @end: customize */`;
        const next = /\/\* @part: customize[\s\S]*?\/\* @end: customize \*\//.test(cur) ? cur.replace(/\/\* @part: customize[\s\S]*?\/\* @end: customize \*\//, block) : `${cur.trimEnd()}\n\n${block}\n`;
        const lay = structuredClone(layout);
        lay.list = { ...(lay.list || {}), style: body.querySelector('.liststyle').value };
        const cols = body.querySelector('.cols').value.trim(); if (cols) lay.columns = cols;
        body.querySelectorAll('.opt').forEach(c => { const [a, b] = c.dataset.k.split('.'); lay[a] = { ...(lay[a] || {}), [b]: c.checked }; });
        if (Object.keys(live).length) await PUT('/api/files', { path: themePath, content: next });
        await PUT('/api/files', { path: `looks/${id}/layout.json`, content: JSON.stringify(lay, null, 2) + '\n' });
        clearLive(); app.toast('Saved'); await app.reloadLook(); renderCustomize();
      } catch (e) { app.toast(e.message, { error: true }); }
    };
  }

  // ============================================================ rules
  async function renderRules() {
    let rules = (await GET('/api/files?path=rules.json')).content;
    try { rules = JSON.parse(rules) || []; } catch { rules = []; }
    const folders = [...new Set(S.feeds.map(f => f.folder).filter(Boolean))];
    const describe = (r) => {
      const m = Object.entries(r.match || {}).map(([k, v]) => `${k} ${k === 'regex' ? 'matches' : k === 'folder' ? 'is' : 'contains'} “${v}”`).join(r.any ? ' or ' : ' and ');
      const a = Object.entries(r.actions || {}).map(([k, v]) => (k === 'tag' ? `tag #${[].concat(v).join(', #')}` : k === 'read' ? 'mark read' : k)).join(', ');
      return `If ${m || '…'} → ${a || '…'}`;
    };
    body.innerHTML = `
      <div class="small muted" style="margin-bottom:12px">Rules run on new articles as they arrive. Tags show up in the sidebar.</div>
      ${rules.map((r, i) => `<div class="card" data-i="${i}"><div class="row"><b class="grow">${esc(r.name || `Rule ${i + 1}`)}</b>
        <label class="tok"><input type="checkbox" class="en"${r.enabled !== false ? ' checked' : ''}> on</label><button class="icon del" title="Delete">${icon('trash')}</button></div>
        <div class="small muted">${esc(describe(r))}</div></div>`).join('') || '<div class="muted" style="margin-bottom:12px">No rules yet.</div>'}
      <div class="h">New rule</div>
      <label class="f">Name<input class="rn" placeholder="e.g. Mute sports"></label>
      <div class="row" style="margin-bottom:10px">If <select class="rk"><option value="text">title or summary</option><option value="title">title</option><option value="feed">feed name</option><option value="folder">folder is</option><option value="author">author</option><option value="regex">regex</option></select>
        <input class="rv grow" placeholder="contains…" list="fl-folders"><datalist id="fl-folders">${folders.map(f => `<option value="${esc(f)}">`).join('')}</datalist></div>
      <div class="row" style="margin-bottom:12px">then <select class="ra"><option value="hide">hide it</option><option value="read">mark read</option><option value="star">star it</option><option value="tag">tag it</option></select>
        <input class="rt grow" placeholder="tag name" hidden></div>
      <button class="b primary add">${icon('plus')} Add rule</button>`;
    const save = async () => { await PUT('/api/files', { path: 'rules.json', content: JSON.stringify(rules, null, 2) + '\n' }); renderRules(); };
    body.querySelector('.ra').onchange = (e) => { body.querySelector('.rt').hidden = e.target.value !== 'tag'; };
    body.querySelector('.add').onclick = async () => {
      const v = body.querySelector('.rv').value.trim(); const action = body.querySelector('.ra').value;
      if (!v) return app.toast('Enter what to match', { error: true });
      if (action === 'tag' && !body.querySelector('.rt').value.trim()) return app.toast('Enter a tag name', { error: true });
      rules.push({ name: body.querySelector('.rn').value.trim() || undefined, enabled: true, match: { [body.querySelector('.rk').value]: v },
        actions: { [action]: action === 'tag' ? body.querySelector('.rt').value.trim() : true } });
      try { await save(); app.toast('Rule added; it applies to new articles'); } catch (e) { rules.pop(); app.toast(e.message, { error: true }); }
    };
    body.querySelectorAll('.card').forEach(c => {
      const i = Number(c.dataset.i);
      c.querySelector('.del').onclick = async () => { rules.splice(i, 1); await save(); };
      c.querySelector('.en').onchange = async (e) => { rules[i].enabled = e.target.checked; await save(); };
    });
  }

  // ============================================================ history
  async function renderHistory() {
    const list = await GET('/api/history');
    body.innerHTML = `
      <div class="row" style="margin-bottom:12px"><button class="b undo">${icon('undo')} Undo last change</button></div>
      <div class="row" style="margin-bottom:16px"><input class="nm grow" placeholder="Name this version, e.g. before going full 3D"><button class="b name">${icon('pin')} Save</button></div>
      <div class="small muted" style="margin-bottom:6px">Each entry is the state <i>before</i> that change. Named versions are never trimmed.</div>
      ${list.map(h0 => `<div class="hist">${h0.pinned ? icon('pin') : ''}<span class="lbl" title="${esc(h0.label)}">${esc(h0.label || 'change')}</span><span class="small muted">${timeAgo(h0.time)}</span><button class="b" data-id="${h0.id}">Restore</button></div>`).join('') || '<div class="muted">No history yet.</div>'}`;
    body.querySelector('.undo').onclick = async () => { await undo(); renderHistory(); };
    body.querySelector('.name').onclick = async () => { const label = body.querySelector('.nm').value.trim() || 'Named version'; await POST('/api/history', { label }); app.toast('Version saved'); renderHistory(); };
    body.querySelectorAll('[data-id]').forEach(b => { b.onclick = async () => { if (!(await confirm('Restore this version? Your current state is saved to history first.'))) return; await POST(`/api/history/${b.dataset.id}/restore`); await app.reloadLook(); renderHistory(); }; });
  }

  // ============================================================ settings
  async function renderSettings() {
    const s = S.settings; const ai = s.ai || {}; const P = S.providers;
    const cfgDir = (await GET('/api/config-dir')).path;
    body.innerHTML = `
      <div class="h">Sync</div>
      <div class="syncbox"></div>
      <div class="h">AI</div>
      <label class="tok" style="margin-bottom:12px"><input type="checkbox" class="aion"${s.aiEnabled !== false ? ' checked' : ''}> Enable AI features <span class="small">(off = no AI calls are ever made; everything else keeps working)</span></label>
      <div class="aiopts"${s.aiEnabled === false ? ' hidden' : ''}>
      <label class="f">Provider<select class="prov">${Object.entries(P).map(([id, p]) => `<option value="${id}"${ai.provider === id ? ' selected' : ''}>${esc(p.label)}</option>`).join('')}</select></label>
      <div class="note small cc-note" hidden></div>
      <label class="f">Model<input class="model" value="${esc(ai.model || '')}" placeholder=""></label>
      <label class="f"><span class="base-lbl">Endpoint URL</span><input class="base" value="${esc(ai.baseUrl || '')}" placeholder=""></label>
      <label class="f key-row">API key <span class="keystate small"></span><input class="key" type="password" autocomplete="off" placeholder="paste to set or replace"></label>
      <div class="row"><button class="b primary saveai">Save AI settings</button></div>
      <p class="small muted">Reference images need a vision-capable model (Claude, GPT-4o/5, Gemini, Qwen-VL, Llava…). In the desktop app the designer can screenshot the Feedloom window to check its work: only this window, with this panel hidden, never your desktop or other apps. Keys are stored on this computer${S.desktop ? ', encrypted with your system keyring' : ''}, never in the config folder.</p></div>
      <div class="h">Reading</div>
      <div class="grid2">
        <label class="f refresh-row"${S.sync?.enabled ? ' hidden' : ''}>Check feeds every (minutes)<input type="number" min="5" class="refresh" value="${s.refreshMinutes || 30}"></label>
        <label class="f">Delete read articles after (days, 0 = never)<input type="number" min="0" class="retention" value="${s.retentionDays ?? 90}"></label>
      </div>
      <label class="tok" style="margin-bottom:12px"><input type="checkbox" class="markread"${s.markReadOnOpen !== false ? ' checked' : ''}> Mark articles read when opened</label>
      <label class="f" style="margin-bottom:12px">Interface language
        <select class="uilang">${[['auto', 'Automatic (system language)'], ['en', 'English'], ['ja', '日本語']].map(([v, l]) => `<option value="${v}"${(s.uiLanguage || 'auto') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      ${cookieMode ? `<div class="h">On this device</div>
      <div class="grid2">
        <label class="f">Unread articles to keep for offline reading<input type="number" min="0" max="1000" step="25" class="off-limit" value="${offline.settings.get().limit}"></label>
        <label class="f">Save images for offline<select class="off-images">${[['starred', 'Starred articles'], ['all', 'All saved articles'], ['off', 'None']].map(([v, l]) => `<option value="${v}"${offline.settings.get().images === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      </div>
      <div class="row" style="margin-bottom:6px"><button class="b off-now">${icon('download')} Save now</button><span class="small muted off-status"></span></div>
      <p class="small muted">Starred articles and the thumbnails of every saved article are always kept. Read and star changes made offline are sent when the server is reachable again.</p>
      <div class="row" style="margin-bottom:12px"><button class="b signout">Sign out of this device</button></div>` : ''}
      <div class="h">Subscriptions</div>
      <div class="row"><button class="b add">${icon('plus')} Add feed</button><button class="b opml-in">${icon('upload')} Import OPML</button><button class="b opml-out">${icon('download')} Export OPML</button><input type="file" accept=".opml,.xml,text/xml" hidden></div>
      <div class="h">Files</div>
      <p class="small muted" style="margin:0 0 8px">Looks, rules and shortcuts are plain files in<br><code>${esc(cfgDir)}</code><br>Edit them in any editor; Feedloom reloads on save. AGENTS.md documents everything.</p>
      <div class="row"><button class="b folder">${icon('folder')} Open config folder</button><button class="b safe">${safeMode ? 'Leave safe mode' : 'Restart in safe mode'}</button></div>
      <div class="h">Keyboard</div>
      <div class="small">${Object.entries(S.keys).map(([k, a]) => `<div class="row" style="justify-content:space-between;padding:2px 0"><span>${esc(a)}</span><kbd>${esc(k)}</kbd></div>`).join('')}
      <div class="row" style="justify-content:space-between;padding:2px 0"><span>safe mode</span><kbd>ctrl+alt+s</kbd></div></div>`;
    const prov = body.querySelector('.prov');
    const sync = async () => {
      const p = P[prov.value];
      const cli = !!p.cli;
      body.querySelector('.model').placeholder = cli ? "Claude Code's default (or sonnet, opus, haiku…)" : (p.defaultModel || 'model name');
      body.querySelector('.base-lbl').textContent = cli ? 'Path to the claude command (leave blank to find it)' : 'Endpoint URL';
      body.querySelector('.base').placeholder = cli ? '~/.local/bin/claude' : p.defaultBaseUrl;
      body.querySelector('.key-row').hidden = cli;
      body.querySelector('.keystate').textContent = p.hasKey ? '(saved)' : p.needsKey ? '(required)' : '(optional)';
      const note = body.querySelector('.cc-note'); note.hidden = !cli;
      if (cli) {
        note.textContent = 'Checking Claude Code…';
        try {
          const st = await GET('/api/ai/claude-code/status');
          note.innerHTML = `${st.loggedIn ? '✓' : '⚠'} ${esc(st.message)}${st.path ? `<br><span class="muted">${esc(st.path)}</span>` : ''}<br><span class="muted">Feedloom runs your own Claude Code with only Feedloom's designer tools (no shell or file access). Usage counts against your Claude plan, and Feedloom never sees your login.</span>`;
        } catch (e) { note.textContent = e.message; }
      }
    };
    prov.onchange = sync; sync();
    body.querySelector('.aion').onchange = async (e) => { await PATCH('/api/settings', { aiEnabled: e.target.checked }); await refreshState(); renderSettings(); syncAiChrome(); };
    body.querySelector('.saveai').onclick = async () => {
      try {
        await PATCH('/api/settings', { ai: { provider: prov.value, model: body.querySelector('.model').value.trim(), baseUrl: body.querySelector('.base').value.trim() } });
        const key = body.querySelector('.key').value.trim();
        if (key) await POST('/api/secrets', { provider: prov.value, apiKey: key });
        await refreshState(); app.toast('AI settings saved'); renderSettings();
      } catch (e) { app.toast(e.message, { error: true }); }
    };
    const num = (sel, k) => { body.querySelector(sel).onchange = async (e) => { await PATCH('/api/settings', { [k]: Number(e.target.value) }); await refreshState(); }; };
    num('.refresh', 'refreshMinutes'); num('.retention', 'retentionDays');
    body.querySelector('.markread').onchange = async (e) => { await PATCH('/api/settings', { markReadOnOpen: e.target.checked }); await refreshState(); };
    body.querySelector('.uilang').onchange = async (e) => { await PATCH('/api/settings', { uiLanguage: e.target.value }); await app.reloadLook(); };
    if (cookieMode) {
      const st = body.querySelector('.off-status');
      const show = async () => {
        const [last, used] = await Promise.all([offline.lastSync().catch(() => 0), offline.storageEstimate()]);
        const n = (await offline.answer('/api/counts').catch(() => null))?.total ?? 0;
        st.textContent = last ? `${n} articles saved ${timeAgo(last)} ago${used ? ` · ${(used / 1048576).toFixed(1)} MB used` : ''}` : 'Nothing saved yet';
      };
      show();
      app.control.offlineStatus = () => { if (st.isConnected) show(); };
      body.querySelector('.off-limit').onchange = (e) => { offline.settings.set({ limit: Math.max(0, Math.min(1000, Number(e.target.value) || 0)) }); };
      body.querySelector('.off-images').onchange = (e) => { offline.settings.set({ images: e.target.value }); };
      body.querySelector('.off-now').onclick = async () => { st.textContent = 'Saving…'; await app.saveForOffline(); show(); };
      body.querySelector('.signout').onclick = async () => { if (await confirm('Sign out of Feedloom on this device? Saved articles stay until you sign in again.')) { await POST('/api/logout'); location.href = '/login'; } };
    }
    body.querySelector('.add').onclick = () => addFeedModal();
    const fi = body.querySelector('input[type=file]');
    body.querySelector('.opml-in').onclick = () => fi.click();
    fi.onchange = async () => { const f = fi.files[0]; if (!f) return; try { const r = await POST('/api/opml', { text: await f.text() }); app.toast(`Found ${r.found} feeds, added ${r.added}. Fetching…`); await app.reloadFeeds(); } catch (e) { app.toast(e.message, { error: true }); } fi.value = ''; };
    body.querySelector('.opml-out').onclick = () => download('/api/opml');
    body.querySelector('.folder').onclick = openFolder;
    body.querySelector('.safe').onclick = () => { location.search = safeMode ? '' : '?safe=1'; };
    renderSync(body.querySelector('.syncbox'));
  }

  // ------------------------------------------------------------ sync (FreshRSS / Google Reader API)
  async function renderSync(box) {
    if (!box) return;
    let st; try { st = await GET('/api/sync'); } catch (e) { box.textContent = e.message; return; }
    S.sync = st;
    const rr = body.querySelector('.refresh-row'); if (rr) rr.hidden = st.enabled;
    if (st.enabled) {
      box.innerHTML = `
        <div class="note small">✓ Syncing with <b>${esc(st.url)}</b> as <b>${esc(st.username)}</b><br>
          ${st.running ? `${icon('spinner')} Syncing now…` : st.lastSync ? (Date.now() - st.lastSync < 60e3 ? 'Last synced just now' : `Last synced ${timeAgo(st.lastSync)} ago`) : 'Not synced yet'}
          ${st.pending ? `<br>${st.pending} change${st.pending > 1 ? 's' : ''} waiting to be sent` : ''}
          ${st.lastError ? `<br><span style="color:var(--c-danger)">⚠ ${esc(st.lastError)}</span>` : ''}
          ${st.localOnly ? `<br>⚠ ${st.localOnly} feed${st.localOnly > 1 ? 's are' : ' is'} only in Feedloom and won't update. Remove ${st.localOnly > 1 ? 'them' : 'it'} or add ${st.localOnly > 1 ? 'them' : 'it'} again.` : ''}
          <br><span class="muted">FreshRSS fetches your feeds and keeps read/starred state; this computer keeps a copy for offline reading. Rules, tags, full text and looks stay local.</span></div>
        <div class="row"><button class="b primary now">${icon('refresh')} Sync now</button>
          <label class="tok">every <select class="every">${[1, 5, 15, 30, 60].map(m => `<option value="${m}"${Number(S.settings.sync?.intervalMin || 5) === m ? ' selected' : ''}>${m} min</option>`).join('')}</select></label>
          <span class="grow"></span><button class="b off">Turn off</button></div>`;
      box.querySelector('.now').onclick = async () => { try { await POST('/api/sync/now'); await app.reloadFeeds(); app.reloadItems({ keepScroll: true }); } catch (e) { app.toast(e.message, { error: true }); } renderSync(box); };
      box.querySelector('.every').onchange = async (e) => { await PATCH('/api/sync', { intervalMin: Number(e.target.value) }); await refreshState(); };
      box.querySelector('.off').onclick = async () => {
        const choice = await choose('Turn off sync?', 'Your feeds and articles stay in Feedloom and it goes back to fetching feeds itself. Nothing is deleted on the server.', [['off', 'Turn off'], ['forget', 'Turn off and forget the login']]);
        if (!choice) return;
        await POST(choice === 'forget' ? '/api/sync/forget' : '/api/sync/disable'); await refreshState(); renderSettings();
      };
      return;
    }
    const cur = S.settings.sync || {};
    box.innerHTML = `
      <p class="small muted" style="margin:0 0 10px">Sync with a <b>FreshRSS</b> server (Miniflux and other Google Reader API servers work too), so read state follows you to other computers and phone apps.</p>
      <label class="f">Server address<input class="surl" placeholder="http://hako:8080 or https://rss.example.com" value="${esc(cur.url || '')}"></label>
      <div class="grid2"><label class="f">Username<input class="suser" autocomplete="off" value="${esc(cur.username || '')}"></label>
      <label class="f">API password ${st.hasPassword ? '<span class="small">(saved)</span>' : ''}<input class="spass" type="password" autocomplete="off" placeholder="${st.hasPassword ? 'leave blank to keep' : ''}"></label></div>
      <p class="small muted" style="margin:-4px 0 10px">In FreshRSS: Administration → Authentication → allow API access, then Profile → set an <i>API password</i> (separate from your login password).</p>
      <div class="row"><button class="b test">Test connection</button><button class="b primary syncon">Turn on sync</button><span class="small muted sres"></span></div>`;
    const vals = () => ({ url: box.querySelector('.surl').value.trim(), username: box.querySelector('.suser').value.trim(), password: box.querySelector('.spass').value });
    const res = box.querySelector('.sres');
    box.querySelector('.test').onclick = async () => {
      res.innerHTML = `${icon('spinner')} Checking…`;
      try { const r = await POST('/api/sync/test', vals()); res.textContent = `✓ Connected — ${r.feeds} feed${r.feeds === 1 ? '' : 's'} on the server`; }
      catch (e) { res.textContent = ''; app.toast(e.message, { error: true, ms: 7000 }); }
    };
    box.querySelector('.syncon').onclick = async () => {
      let localFeeds = 'push';
      if (S.feeds.length) {
        localFeeds = await choose('Your Feedloom feeds', `You have ${S.feeds.length} feed${S.feeds.length > 1 ? 's' : ''} in Feedloom. Feeds FreshRSS already has are linked automatically. What about the rest?`,
          [['push', 'Add them to FreshRSS'], ['drop', "Use FreshRSS's list only (removes the rest here)"]]);
        if (!localFeeds) return;
      }
      res.innerHTML = `${icon('spinner')} Turning on sync and downloading…`;
      try {
        const r = await POST('/api/sync/enable', { ...vals(), localFeeds });
        app.toast(`Sync is on. ${r.added} article${r.added === 1 ? '' : 's'} downloaded${r.pushed ? `, ${r.pushed} feed${r.pushed > 1 ? 's' : ''} added to FreshRSS` : ''}.`);
        if (r.failed?.length) app.toast(`${r.failed.length} feed${r.failed.length > 1 ? 's' : ''} couldn't be added to FreshRSS: ${r.failed.map(f => f.url).join(', ')}`, { error: true, ms: 9000 });
        await refreshState(); await app.reloadFeeds(); app.reloadItems(); renderSettings();
      } catch (e) { res.textContent = ''; app.toast(e.message, { error: true, ms: 7000 }); }
    };
  }
  function choose(title, text, options) {
    return new Promise((resolve) => {
      const m = modal(`<h2>${esc(title)}</h2><p style="margin:0 0 16px">${esc(text)}</p><div class="row" style="justify-content:flex-end;flex-wrap:wrap"><button class="b no">Cancel</button>${options.map(([v, l], i) => `<button class="b${i === 0 ? ' primary' : ''}" data-v="${esc(v)}">${esc(l)}</button>`).join('')}</div>`);
      m.querySelector('.no').onclick = () => { closeModal(); resolve(null); };
      m.querySelectorAll('[data-v]').forEach(b => { b.onclick = () => { closeModal(); resolve(b.dataset.v); }; });
    });
  }
  async function openFolder() { try { await POST('/api/open-config'); } catch (e) { app.toast(e.message, { ms: 7000 }); } }

  // ============================================================ feeds: add & edit
  function addFeedModal() {
    const folders = [...new Set(S.feeds.map(f => f.folder).filter(Boolean))];
    const m = modal(`<h2>Add a feed</h2>
      <label class="f">Feed or website URL<input class="url" placeholder="https://example.com or https://example.com/feed.xml" autofocus></label>
      <label class="f">Folder (optional)<input class="folder" list="fl-folders2"><datalist id="fl-folders2">${folders.map(f => `<option value="${esc(f)}">`).join('')}</datalist></label>
      <div class="choices"></div>
      <div class="row" style="justify-content:flex-end"><button class="b cancel">Cancel</button><button class="b primary go">Add</button></div>`);
    const url = m.querySelector('.url'); setTimeout(() => url.focus(), 30);
    const go = async (target) => {
      const btn = m.querySelector('.go'); btn.disabled = true; btn.innerHTML = `${icon('spinner')} Adding…`;
      try {
        const r = await POST('/api/feeds', { url: target || url.value, folder: m.querySelector('.folder').value.trim() || undefined });
        closeModal();
        app.toast(r.existed ? 'Already subscribed' : `Added ${r.feed.title || r.feed.url} (${r.added} articles)`);
        if (r.alternatives?.length) app.toast(`This site has ${r.alternatives.length} other feed${r.alternatives.length > 1 ? 's' : ''} too. Add them the same way if you want.`);
        await app.reloadFeeds(); app.setView({ view: 'feed', feedId: r.feed.id });
      } catch (e) { btn.disabled = false; btn.textContent = 'Add'; app.toast(e.message, { error: true }); }
    };
    m.querySelector('.go').onclick = () => go();
    m.querySelector('.cancel').onclick = closeModal;
    url.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  }
  function openFeed(id) {
    const f = S.feeds.find(x => x.id === id); if (!f) return;
    const m = modal(`<h2>${esc(f.display_title)}</h2>
      <p class="small muted" style="margin-top:-8px;word-break:break-all">${esc(f.url)}</p>
      ${f.last_error ? `<div class="note small">Last error: ${esc(f.last_error)}</div>` : ''}
      <label class="f">Name<input class="t" value="${esc(f.custom_title || '')}" placeholder="${esc(f.title || '')}"></label>
      <label class="f">Folder<input class="fo" value="${esc(f.folder || '')}"></label>
      ${S.sync?.enabled && f.remote_id ? '<p class="small muted" style="margin:-4px 0 12px">Synced with FreshRSS: name and folder changes apply everywhere.</p>' : `<label class="f">Check every (minutes, blank = default)<input class="iv" type="number" min="5" value="${f.interval_min || ''}"></label>`}
      <label class="tok" style="margin-bottom:14px"><input type="checkbox" class="ft"${f.full_text ? ' checked' : ''}> Always fetch full article text (for feeds that only send summaries)</label>
      <div class="row"><button class="b danger del">${icon('trash')} Unsubscribe</button><span class="grow"></span><button class="b ref">${icon('refresh')} Refresh</button><button class="b primary save">Save</button></div>`);
    m.querySelector('.save').onclick = async () => {
      await api('PATCH', `/api/feeds/${id}`, { custom_title: m.querySelector('.t').value.trim(), folder: m.querySelector('.fo').value.trim(), ...(m.querySelector('.iv') ? { interval_min: m.querySelector('.iv').value ? Number(m.querySelector('.iv').value) : '' } : {}), full_text: m.querySelector('.ft').checked });
      closeModal(); app.reloadFeeds();
    };
    m.querySelector('.ref').onclick = async () => { const r = await POST(`/api/feeds/${id}/refresh`); app.toast(r.error ? `Error: ${r.error}` : `${r.added} new`, { error: !!r.error }); app.reloadFeeds(); };
    m.querySelector('.del').onclick = async () => { if (!(await confirm(`Unsubscribe from ${f.display_title}?${S.sync?.enabled && f.remote_id ? ' It is also removed from FreshRSS.' : ''} Its articles (including starred) are removed.`))) return; await DEL(`/api/feeds/${id}`); closeModal(); app.setView({ view: 'all' }); app.reloadFeeds(); };
  }
  const api = (m, p, b) => (m === 'PATCH' ? PATCH(p, b) : POST(p, b));

  // ============================================================ modal helpers
  function modal(html) {
    closeModal();
    const bg = h('div', { class: 'modal-bg' }); const m = h('div', { class: 'modal', html });
    bg.append(m); root.querySelector('.modals').append(bg);
    bg.addEventListener('mousedown', (e) => { if (e.target === bg) closeModal(); });
    return m;
  }
  function closeModal() { root.querySelector('.modals').replaceChildren(); }
  function prompt(title, value = '') {
    return new Promise((resolve) => {
      const m = modal(`<h2>${esc(title)}</h2><input class="v" style="width:100%" value="${esc(value)}"><div class="row" style="justify-content:flex-end;margin-top:14px"><button class="b no">Cancel</button><button class="b primary ok">OK</button></div>`);
      const i = m.querySelector('.v'); setTimeout(() => { i.focus(); i.select(); }, 20);
      const done = (v) => { closeModal(); resolve(v); };
      m.querySelector('.ok').onclick = () => done(i.value.trim());
      m.querySelector('.no').onclick = () => done(null);
      i.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(i.value.trim()); });
    });
  }
  function confirm(text) {
    return new Promise((resolve) => {
      const m = modal(`<p style="margin:0 0 16px">${esc(text)}</p><div class="row" style="justify-content:flex-end"><button class="b no">Cancel</button><button class="b primary ok">OK</button></div>`);
      m.querySelector('.ok').onclick = () => { closeModal(); resolve(true); };
      m.querySelector('.no').onclick = () => { closeModal(); resolve(false); };
    });
  }
  async function refreshState() { await app.reloadState(); }

  app.control = { open, close, openFeed, syncStatus: (st) => { S.sync = st; if (isOpen && tab === 'settings') renderSync(body.querySelector('.syncbox')); }, refresh: () => { syncAiChrome(); if (isOpen && tab !== 'chat') render(); else if (isOpen) { const sl = body.querySelector('.small.muted.grow'); if (sl) sl.innerHTML = providerLine(); } } };
}

// ---------------------------------------------------------------- helpers
function newId() { return Math.random().toString(36).slice(2) + Date.now().toString(36); }
function toolLabel(name, input = {}) {
  const map = { write_file: `edit ${input.path}`, read_file: `read ${input.path}`, delete_file: `delete ${input.path}`, list_files: `list ${input.dir || 'files'}`,
    create_look: `new look “${input.name}”`, set_active_look: `switch to ${input.id}`, save_image_asset: `save ${input.image} → ${input.look}`, screenshot_app: 'look at the window',
    get_app_errors: 'check for errors', list_looks: 'list looks', list_feeds: 'list feeds', search_articles: `search “${input.query}”`, add_feed: `subscribe ${input.url}` };
  return map[name] || name;
}
function md(s) {
  return esc(s).replace(/```[\w-]*\n?([\s\S]*?)```/g, '<code style="display:block;white-space:pre;overflow:auto;padding:6px">$1</code>')
    .replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
}
function toHex(token) {
  const probe = document.createElement('span'); probe.style.color = `var(${token})`; probe.style.display = 'none';
  document.body.append(probe); const c = getComputedStyle(probe).color; probe.remove();
  const m = c.match(/[\d.]+/g); if (!m) return '#000000';
  return '#' + m.slice(0, 3).map(n => Math.round(Number(n)).toString(16).padStart(2, '0')).join('');
}
function parseCustomizeBlock(css) {
  const m = css.match(/\/\* @part: customize[\s\S]*?:root\s*\{([\s\S]*?)\}[\s\S]*?\/\* @end: customize \*\//);
  const out = {}; if (!m) return out;
  for (const line of m[1].split(';')) { const i = line.indexOf(':'); if (i > 0) { const k = line.slice(0, i).trim(); const v = line.slice(i + 1).trim(); if (k.startsWith('--') && v) out[k] = v; } }
  return out;
}
// Shrink big images before sending them to the model (max 1568px on the long side, as vision APIs prefer).
async function downscale(file) {
  const bmp = await createImageBitmap(file);
  const max = 1568; const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  if (scale === 1 && file.size < 3.5 * 1024 * 1024 && /png|jpeg|webp/.test(file.type)) {
    const data = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(String(fr.result).split(',')[1]); fr.readAsDataURL(file); });
    return { mediaType: file.type, data };
  }
  const c = new OffscreenCanvas(Math.round(bmp.width * scale), Math.round(bmp.height * scale));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.88 });
  const data = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(String(fr.result).split(',')[1]); fr.readAsDataURL(blob); });
  return { mediaType: 'image/jpeg', data };
}
