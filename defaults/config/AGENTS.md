# Feedloom config — guide for AI agents

Feedloom is a desktop RSS reader whose look and extra features live in this folder as plain files.
The app hot-reloads whenever a file here changes. This file is regenerated on every launch; don't edit it.

## Folder map

```
AGENTS.md          this guide (read-only)
settings.json      managed by the app (active look, refresh, AI settings) — don't write it
keys.json          keyboard shortcuts: { "key": "action" }
rules.json         filter rules applied to newly fetched articles
looks/
  base/            the plain default look — READ-ONLY, never edit
  <look-id>/
    look.json      { "name": "Neon Night", "description": "...", "created": 1700000000000 }
    layout.json    where panels go (CSS grid)
    theme.css      colors, fonts, spacing, animation for the app chrome
    reader.css     optional extra CSS injected into the article body
    mods/*.js      features, one file per feature (files starting with "_" are disabled)
    assets/        images/svg used by theme.css or mods
```

A **look** is a complete, switchable design. To change anything visual, edit a look that is not `base`.
To start a new design, create a look (copy of base or of another look) and switch to it.

## Core regions (always on screen)

`sidebar` (inbox/views, folders, feeds), `list` (articles), `reader` (the open article).
Every layout must include all three. You may move, resize and restyle them, and decorate their contents,
but never hide or remove them. The app rejects layouts without them and force-shows any region a theme
or mod hides. The AI/settings controls (bottom-right launcher and its drawer) are outside your reach on purpose,
so the user can always undo.

## layout.json

```json
{
  "areas": ["sidebar list reader"],
  "columns": "260px 380px 1fr",
  "rows": "1fr",
  "gap": "0px",
  "list":   { "style": "compact", "showImages": true, "showSummary": true, "showFeed": true },
  "reader": { "maxWidth": "720px" },
  "sidebar": { "showCounts": true, "showIcons": true }
}
```

- `areas` is a CSS `grid-template-areas` as an array of rows. Every row has the same number of cells.
  Each named area must form a rectangle. Use `.` for empty cells.
- Extra area names (e.g. `ticker`, `stats`, `nowplaying`) are panels that a mod registers with `api.registerPanel(name, ...)`.
- `columns`/`rows` must have as many tracks as `areas` has columns/rows (`minmax()`/`repeat()` are fine).
- `list.style`: `compact` (rows), `cards` (grid of cards with images), `magazine` (large image + text), `titles` (dense, titles only).

Example with a top ticker and a bottom stats bar:
```json
{ "areas": ["ticker ticker ticker", "sidebar list reader", "sidebar stats stats"],
  "columns": "240px 360px 1fr", "rows": "36px 1fr 28px" }
```

## theme.css

Plain CSS for the whole window (not the article body; that's reader.css). Start by overriding tokens,
then style the stable selectors below. **Organize the file into labeled parts** so looks can be mixed later:

```css
/* @part: tokens */
:root { --bg: #0b0d12; --accent: #7cf; }
/* @part: background */
#app { background: radial-gradient(...); }
/* @part: sidebar */
/* @part: bar */          /* list header / toolbars */
/* @part: list */
/* @part: reader */
/* @part: animations */
```

When asked to combine looks ("the bar from A with the background from B"), read both theme.css files and
copy the matching `@part` sections (and the related mods) into a new look.

### Tokens (set on :root)

| token | meaning |
|---|---|
| `--bg` `--surface` `--surface-2` | window background, panel background, raised/hover background |
| `--sidebar-bg` `--list-bg` `--reader-bg` | per-region backgrounds (default to the above) |
| `--text` `--text-muted` `--border` | text, secondary text, hairlines |
| `--accent` `--accent-text` | highlight color and text drawn on top of it |
| `--selection-bg` | selected article row |
| `--unread` `--star` `--danger` | unread dot, star, errors |
| `--font-ui` `--font-reader` `--font-mono` | font stacks (system fonts or fonts in assets/) |
| `--font-size` `--reader-font-size` `--line-height` | base sizes |
| `--radius` `--gap` `--row-pad` | corner radius, spacing, padding of list rows |
| `--shadow` | shadow for raised elements |
| `--speed` | base transition duration (e.g. 160ms) |

### Stable selectors

```
#app                                 the grid (data-look="<id>", data-list-style="compact|cards|magazine|titles")
[data-region="sidebar"]              .fl-brand .fl-views .fl-nav-item[data-view] .fl-folder .fl-folder-head
                                     .fl-feed .fl-feed-icon .fl-feed-title .fl-count .is-active .has-error .fl-sidebar-actions
[data-region="list"]                 .fl-list-header .fl-list-title .fl-search .fl-list-actions .fl-btn
                                     .fl-items .fl-item (.is-unread .is-starred .is-selected .has-media)
                                     .fl-item-thumb .fl-item-feed .fl-item-title .fl-item-summary .fl-item-meta .fl-item-tags
[data-region="reader"]               .fl-reader-toolbar .fl-article .fl-article-header .fl-article-title .fl-article-meta
                                     .fl-article[data-kind] .fl-media[data-kind] (player/hero image) .fl-cover .fl-hero
                                     .fl-body-slot .fl-article-body (iframe) .fl-reader-empty
[data-region="<panel>"]              .fl-panel — panels from mods
#fl-layer-back / #fl-layer-front     full-window layers behind / above the grid (front ignores the mouse)
```

Animations: use CSS (`@keyframes`, transitions). Respect `@media (prefers-reduced-motion: reduce)`
and the `.reduce-motion` class on `<html>` (set when the user turns motion off).
Assets: `url("assets/bg.png")` resolves relative to the look folder.

## reader.css

Injected into the article iframe after the base reader styles. The article markup is plain HTML inside
`<article class="fl-body">`. Tokens from the app (`--text`, `--accent`, `--reader-bg`, `--font-reader`,
`--reader-font-size`, `--line-height`) are available. Example: drop caps, image treatment, link style.

## mods/*.js

A mod is an ES module that exports a default function. It runs in the app window with full DOM, CSS,
Canvas, WebGL and Web Audio. Return a cleanup function or use the api helpers (they clean up automatically
when the look reloads).

```js
export default function (api) {
  api.css(`.fl-item.is-unread .fl-item-title { text-shadow: 0 0 8px var(--accent); }`);

  api.registerPanel('ticker', {
    mount(el) {
      const track = api.el('div', { class: 'tick' });
      el.append(track);
      const render = () => {
        track.textContent = api.data.items().filter(i => !i.read).slice(0, 20).map(i => i.title).join('   •   ');
      };
      render();
      api.on('items', render);
    },
  });
}
```

### api reference

| member | what it does |
|---|---|
| `api.version` | mod API version (currently `1`). Existing members never change meaning within a major version |
| `api.look` | `{ id, name }` of the running look |
| `api.registerPanel(name, { mount(el), unmount?() })` | fill a layout area named `name` |
| `api.layer('back' \| 'front', { mount(el), unmount?() })` | full-window layer behind the panels or above them (front ignores the mouse) — for backgrounds, particles, 3D scenes |
| `api.on(event, fn)` → `off()` | events: `items` (list loaded, arg: items), `select` (article opened, arg: article), `feeds` (arg: feeds), `counts`, `refresh` (fetch finished), `view` (view changed) |
| `api.decorate('item' \| 'feed' \| 'article', fn)` | called with `(element, data)` whenever a list row, a sidebar feed or the article header renders — add badges, classes, buttons |
| `api.renderer(kind, fn)` | override how one kind of article media renders in the reader. kinds: `body` (article text; default is a sandboxed iframe), `audio` (podcasts), `video`, `youtube`, `image` (image posts). `fn(el, article, { renderDefault })` fills `el`; call `renderDefault()` to keep the default and decorate around it. If your renderer throws, the default is used. Untrusted article HTML must never be inserted into the main page with innerHTML — render it inside an iframe like the default does, or use `renderDefault()` |
| `api.command({ id, title, run, key? })` | adds a command (also bindable in keys.json as `"command:<id>"`) |
| `api.css(text)` | add a stylesheet (removed on reload) |
| `api.data` | `items()`, `feeds()`, `selected()`, `counts()`, `view()`, `open(id)`, `markRead(id, bool)`, `star(id, bool)`, `refresh()`, `setView({ view, feedId, folder, tag })`, `search(text)` |
| `api.raf(fn)` → `stop()` | animation loop `fn(dtSeconds, timeSeconds)`; pauses when the window is hidden and when the user turns motion off |
| `api.lib('three')` / `api.lib('three/addons/controls/OrbitControls.js')` | three.js bundled with the app (works offline). `import * as THREE from 'three'` also works |
| `api.asset('file.png')` | URL of a file in this look's assets/ |
| `api.store.get(key)` / `api.store.set(key, value)` | small per-look storage |
| `api.toast(message)` | short notification |
| `api.el(tag, attrs, ...children)` | tiny DOM helper |
| `api.reduceMotion` | true if the user wants less motion |

Rules for mods: one feature per file with a descriptive name (`ticker.js`, `starfield.js`, `unread-glow.js`).
Don't remove or hide core regions, don't block pointer events on them, and don't make network requests
except to the user's own feeds through `api.data`. Keep heavy effects (3D, particles) in a layer and
use `api.raf` so they pause properly. After writing a mod, check `get_app_errors`.

## keys.json

`{ "j": "next", "k": "prev", "o": "open-original", "s": "star", "m": "toggle-read", "r": "refresh", "/": "search",
   "shift+a": "mark-all-read", "f": "full-text", "1": "view:all", "2": "view:unread", "3": "view:starred",
   "ctrl+k": "ai", "ctrl+z": "undo", "t": "command:toggle-ticker" }`

Built-in actions: next, prev, open-original, star, toggle-read, refresh, search, mark-all-read, full-text,
next-feed, prev-feed, view:all, view:unread, view:starred, view:today, view:podcasts, play-pause, ai,
settings, undo, looks. Mod commands are `command:<id>`.

## rules.json

Applied to new articles as they arrive.

```json
[
  { "name": "Mute crypto", "match": { "text": "crypto" }, "actions": { "hide": true } },
  { "name": "Star Rust posts", "match": { "title": "rust", "folder": "Tech" }, "actions": { "star": true, "tag": "rust" } },
  { "name": "Deals", "match": { "regex": "\\b(sale|% off)\\b" }, "any": false, "actions": { "read": true, "tag": "deals" } }
]
```

match keys: `feed` (title/url contains), `folder`, `title`, `text` (title or summary), `author`, `regex`.
All must match unless `"any": true`. actions: `read`, `star`, `hide`, `tag` (string or array).
Tags show up in the sidebar as views.
