import { XMLParser } from 'fast-xml-parser';
import { escapeHtml } from './parse.js';

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', isArray: n => n === 'outline' });

/** Returns [{ url, title, folder }] */
export function parseOpml(text) {
  const doc = parser.parse(text);
  const body = doc?.opml?.body;
  if (!body) throw new Error('Not an OPML file');
  const out = [];
  const walk = (nodes, folder) => {
    for (const n of nodes || []) {
      const url = n['@xmlUrl'] || n['@xmlurl'];
      const title = n['@title'] || n['@text'] || '';
      if (url) out.push({ url, title, folder: folder || null });
      if (n.outline) walk(n.outline, url ? folder : (title || folder));
    }
  };
  walk(body.outline, null);
  return out;
}

export function buildOpml(feeds) {
  const byFolder = new Map();
  for (const f of feeds) {
    const k = f.folder || '';
    if (!byFolder.has(k)) byFolder.set(k, []);
    byFolder.get(k).push(f);
  }
  const line = (f, pad) => `${pad}<outline type="rss" text="${escapeHtml(f.display_title || f.title || f.url)}" title="${escapeHtml(f.display_title || f.title || f.url)}" xmlUrl="${escapeHtml(f.url)}"${f.site_url ? ` htmlUrl="${escapeHtml(f.site_url)}"` : ''}/>`;
  const parts = [];
  for (const [folder, list] of byFolder) {
    if (!folder) parts.push(...list.map(f => line(f, '    ')));
    else parts.push(`    <outline text="${escapeHtml(folder)}" title="${escapeHtml(folder)}">`, ...list.map(f => line(f, '      ')), '    </outline>');
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head><title>Feedloom subscriptions</title><dateCreated>${new Date().toUTCString()}</dateCreated></head>
  <body>
${parts.join('\n')}
  </body>
</opml>
`;
}
