// Retro pixel font: one key switches the interface and the article to a JRPG-style pixel font.
// Tries DotGothic16, then other Japanese bitmap fonts, then a crisp monospace (fonts must be installed).
// Options (look.json "modOptions": { "retro-font": { ... } }):
//   key        shortcut, default "shift+p"
//   selectors  extra CSS selectors from the look that should switch too, e.g. [".fl-clock-time"]
export default function (api) {
  const FONTS = ['DotGothic16', 'Misaki Gothic', 'PixelMplus12', 'PixelMplus10', 'k8x12', 'Unifont'];
  const STACK = FONTS.map((f) => `"${f}"`).join(', ') + ', "Noto Sans Mono CJK JP", monospace';
  const extra = Array.isArray(api.options.selectors) ? api.options.selectors : [];
  // Panels several looks share (clock, tickers, mood bar) are listed here so no look needs its own copy.
  const targets = [
    '[data-region="sidebar"]', '.fl-list-header', '.fl-reader-toolbar',
    '.fl-item-title', '.fl-item-feed', '.fl-item-meta', '.fl-item-summary',
    '.fl-article-header', '.fl-article-title', '.fl-article-meta', '.fl-search', '.fl-reader-empty',
    '.fl-clock-date', '.fl-clock-time', '.fl-tk-label', '.fl-tk-item', '.fl-mood',
    ...extra,
  ].map((s) => `html.fl-retro ${s}`).join(',\n    ');

  function hasFont(name) {
    const c = document.createElement('canvas').getContext('2d');
    const probe = 'mmmmmmmmmmlli あいうえお 漢字';
    const w = (font) => { c.font = `32px ${font}`; return c.measureText(probe).width; };
    return w(`"${name}", monospace`) !== w('monospace') || w(`"${name}", serif`) !== w('serif');
  }

  // Set on <body> as well so it wins over a font set (which sets the fonts on <html>).
  api.css(`
    html.fl-retro, html.fl-retro body { --fl-retro-font: ${STACK}; --font-reader: ${STACK}; --font-display: ${STACK}; }
    ${targets} {
      font-family: var(--fl-retro-font) !important;
      -webkit-font-smoothing: none;
      font-smooth: never;
      text-rendering: optimizeSpeed;
      letter-spacing: .04em;
    }
  `);

  const root = document.documentElement;
  let on = api.store.get('retro') === true;
  const apply = () => {
    root.classList.toggle('fl-retro', on);
    const a = api.data.selected();
    if (a) api.data.open(a.id); // re-render the article so its text picks up the font
  };
  root.classList.toggle('fl-retro', on);

  api.command({
    id: 'toggle-retro-font',
    title: 'Toggle retro pixel font',
    key: api.options.key || 'shift+p',
    run: () => {
      on = !on;
      api.store.set('retro', on);
      apply();
      if (!on) return api.toast('Retro font off');
      const found = FONTS.filter(hasFont);
      api.toast(found.length ? `Retro font on: ${found[0]}` : 'Retro font on, but no pixel font is installed yet. Install DotGothic16 to see it.');
    },
  });

  return () => root.classList.remove('fl-retro');
}
