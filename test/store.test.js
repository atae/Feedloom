import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb, toFtsQuery } from '../core/db.js';
import { parseFeed } from '../core/parse.js';
import { compileRules } from '../core/feeds.js';
import { tmpDir, RSS } from './helpers.js';

function seeded() {
  const store = openDb(tmpDir());
  const feed = store.addFeed({ url: 'http://127.0.0.1/feed.xml', title: 'F', folder: 'News' });
  const items = parseFeed(RSS(5), { url: feed.url }).items;
  store.insertItems(feed.id, items, compileRules([], feed));
  return { store, feed };
}

test('inserts items once and counts unread', () => {
  const { store, feed } = seeded();
  assert.equal(store.counts().unread, 5);
  store.insertItems(feed.id, parseFeed(RSS(5), { url: feed.url }).items, compileRules([], feed));
  assert.equal(store.counts().total, 5, 'same guids are not inserted twice');
});

test('flags, views and mark-all-read', () => {
  const { store } = seeded();
  const [a, b] = store.listItems();
  assert.equal(store.setFlags([a.id], { read: true, starred: true }), 1);
  assert.equal(store.listItems({ view: 'starred' }).length, 1);
  assert.equal(store.listItems({ unreadOnly: true }).length, 4);
  assert.equal(store.listItems({ view: 'folder', folder: 'News' }).length, 5);
  assert.equal(store.markAllRead({ view: 'all' }), 4);
  assert.equal(store.counts().unread, 0);
  void b;
});

test('full-text search', () => {
  const { store } = seeded();
  assert.equal(store.listItems({ q: 'lanterns' }).length, 5);
  assert.equal(store.listItems({ q: 'Post 3' })[0].title, 'Post 3');
  assert.equal(typeof toFtsQuery('a "b" c-'), 'string');
});

test('rules tag, star and hide new items', () => {
  const store = openDb(tmpDir());
  const feed = store.addFeed({ url: 'http://x/f', title: 'F' });
  const rules = compileRules([{ match: { title: 'post 2' }, actions: { star: true, tag: 'two' } }, { match: { title: 'post 3' }, actions: { hide: true } }], feed);
  store.insertItems(feed.id, parseFeed(RSS(3), { url: feed.url }).items, rules);
  assert.equal(store.listItems({ view: 'starred' })[0].title, 'Post 2');
  assert.equal(store.listItems({ view: 'tag', tag: 'two' }).length, 1);
  assert.equal(store.listItems().length, 2, 'hidden item is not listed');
});
