# Feedloom — notes for Claude sessions

A malleable RSS reader: a fixed core (sidebar, list, reader, control center) plus switchable **looks**
(layout.json, theme.css, reader.css, mods/*.js, assets/) that an AI designer edits through validated tools.
Electron shell on Linux; the same core also runs as a server for the iPhone web app.

## Layout

- `core/` Node side: `server.js` (HTTP + API), `config.js` (looks, history/undo), `db.js` (node:sqlite + FTS5),
  `feeds.js`, `parse.js`, `sync.js` (FreshRSS / Google Reader API), `ai/` (providers, Claude Code MCP bridge).
- `ui/` the browser app (no build step, plain ES modules). `mods.js` is the mod runtime.
- `defaults/config/` shipped config: `AGENTS.md` (the designer's guide — keep it in sync with the mod API),
  `looks/base/` (read-only), `mods/` (the shared mod library), keys.json, rules.json.
- `electron/main.js` desktop shell. `test/` node:test suites.

## Commands

- `npm test` — all tests (`node --test`). Needs Node ≥ 22.5 for node:sqlite.
- `npm run dev` — core server on :5180 with `.devdata/`; set `FEEDLOOM_TOKEN=devtoken` and open `http://127.0.0.1:5180/?token=devtoken`.
- `npm start` — Electron app. `npm run dist` — AppImage in `dist/`.
- `node bin/feedloom-server.js` — server mode for the phone web app (password login, cookie sessions); see docs/server.md.
  UI pieces for it: `ui/offline.js` (IndexedDB copy + queued flags), `ui/sw.js`, `ui/touch.js`, phone CSS in base.css.
- If `node_modules/electron/dist` is missing after install, run `node node_modules/electron/install.js`.

## Conventions

- The owner is Andrew (GitHub `atae`). Commit as you go on `main` unless asked for a branch.
- Keep the core regions un-hideable; looks must never be able to remove sidebar/list/reader or the control center.
- Anything a look's mods keep reimplementing belongs in core or in the shared mod library, not copied per look.
- Never handle Claude credentials; the Claude Code provider runs the user's own `claude` binary.
- Don't commit copyrighted artwork in looks (character art, logos) — keep those looks local.
