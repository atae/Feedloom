// Normalizes RSS 0.9x/2.0, RSS 1.0 (RDF), Atom and JSON Feed into one shape.
import { XMLParser } from 'fast-xml-parser';
import { parseHTML } from 'linkedom';
import crypto from 'node:crypto';

const ARRAYS = new Set(['item', 'entry', 'link', 'category', 'enclosure', 'media:content', 'media:thumbnail', 'author']);
const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  textNodeName: '#text',
  processEntities: true,
  htmlEntities: true,
  trimValues: true,
  parseTagValue: false,
  isArray: (name) => ARRAYS.has(name),
});

export function detectKind(body, contentType = '') {
  const head = body.slice(0, 2000).trimStart();
  if (contentType.includes('json') || head.startsWith('{')) return 'json';
  if (/<(rss|feed|rdf:RDF)[\s>]/i.test(head) || /<(rss|feed|rdf:RDF)[\s>]/i.test(body.slice(0, 20000))) return 'xml';
  if (/<html|<!doctype html/i.test(head)) return 'html';
  return contentType.includes('html') ? 'html' : 'xml';
}

export function parseFeed(body, { url, contentType } = {}) {
  const kind = detectKind(body, contentType);
  if (kind === 'json') return parseJsonFeed(JSON.parse(body), url);
  if (kind === 'html') throw Object.assign(new Error('Not a feed (got an HTML page)'), { code: 'HTML' });
  const doc = xml.parse(body);
  if (doc.rss) return parseRss(doc.rss.channel || {}, url);
  if (doc['rdf:RDF']) return parseRdf(doc['rdf:RDF'], url);
  if (doc.feed) return parseAtom(doc.feed, url);
  throw new Error('Unrecognized feed format');
}

// ---------- helpers ----------
const text = (v) => {
  if (v == null) return '';
  if (Array.isArray(v)) return text(v[0]);
  if (typeof v === 'object') return String(v['#text'] ?? v['@href'] ?? '').trim();
  return String(v).trim();
};
const first = (...vals) => { for (const v of vals) { const t = text(v); if (t) return t; } return ''; };
const abs = (href, base) => { try { return href ? new URL(href, base).href : null; } catch { return null; } };
const date = (v) => { const t = Date.parse(text(v)); return Number.isFinite(t) ? t : null; };

export function stripHtml(html, max = 400) {
  if (!html) return '';
  let s;
  if (/[<&]/.test(html)) {
    // keep word boundaries where block elements and line breaks were
    const spaced = html.replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/blockquote)\b[^>]*>/gi, '$& ');
    try { s = parseHTML(`<html><body>${spaced}</body></html>`).document.body.textContent || ''; }
    catch { s = html.replace(/<[^>]+>/g, ' '); }
  } else s = html;
  s = s.replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function firstImage(html, base) {
  const m = html && html.match(/<img[^>]+src=["']([^"']+)["']/i);
  return m ? abs(m[1], base) : null;
}

function hashGuid(...parts) {
  return 'h:' + crypto.createHash('sha1').update(parts.filter(Boolean).join('|')).digest('hex').slice(0, 20);
}

export function finishItem(it, base) {
  it.url = abs(it.url, base);
  it.title = stripHtml(it.title || '', 500) || (it.summary ? stripHtml(it.summary, 90) : '(untitled)');
  if (!it.summary) it.summary = stripHtml(it.content || '', 400);
  else it.summary = stripHtml(it.summary, 400);
  if (!it.content) it.content = '';
  if (!it.image) it.image = firstImage(it.content, base);
  it.guid = it.guid || it.url || hashGuid(it.title, it.published, it.summary);
  return it;
}

function mediaImage(node, base) {
  const thumb = node['media:thumbnail']?.[0]?.['@url'];
  if (thumb) return abs(thumb, base);
  const group = node['media:group'];
  const gt = group?.['media:thumbnail']?.[0]?.['@url'];
  if (gt) return abs(gt, base);
  const mc = (node['media:content'] || []).find(m => (m['@medium'] === 'image') || /^image\//.test(m['@type'] || ''));
  if (mc) return abs(mc['@url'], base);
  const it = node['itunes:image']?.['@href'];
  return it ? abs(it, base) : null;
}

// ---------- RSS 2.0 ----------
function parseRss(ch, url) {
  const site = first(ch.link?.find?.(l => typeof l === 'string' || !l['@rel']), ch.link);
  const items = (ch.item || []).map(n => {
    const enc = (n.enclosure || [])[0];
    const mediaVideo = (n['media:content'] || []).find(m => /^(audio|video)\//.test(m['@type'] || ''));
    return finishItem({
      guid: first(n.guid),
      url: first(n.link, typeof n.guid === 'object' && n.guid['@isPermaLink'] !== 'false' ? n.guid : null),
      title: first(n.title),
      author: first(n['dc:creator'], n.author, n['itunes:author']),
      published: date(n.pubDate) ?? date(n['dc:date']),
      summary: first(n.description, n['itunes:summary']),
      content: first(n['content:encoded'], n.description),
      image: mediaImage(n, url),
      enclosure: enc ? { url: abs(enc['@url'], url), type: enc['@type'] || '', length: enc['@length'] }
        : mediaVideo ? { url: abs(mediaVideo['@url'], url), type: mediaVideo['@type'] } : null,
      categories: (n.category || []).map(text).filter(Boolean),
    }, url);
  });
  return { title: first(ch.title), siteUrl: abs(site, url), description: first(ch.description), items,
    image: abs(first(ch.image?.url, ch['itunes:image']?.['@href']), url) };
}

// ---------- RSS 1.0 / RDF ----------
function parseRdf(rdf, url) {
  const ch = rdf.channel || {};
  const items = (rdf.item || []).map(n => finishItem({
    guid: n['@rdf:about'], url: first(n.link), title: first(n.title), author: first(n['dc:creator']),
    published: date(n['dc:date']), summary: first(n.description), content: first(n['content:encoded'], n.description),
    image: null, enclosure: null, categories: [],
  }, url));
  return { title: first(ch.title), siteUrl: abs(first(ch.link), url), description: first(ch.description), items };
}

// ---------- Atom ----------
function atomLink(links, rel = 'alternate') {
  if (!links) return null;
  const list = links.map(l => (typeof l === 'string' ? { '@href': l } : l));
  const pick = list.find(l => (l['@rel'] || 'alternate') === rel && (!l['@type'] || /html/.test(l['@type'])))
    || list.find(l => (l['@rel'] || 'alternate') === rel);
  return pick?.['@href'] || null;
}
function parseAtom(feed, url) {
  const site = abs(atomLink(feed.link), url);
  const items = (feed.entry || []).map(n => {
    const encLink = (n.link || []).find(l => l['@rel'] === 'enclosure');
    const ytVideo = n['yt:videoId'] ? text(n['yt:videoId']) : null;
    const mg = n['media:group'];
    const content = first(n.content) || (mg ? text(mg['media:description']).replace(/\n/g, '<br>') : '');
    return finishItem({
      guid: first(n.id),
      url: abs(atomLink(n.link), site || url),
      title: first(n.title),
      author: (n.author || []).map(a => text(a.name)).filter(Boolean).join(', '),
      published: date(n.published) ?? date(n.updated),
      summary: first(n.summary),
      content: ytVideo ? `<p><a href="https://www.youtube.com/watch?v=${ytVideo}">Watch on YouTube</a></p>${content}` : content,
      image: mediaImage(n, url) || (mg ? mediaImage(mg, url) : null),
      enclosure: encLink ? { url: abs(encLink['@href'], url), type: encLink['@type'] || '' }
        : ytVideo ? { url: `https://www.youtube-nocookie.com/embed/${ytVideo}`, type: 'video/youtube' } : null,
      categories: (n.category || []).map(c => c['@term'] || text(c)).filter(Boolean),
    }, site || url);
  });
  return { title: first(feed.title), siteUrl: site, description: first(feed.subtitle), items,
    image: abs(first(feed.icon, feed.logo), url) };
}

// ---------- JSON Feed ----------
function parseJsonFeed(j, url) {
  if (!j || !Array.isArray(j.items)) throw new Error('Unrecognized JSON feed');
  const items = j.items.map(n => {
    const att = (n.attachments || [])[0];
    return finishItem({
      guid: n.id != null ? String(n.id) : null, url: n.url || n.external_url, title: n.title,
      author: (n.authors || (n.author ? [n.author] : [])).map(a => a.name).filter(Boolean).join(', '),
      published: date(n.date_published) ?? date(n.date_modified),
      summary: n.summary || n.content_text || '', content: n.content_html || (n.content_text ? escapeHtml(n.content_text).replace(/\n/g, '<br>') : ''),
      image: n.image || n.banner_image || null,
      enclosure: att ? { url: att.url, type: att.mime_type || '' } : null,
      categories: n.tags || [],
    }, url);
  });
  return { title: j.title, siteUrl: j.home_page_url || null, description: j.description || '', items, image: j.icon || j.favicon || null };
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- autodiscovery ----------
export function discoverFeeds(html, baseUrl) {
  const { document } = parseHTML(html);
  const out = [];
  for (const l of document.querySelectorAll('link[rel~="alternate"], link[rel~="feed"]')) {
    const type = (l.getAttribute('type') || '').toLowerCase();
    if (!/rss|atom|json|xml/.test(type) && !l.getAttribute('rel').includes('feed')) continue;
    const href = abs(l.getAttribute('href'), baseUrl);
    if (href && !out.some(o => o.url === href)) out.push({ url: href, title: l.getAttribute('title') || '', type });
  }
  // Common guesses when the page has no <link> tags
  if (!out.length) {
    for (const p of ['/feed', '/rss', '/rss.xml', '/feed.xml', '/atom.xml', '/index.xml', '/feed.json']) {
      out.push({ url: abs(p, baseUrl), title: '', type: 'guess', guess: true });
    }
  }
  const icon = document.querySelector('link[rel~="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]');
  return { feeds: out, favicon: icon ? abs(icon.getAttribute('href'), baseUrl) : abs('/favicon.ico', baseUrl) };
}
