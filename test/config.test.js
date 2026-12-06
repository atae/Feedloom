import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Config, validateLayout } from '../core/config.js';
import { tmpDir } from './helpers.js';

function cfg() {
  const root = tmpDir();
  const c = new Config({ configDir: path.join(root, 'config'), dataDir: path.join(root, 'data') });
  c.init();
  c.coalesceMs = 0;
  return c;
}

test('layouts must keep the core regions and use rectangles', () => {
  assert.ok(validateLayout({ areas: ['sidebar list reader'] }));
  assert.throws(() => validateLayout({ areas: ['sidebar list'] }), /core regions/);
  assert.throws(() => validateLayout({ areas: ['sidebar list reader', 'x list x'] }), /rectangle/);
  assert.throws(() => validateLayout({ areas: ['sidebar list reader'], columns: '1fr 1fr' }), /tracks/);
});

test('base is read-only; new looks copy it', () => {
  const c = cfg();
  assert.throws(() => c.writeFile('looks/base/theme.css', 'x'), /read-only/);
  const id = c.createLook({ name: 'Neon Night' });
  assert.equal(id, 'neon-night');
  c.writeFile(`looks/${id}/theme.css`, ':root{--accent:red}');
  c.setActiveLook(id);
  assert.equal(c.activeLook(), id);
});

test('mods are syntax checked', () => {
  const c = cfg();
  const id = c.createLook({ name: 'M' });
  assert.throws(() => c.writeFile(`looks/${id}/mods/bad.js`, 'export default function ( {'), /Syntax error/);
  assert.throws(() => c.writeFile(`looks/${id}/mods/nodefault.js`, 'const x = 1;'), /export default/);
  c.writeFile(`looks/${id}/mods/ok.js`, 'export default function (api) {}');
});

test('export and import a look', () => {
  const c = cfg();
  const id = c.createLook({ name: 'Paper' });
  c.writeFile(`looks/${id}/mods/hello.js`, 'export default function (api) { api.toast("hi"); }');
  const bundle = c.exportLook(id);
  assert.equal(c.importLook(bundle).alreadyHad, id, 'an identical look is not imported twice');
  c.writeFile(`looks/${id}/theme.css`, 'changed{}');
  const back = c.importLook(bundle);
  assert.notEqual(back.id, id);
  assert.match(c.readText(`looks/${back.id}/mods/hello.js`), /hi/);
  assert.throws(() => c.importLook({ format: 'feedloom-look', files: { 'evil/../x.js': '' } }), /Unexpected file/);
});

test('undo walks back one change at a time', () => {
  const c = cfg();
  const id = c.createLook({ name: 'U' });
  c.writeFile(`looks/${id}/theme.css`, 'a{}');
  c.writeFile(`looks/${id}/theme.css`, 'b{}');
  c.undo();
  assert.equal(c.readText(`looks/${id}/theme.css`), 'a{}');
  assert.ok(fs.existsSync(path.join(c.dir, 'looks', id)));
});

test('look.json brand and font sets are validated', () => {
  const c = cfg();
  const id = c.createLook({ name: 'Fonts' });
  c.writeFile(`looks/${id}/look.json`, JSON.stringify({ name: 'Fonts', brand: '瓦版', fontSets: [{ name: 'Mincho', reader: ['Shippori Mincho', 'serif'] }] }));
  assert.throws(() => c.writeFile(`looks/${id}/look.json`, JSON.stringify({ name: 'F', fontSets: [{ ui: 'x' }] })), /needs a "name"/);
  assert.throws(() => c.writeFile(`looks/${id}/look.json`, JSON.stringify({ name: 'F', brand: 7 })), /brand/);
});

test('old arrow-key defaults are migrated once', () => {
  const root = tmpDir();
  const dir = path.join(root, 'config');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'keys.json'), JSON.stringify({ j: 'next', arrowdown: 'next', enter: 'open-original', arrowup: 'star' }));
  const c = new Config({ configDir: dir, dataDir: path.join(root, 'data') });
  c.init();
  const k = c.keys();
  assert.equal(k.arrowdown, undefined);
  assert.equal(k.enter, undefined);
  assert.equal(k.arrowup, 'star', 'a key the user changed is kept');
  assert.equal(k['shift+f'], 'fullscreen');
});
