# Feedloom

A malleable RSS reader you reshape by asking. It starts plain; an AI designer (Claude Code, an API model,
or a local OpenAI-compatible model) turns it into whatever you describe — themes, layouts, panels,
animations — while the feed list, article list and reader always stay on screen.

- Desktop app for Linux (AppImage), plus a server mode you can use from a phone as an installable web app.
- Feeds: RSS, Atom, JSON Feed, OPML, filter rules, full-text extraction, FreshRSS sync.
- Looks: switchable designs made of plain files, with undo and named versions. Looks can build on other looks
  and share mods from a common library.
- AI is optional and can be switched off entirely.

## Run

```sh
npm install
npm start          # desktop app
npm run dist       # build dist/Feedloom-<version>.AppImage
npm test
```

Server mode (for the phone app) is described in [docs/server.md](docs/server.md).

## License

MIT
