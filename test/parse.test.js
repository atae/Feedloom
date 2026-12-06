import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFeed, detectKind, stripHtml, discoverFeeds } from '../core/parse.js';
import { parseOpml, buildOpml } from '../core/opml.js';
import { RSS } from './helpers.js';

test('parses RSS 2.0 items with absolute links and images', () => {
  const f = parseFeed(RSS(2), { url: 'http://127.0.0.1/feed.xml' });
  assert.equal(f.title, 'Fixture Feed');
  assert.equal(f.items.length, 2);
  assert.equal(f.items[0].title, 'Post 1');
  assert.match(f.items[0].summary, /lanterns/);
});

test('parses Atom and JSON Feed', () => {
  const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>A</title>
    <entry><title>E1</title><id>urn:1</id><link href="https://ex.com/1"/><updated>2026-01-02T00:00:00Z</updated><content type="html">&lt;b&gt;hi&lt;/b&gt;</content></entry></feed>`;
  const a = parseFeed(atom, { url: 'https://ex.com/atom' });
  assert.equal(a.items[0].url, 'https://ex.com/1');
  const j = parseFeed(JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', title: 'J', items: [{ id: '1', url: 'https://ex.com/j', title: 'JT', content_html: '<p>x</p>' }] }), { url: 'https://ex.com/j.json' });
  assert.equal(j.items[0].title, 'JT');
});

test('detects HTML pages and finds their feeds', () => {
  assert.equal(detectKind('<!doctype html><html></html>'), 'html');
  assert.throws(() => parseFeed('<!doctype html><html></html>'), /Not a feed/);
  const found = discoverFeeds('<html><head><link rel="alternate" type="application/rss+xml" href="/rss" title="R"></head></html>', 'https://ex.com/');
  assert.equal(found.feeds[0].url, 'https://ex.com/rss');
});

test('stripHtml keeps word boundaries and truncates', () => {
  assert.equal(stripHtml('<p>one</p><p>two</p>'), 'one two');
  assert.equal(stripHtml('x'.repeat(50), 10).length, 10);
});

test('OPML round trip', () => {
  const xml = buildOpml([{ url: 'https://a/rss', display_title: 'A', folder: 'News' }, { url: 'https://b/rss', display_title: 'B' }]);
  const list = parseOpml(xml);
  assert.deepEqual(list.map(f => [f.url, f.folder || null]), [['https://a/rss', 'News'], ['https://b/rss', null]]);
});
