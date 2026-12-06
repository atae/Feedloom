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
