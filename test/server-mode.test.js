import test from 'node:test';
import assert from 'node:assert/strict';
import { startCore, fixtureServer, RSS } from './helpers.js';
import { Auth, hashPassword, checkPassword } from '../core/auth.js';

async function serverCore() {
  const c = await startCore({ serverMode: true });
  new Auth(c.core.config.dataDir).setPassword('correct horse');
  c.core.auth.sessions = {}; // pick up the new password file (sessions were cleared)
  const login = async (password) => {
    const r = await c.raw('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }) });
    return { status: r.status, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
  };
  return { ...c, login };
}

test('passwords are hashed and checked', () => {
  const h = hashPassword('secret-123');
  assert.ok(checkPassword('secret-123', h));
  assert.ok(!checkPassword('nope', h));
  assert.doesNotMatch(h, /secret/);
});

test('server mode: sign in, cookie access, CSRF header, protected config', async () => {
  const c = await serverCore();
  try {
    const root = await c.raw('/', { redirect: 'manual' });
    assert.equal(root.status, 302);
    assert.equal((await c.raw('/cfg/settings.json')).status, 401);
    assert.equal((await c.raw('/manifest.webmanifest')).status, 200);
    assert.equal((await c.raw('/sw.js')).status, 200);
    assert.equal((await c.login('wrong')).status, 401);
    const { status, cookie } = await c.login('correct horse');
    assert.equal(status, 200);
    assert.match(cookie, /^fl_session=/);
    const h = { cookie };
    assert.equal((await c.raw('/api/state', { headers: h })).status, 200);
    assert.equal((await c.raw('/cfg/settings.json', { headers: h })).status, 200);
    assert.equal((await c.raw('/', { headers: h, redirect: 'manual' })).status, 200);
    // a change with only the cookie (what a cross-site form could send) is refused
    assert.equal((await c.raw('/api/refresh', { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: '{}' })).status, 403);
    assert.equal((await c.raw('/api/refresh', { method: 'POST', headers: { ...h, 'content-type': 'application/json', 'x-feedloom-client': '1' }, body: '{}' })).status, 200);
    await c.raw('/api/logout', { method: 'POST', headers: h });
    assert.equal((await c.raw('/api/state', { headers: h })).status, 401);
  } finally { c.close(); }
});

test('server mode: repeated wrong passwords are slowed down', async () => {
  const c = await serverCore();
  try {
    for (let i = 0; i < 5; i++) await c.login('wrong');
    assert.equal((await c.login('correct horse')).status, 429);
  } finally { c.close(); }
});

test('offline endpoint returns unread and starred articles with full text', async () => {
  const fx = await fixtureServer({ '/feed.xml': RSS(6) });
  const c = await startCore();
  try {
    await c.post('/api/feeds', { url: fx.url('/feed.xml') });
    const items = await c.get('/api/items?view=all');
    await c.post('/api/items/flags', { ids: items.slice(0, 3).map(i => i.id), read: true });
    await c.post('/api/items/flags', { ids: [items[0].id], starred: true });
    const o = await c.get('/api/offline?limit=10');
    assert.equal(o.items.length, 4, '3 unread + 1 read but starred');
    assert.ok(o.items.every(i => typeof i.content === 'string'));
    assert.ok(Array.isArray(o.feeds));
  } finally { c.close(); await fx.close(); }
});
