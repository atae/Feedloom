// The customization agent: a tool loop whose tools can only touch Feedloom's config folder
// (looks, rules, keys) plus read-only access to feeds/articles.
import fs from 'node:fs';
import path from 'node:path';
import { callModel, PROVIDERS } from './providers.js';
import { runClaudeCode, findClaude, claudeStatus } from './claude-code.js';

const MAX_STEPS = 30;

export class Agent {
  constructor({ config, store, feeds, secrets, capture, clientErrors, dataDir }) {
    Object.assign(this, { config, store, feeds, secrets, capture, clientErrors, dataDir });
    this.endpoint = null; // { url, token } of the core, set once the server listens (used by the Claude Code bridge)
    this.sessions = new Map();
  }

  session(id) {
    if (!this.sessions.has(id)) this.sessions.set(id, { messages: [], images: new Map(), counter: 0, abort: null });
    return this.sessions.get(id);
  }
  reset(id) { this.sessions.delete(id); }
  stop(id) { this.sessions.get(id)?.abort?.abort(); }
  tools() { return TOOLS; }
  claudeStatus() { return claudeStatus(this.config.settings().ai?.baseUrl || ''); }

  providerConfig() {
    const s = this.config.settings().ai || {};
    const provider = s.provider || 'anthropic';
    return { provider, model: s.model, baseUrl: s.baseUrl, apiKey: this.secrets.get(`apiKey:${provider}`) };
  }

  async *chat(sessionId, { text, images = [] }) {
    const sess = this.session(sessionId);
    const content = [];
    const labels = [];
    for (const img of images.slice(0, 6)) {
      const id = `img-${++sess.counter}`;
      sess.images.set(id, img);
      labels.push(id);
      content.push({ type: 'image', mediaType: img.mediaType, data: img.data });
    }
    content.push({ type: 'text', text: (labels.length ? `[Attached: ${labels.join(', ')}]\n` : '') + (text || '(see attached image)') });
    sess.abort = new AbortController();
    const cfg = this.providerConfig();
    if (cfg.provider === 'claude-code') { yield* this.chatClaudeCode(sessionId, sess, content, cfg, text); return; }
    sess.messages.push({ role: 'user', content });
    this.config.beginBatch('AI: ' + String(text || 'image request').slice(0, 60));
    try {
      for (let step = 0; step < MAX_STEPS; step++) {
        let res;
        try {
          res = await callModel(cfg, this.systemPrompt(), sess.messages, TOOLS, { signal: sess.abort.signal });
        } catch (e) {
          if (e.name === 'AbortError') { yield { type: 'stopped' }; return; }
          if (e.vision || (images.length && e.status === 400)) {
            yield { type: 'error', error: `${e.message}\n\nThis model may not accept images. Pick a vision-capable model in Settings → AI, or send text only.` };
          } else yield { type: 'error', error: e.message };
          sess.messages.pop(); // don't keep a turn the model never answered
          return;
        }
        sess.messages.push({ role: 'assistant', content: res.content.length ? res.content : [{ type: 'text', text: '(no reply)' }] });
        for (const b of res.content) if (b.type === 'text' && b.text.trim()) yield { type: 'text', text: b.text };
        const calls = res.content.filter(b => b.type === 'tool_use');
        if (!calls.length || res.stop !== 'tool_use') { yield { type: 'done' }; return; }
        const results = [];
        for (const c of calls) {
          yield { type: 'tool', name: c.name, input: summarizeInput(c.input) };
          let out; let isError = false;
          try { out = await this.runTool(c.name, c.input || {}, sess); }
          catch (e) { out = e.message; isError = true; }
          const blocks = toBlocks(out);
          results.push({ type: 'tool_result', toolUseId: c.id, isError, content: blocks });
          yield { type: 'tool_result', name: c.name, ok: !isError, summary: isError ? String(out).slice(0, 300) : summarizeOutput(c.name, out) };
        }
        sess.messages.push({ role: 'user', content: results });
      }
      yield { type: 'text', text: 'I stopped after many steps. Tell me if you want me to keep going.' };
      yield { type: 'done' };
    } finally {
      this.config.endBatch();
      sess.abort = null;
      trimHistory(sess);
    }
  }

  async *chatClaudeCode(sessionId, sess, content, cfg, text) {
    const bin = findClaude(cfg.baseUrl);
    if (!bin) { yield { type: 'error', error: 'Claude Code isn\'t installed or isn\'t on your PATH. Install it from code.claude.com, run `claude` once to sign in, or set its path in Settings → AI.' }; return; }
    if (!this.endpoint) { yield { type: 'error', error: 'Feedloom core is not ready yet' }; return; }
    // Claude Code keeps its own conversation; the current app state rides along with each message.
    const active = this.config.activeLook();
    const state = `[Feedloom state — active look: ${active}; looks: ${this.config.listLooks().map(l => l.id).join(', ')}]`;
    const withState = content.map((b, i) => (i === content.length - 1 && b.type === 'text' ? { ...b, text: `${state}\n${b.text}` } : b));
    sess.cc ||= {};
    this.config.beginBatch('AI: ' + String(text || 'image request').slice(0, 60));
    try {
      yield* runClaudeCode({ bin, model: cfg.model, system: this.systemPrompt(), content: withState, endpoint: this.endpoint,
        sessionId, state: sess.cc, signal: sess.abort.signal, cwd: path.join(this.dataDir, 'claude-code-workdir') });
    } finally { this.config.endBatch(); sess.abort = null; }
  }

  systemPrompt() {
    const agents = this.config.readText('AGENTS.md') || '';
    const active = this.config.activeLook();
    const looks = this.config.listLooks().map(l => `- ${l.id}${l.id === active ? ' (ACTIVE)' : ''}: "${l.name}"${l.extends ? ` extends ${l.extends}` : ''}${l.description ? ` — ${l.description}` : ''}${l.mods.length ? ` [mods: ${l.mods.join(', ')}]` : ''}${l.library.length ? ` [library: ${l.library.join(', ')}]` : ''}`).join('\n');
    const library = this.config.listLibrary().map(m => `- ${m.name}${m.description ? `: ${m.description}` : ''}`).join('\n') || '(empty)';
    const canSee = !!this.capture;
    return `You are the built-in designer for Feedloom, a desktop RSS reader. The user reshapes the app by talking to you, and you make changes by editing files in its config folder with your tools.

SCOPE: Only help with Feedloom and RSS: its look, layout, themes, animations, mods (features), keyboard shortcuts, filter rules, and the user's feeds/articles. If asked for something unrelated (general coding, essays, other apps), say in one sentence that you only customize Feedloom and suggest an RSS-related angle if there is one.

HOW TO WORK
- The full file reference is AGENTS.md below. Follow it exactly.
- Never edit looks/base (read-only). If the active look is base, call create_look first (from "base" unless the user names another look), then set_active_look to the new id, then edit the new look.
- For a variation of an existing look ("the same but in autumn colors"), create_look with mode "extend": the new look inherits everything and you only write what differs (a theme.css with just the changed @parts, extra mods, "disableMods" in look.json).
- Before writing a mod, check the shared library below and the built-in features in AGENTS.md. Don't re-create keyboard navigation, panel resizing, fullscreen, label translation, font switching or the app name: those are built in. A mod that several looks could use belongs in library/<name>.js, used through look.json "library".
- For "make me a few options/themes": create one look per option with distinct names, and tell the user they can switch in the look picker.
- For mixing ("bar from look A, backgrounds from look B"): read both looks' files, then create a new look and combine the labeled parts. Theme CSS is organized into /* @part: name */ sections and each mod is one feature, which makes this possible.
- Read a file before you overwrite it. Keep edits focused. Keep the core regions (sidebar, list, reader) in every layout; the app enforces this.
- After writing a mod or layout, call get_app_errors to check it loaded.${canSee ? '\n- For visual work, call screenshot_app after your changes and compare against what the user asked for or any reference images; fix obvious problems before finishing.' : ''}
- Tools are the only way to change Feedloom. There is no shell or direct file access.
- Attached images are referenced as img-1, img-2… You can see them directly. To use one in a look (background, texture), save it with save_image_asset and reference it from theme.css as url("assets/<file>").
- Reply briefly in plain language: what you changed and how to switch/undo (the user has an Undo button). No code dumps unless asked.

CURRENT STATE
Active look: ${active}
Looks:
${looks}
Shared library (library/<name>.js):
${library}

===== AGENTS.md =====
${agents}`;
  }

  async runTool(name, input, sess) {
    const c = this.config;
    switch (name) {
      case 'list_files': return c.listFiles(input.dir || '').map(f => `${f.path} (${f.size} B)`).join('\n') || '(empty)';
      case 'read_file': {
        const { rel } = c.resolve(input.path);
        if (/\.(png|jpe?g|webp|gif)$/i.test(rel)) {
          const buf = fs.readFileSync(c.resolve(rel).full);
          return [{ type: 'text', text: rel }, { type: 'image', mediaType: mimeOf(rel), data: buf.toString('base64') }];
        }
        const t = c.readText(rel);
        if (t == null) throw new Error(`No such file: ${rel}`);
        return t;
      }
      case 'write_file': return `Wrote ${c.writeFile(input.path, String(input.content ?? ''))}. The app reloaded it.`;
      case 'delete_file': return `Deleted ${c.deleteFile(input.path)}`;
      case 'list_looks': return JSON.stringify(c.listLooks(), null, 1);
      case 'create_look': {
        const mode = input.mode === 'extend' ? 'extend' : 'copy';
        const id = c.createLook({ name: input.name, from: input.from || 'base', description: input.description || '', mode });
        return mode === 'extend'
          ? `Created look "${id}" extending ${input.from || 'base'}. It inherits everything; write only what should differ under looks/${id}/. Call set_active_look to show it.`
          : `Created look "${id}" (copy of ${input.from || 'base'}). Files are under looks/${id}/. Call set_active_look to show it.`;
      }
      case 'list_library': return JSON.stringify(c.listLibrary(), null, 1);
      case 'set_active_look': c.setActiveLook(input.id); return `Active look is now ${input.id}`;
      case 'save_image_asset': {
        const img = sess.images.get(input.image);
        if (!img) throw new Error(`No attached image "${input.image}". Available: ${[...sess.images.keys()].join(', ') || 'none'}`);
        const ext = ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' })[img.mediaType] || 'png';
        const file = String(input.filename || `image-${Date.now()}`).replace(/\.[a-z]+$/i, '') + '.' + ext;
        const rel = c.writeAsset(input.look, file, Buffer.from(img.data, 'base64'));
        return `Saved ${rel}. Reference it from that look's theme.css as url("assets/${file}").`;
      }
      case 'screenshot_app': {
        if (!this.capture) throw new Error('Screenshots are only available in the desktop app');
        await new Promise(r => setTimeout(r, Math.min(Number(input.wait_ms) || 1200, 5000)));
        const png = await this.capture();
        return [{ type: 'text', text: 'Current Feedloom window:' }, { type: 'image', mediaType: 'image/png', data: png.toString('base64') }];
      }
      case 'get_app_errors': {
        const errs = this.clientErrors.splice(0);
        return errs.length ? errs.map(e => `[${new Date(e.time).toLocaleTimeString()}] ${e.source}: ${e.message}`).join('\n') : 'No errors reported since last check.';
      }
      case 'list_feeds': return this.store.listFeeds().map(f => `#${f.id} ${f.display_title} — ${f.url}${f.folder ? ` [${f.folder}]` : ''} unread:${f.unread}${f.last_error ? ` ERROR: ${f.last_error}` : ''}`).join('\n') || '(no feeds yet)';
      case 'search_articles': {
        const rows = this.store.listItems({ q: input.query, view: input.unread_only ? 'unread' : 'all', limit: Math.min(input.limit || 20, 50) });
        return rows.map(r => `#${r.id} [${r.feed_title}] ${r.title} (${new Date(r.published).toISOString().slice(0, 10)})${r.tags ? ` tags:${r.tags}` : ''}`).join('\n') || 'No matches.';
      }
      case 'add_feed': {
        const r = await this.feeds.subscribe(input.url, { folder: input.folder });
        return r.existed ? `Already subscribed: ${r.feed.title || r.feed.url}` : `Subscribed to ${r.feed.title || r.feed.url} (${r.added} articles).`;
      }
      default: throw new Error(`Unknown tool ${name}`);
    }
  }
}

const TOOLS = [
  { name: 'list_files', description: 'List files in the Feedloom config folder (or a subfolder like "looks/my-look").', schema: { type: 'object', properties: { dir: { type: 'string' } } } },
  { name: 'read_file', description: 'Read a config file by path relative to the config folder, e.g. "looks/neon/theme.css". Image assets are returned as images.', schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
  { name: 'write_file', description: 'Create or replace a text file. Allowed: keys.json, rules.json, library/<name>.js (shared mods), looks/<id>/{look.json,layout.json,theme.css,reader.css,mods/*.js,assets/*.svg|css|json|txt}. Validated before saving; errors explain what to fix. The app hot-reloads after each write.', schema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } },
  { name: 'delete_file', description: 'Delete a file in a look (e.g. a mod) or an asset.', schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
  { name: 'list_looks', description: 'List saved looks with their mods.', schema: { type: 'object', properties: {} } },
  { name: 'create_look', description: 'Create a new look from an existing one (default "base"). mode "copy" (default) duplicates its files; mode "extend" makes a look that inherits from it and only stores what differs. Returns the new look id.', schema: { type: 'object', properties: { name: { type: 'string' }, from: { type: 'string' }, description: { type: 'string' }, mode: { type: 'string', enum: ['copy', 'extend'] } }, required: ['name'] } },
  { name: 'list_library', description: 'List the shared mods in library/ with which looks use them.', schema: { type: 'object', properties: {} } },
  { name: 'set_active_look', description: 'Switch the app to a look id.', schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  { name: 'save_image_asset', description: 'Save an image the user attached (img-1, img-2…) into a look\'s assets folder.', schema: { type: 'object', properties: { image: { type: 'string' }, look: { type: 'string' }, filename: { type: 'string', description: 'base name, extension is added' } }, required: ['image', 'look'] } },
  { name: 'screenshot_app', description: 'Take a screenshot of the Feedloom window to check how your changes look. The chat/settings panel is hidden in screenshots.', schema: { type: 'object', properties: { wait_ms: { type: 'number', description: 'wait before capturing so reloads/animations settle (default 1200)' } } } },
  { name: 'get_app_errors', description: 'Get errors the UI reported while loading mods, themes or layouts since the last check.', schema: { type: 'object', properties: {} } },
  { name: 'list_feeds', description: 'List the user\'s subscribed feeds (read-only).', schema: { type: 'object', properties: {} } },
  { name: 'search_articles', description: 'Full-text search the user\'s articles (read-only).', schema: { type: 'object', properties: { query: { type: 'string' }, unread_only: { type: 'boolean' }, limit: { type: 'number' } }, required: ['query'] } },
  { name: 'add_feed', description: 'Subscribe to a feed or website URL when the user asks.', schema: { type: 'object', properties: { url: { type: 'string' }, folder: { type: 'string' } }, required: ['url'] } },
];

function toBlocks(out) {
  if (Array.isArray(out)) return out;
  return [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out) }];
}
function summarizeInput(input = {}) {
  const o = {};
  for (const [k, v] of Object.entries(input)) o[k] = typeof v === 'string' && v.length > 80 ? `${v.slice(0, 77)}… (${v.length} chars)` : v;
  return o;
}
function summarizeOutput(name, out) {
  if (Array.isArray(out)) return name === 'screenshot_app' ? 'captured window' : 'ok';
  const s = String(out);
  return s.length > 200 ? s.slice(0, 197) + '…' : s;
}
function mimeOf(p) { return ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' })[path.extname(p).toLowerCase()] || 'application/octet-stream'; }

// Keep conversations bounded: drop old screenshots' pixels, then old turns.
function trimHistory(sess) {
  let imgs = 0;
  for (let i = sess.messages.length - 1; i >= 0; i--) {
    for (const b of sess.messages[i].content) {
      const inner = b.type === 'tool_result' ? b.content : [b];
      for (let j = 0; j < inner.length; j++) {
        if (inner[j].type === 'image' && ++imgs > 6) inner[j] = { type: 'text', text: '(older image removed to save space)' };
      }
    }
  }
  while (sess.messages.length > 60) {
    sess.messages.shift();
    // never start on a dangling tool_result
    while (sess.messages.length && sess.messages[0].content.some(b => b.type === 'tool_result')) sess.messages.shift();
    while (sess.messages.length && sess.messages[0].role !== 'user') sess.messages.shift();
  }
}

export { PROVIDERS };
