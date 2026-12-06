import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startCore, fixtureServer, RSS } from './helpers.js';

const statusWithHost = (port, host) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: '/api/state', headers: { host, 'x-feedloom-token': 'testtoken' } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
});

test('API needs the token and rejects foreign hosts', async () => {
  const c = await startCore();
  try {
    assert.equal((await c.raw('/api/state')).status, 401);
    assert.equal(await statusWithHost(c.core.port, 'evil.example'), 403);
    const st = await c.get('/api/state');
    assert.equal(st.settings.look, 'base');
    assert.equal((await c.raw('/')).status, 200, 'UI loads without a token');
  } finally { c.close(); }
});

test('subscribe, refresh, read and star through the API', async () => {
  const fx = await fixtureServer({ '/feed.xml': RSS(4) });
  const c = await startCore();
  try {
    const r = await c.post('/api/feeds', { url: fx.url('/feed.xml') });
    assert.equal(r.added, 4);
    const items = await c.get('/api/items?view=all');
    assert.equal(items.length, 4);
    await c.post('/api/items/flags', { ids: [items[0].id], read: true, starred: true });
    const counts = await c.get('/api/counts');
    assert.equal(counts.unread, 3);
    assert.equal(counts.starred, 1);
    const full = await c.get(`/api/items/${items[0].id}`);
    assert.equal(full.title, items[0].title);
  } finally { c.close(); await fx.close(); }
});

test('subscribing to a site discovers its feed', async () => {
  const fx = await fixtureServer({ '/': '<html><head><link rel="alternate" type="application/rss+xml" href="/rss"></head></html>', '/rss': RSS(2) });
  const c = await startCore();
  try {
    const r = await c.post('/api/feeds', { url: fx.base + '/' });
    assert.equal(r.feed.url, fx.url('/rss'));
  } finally { c.close(); await fx.close(); }
});

test('OPML import and export', async () => {
  const c = await startCore();
  try {
    const r = await c.post('/api/opml', { text: '<opml><body><outline text="News"><outline type="rss" xmlUrl="http://127.0.0.1:9/a" text="A"/></outline></body></opml>' });
    assert.equal(r.added, 1);
    const res = await c.raw('/api/opml?token=testtoken');
    assert.match(await res.text(), /xmlUrl="http:\/\/127\.0\.0\.1:9\/a"/);
  } finally { c.close(); }
});

test('settings patch only accepts known keys', async () => {
  const c = await startCore();
  try {
    const s = await c.patch('/api/settings', { refreshMinutes: 15, look: 'nope', evil: 1 });
    assert.equal(s.refreshMinutes, 15);
    assert.equal(s.look, 'base');
    assert.equal(s.evil, undefined);
  } finally { c.close(); }
});
