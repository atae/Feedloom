import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Config, splitParts, rebaseUrls, mergeLayout } from '../core/config.js';
import { tmpDir, startCore } from './helpers.js';

function cfg() {
  const root = tmpDir();
  const c = new Config({ configDir: path.join(root, 'config'), dataDir: path.join(root, 'data') });
  c.init(); c.coalesceMs = 0;
  return c;
}
const MOD = (s) => `export default function (api) { /* ${s} */ }`;

function family(c) {
  const parent = c.createLook({ name: 'Sento' });
  c.writeFile(`looks/${parent}/theme.css`, '/* @part: tokens */\n:root{--accent:blue}\n/* @part: background */\n#app{background:url("assets/wood.svg")}\n');
  c.writeFile(`looks/${parent}/assets/wood.svg`, '<svg xmlns="http://www.w3.org/2000/svg"/>');
  c.writeFile(`looks/${parent}/mods/wave.js`, MOD('parent wave'));
  c.writeFile(`looks/${parent}/mods/train.js`, MOD('train'));
  const child = c.createLook({ name: 'Kouyou', from: parent, mode: 'extend' });
  return { parent, child };
}

test('an extending look inherits files and overrides by name', () => {
  const c = cfg();
  const { parent, child } = family(c);
  assert.deepEqual(c.chain(child), [parent, child]);
  c.writeFile(`looks/${child}/theme.css`, '/* @part: tokens */\n:root{--accent:orange}\n/* @part: leaves */\n.x{}\n/* @part: background */\n');
  c.writeFile(`looks/${child}/mods/wave.js`, MOD('child wave'));
  c.writeFile(`looks/${child}/layout.json`, JSON.stringify({ reader: { maxWidth: '1200px' } }));
  c.writeFile(`looks/${child}/look.json`, JSON.stringify({ name: 'Kouyou', extends: parent, disableMods: ['train.js'], brand: '瓦版' }));
  const b = c.lookBundle(child);
  assert.equal(b.meta.brand, '瓦版');
  assert.equal(b.layout.reader.maxWidth, '1200px');
  assert.deepEqual(b.layout.areas, ['sidebar list reader'], 'areas inherited from the parent');
  assert.deepEqual(b.mods.map(m => [m.name, m.from]), [['wave.js', child]]);
  assert.match(b.themeUrl, /^\/look-theme\//);
  const css = c.resolvedTheme(child);
  assert.match(css, /--accent:orange/);
  assert.doesNotMatch(css, /--accent:blue/);
  assert.doesNotMatch(css, /wood\.svg/, 'an empty part switches the parent part off');
  assert.match(css, /\.x\{\}/);
  assert.equal(c.assetPath(child, 'wood.svg'), path.join(c.dir, 'looks', parent, 'assets', 'wood.svg'));
});

test('extends must not loop and parents cannot be deleted while used', () => {
  const c = cfg();
  const { parent, child } = family(c);
  assert.throws(() => c.writeFile(`looks/${parent}/look.json`, JSON.stringify({ name: 'Sento', extends: child })), /loop/);
  assert.throws(() => c.deleteLook(parent), /build on this one/);
  assert.throws(() => c.writeFile(`looks/${child}/layout.json`, JSON.stringify({ areas: ['sidebar list'] })), /core regions/);
  c.deleteLook(child); c.deleteLook(parent);
});

test('library mods are shared by name, with options', () => {
  const c = cfg();
  c.writeFile('library/click-ripple.js', '// Ripples where you click.\n' + MOD('ripple'));
  const id = c.createLook({ name: 'A' });
  assert.throws(() => c.writeFile(`looks/${id}/look.json`, JSON.stringify({ name: 'A', library: ['nope'] })), /no shared mod/);
  c.writeFile(`looks/${id}/look.json`, JSON.stringify({ name: 'A', library: ['click-ripple'], modOptions: { 'click-ripple': { color: 'red' } } }));
  const b = c.lookBundle(id);
  assert.equal(b.mods[0].name, 'library:click-ripple');
  assert.deepEqual(b.mods[0].options, { color: 'red' });
  assert.deepEqual(c.listLibrary()[0].usedBy, [id]);
  assert.match(c.listLibrary()[0].description, /Ripples/);
  assert.throws(() => c.deleteFile('library/click-ripple.js'), /still use/);
});

test('export v2 carries parents and library; import rebuilds them', () => {
  const a = cfg();
  a.writeFile('library/clock.js', MOD('clock'));
  const { parent, child } = family(a);
  a.writeFile(`looks/${child}/look.json`, JSON.stringify({ name: 'Kouyou', extends: parent, library: ['clock'] }));
  const bundle = JSON.parse(JSON.stringify(a.exportLook(child)));
  assert.equal(bundle.version, 2);
  assert.equal(bundle.parents.length, 1);
  assert.ok(bundle.library.clock);

  const b = cfg();
  const r = b.importLook(bundle);
  assert.deepEqual(r.libraryAdded, ['clock']);
  const imported = b.chain(r.id);
  assert.equal(imported.length, 2);
  assert.equal(b.lookMeta(imported[1]).extends, imported[0]);
  assert.match(b.resolvedTheme(r.id), /wood\.svg/);
  // importing again reuses the identical parent instead of duplicating it
  const r2 = b.importLook(bundle);
  assert.deepEqual(r2.parentsReused, [imported[0]]);
});

test('version 1 bundles still import', () => {
  const c = cfg();
  const r = c.importLook({ format: 'feedloom-look', version: 1, look: { name: 'Old' }, files: { 'layout.json': '{"areas":["sidebar list reader"]}', 'theme.css': 'a{}' } });
  assert.equal(c.readText(`looks/${r.id}/theme.css`), 'a{}');
});

test('history snapshots include the library', () => {
  const c = cfg();
  c.writeFile('library/a.js', MOD('one'));
  c.writeFile('library/a.js', MOD('two'));
  c.undo();
  assert.match(c.readText('library/a.js'), /one/);
});

test('helpers: parts, url rebasing, layout merge', () => {
  const p = splitParts('h{}\n/* @part: tokens */\n:root{}\n/* @part: list */\n.l{}\n/* @part: off */\n');
  assert.deepEqual([...p.keys()], ['head', 'tokens', 'list', 'off']);
  assert.equal(p.get('off').trim(), '');
  assert.equal(rebaseUrls('a{b:url(assets/x.png) url("data:x") url(/abs) url(../y.png)}', '/cfg/looks/p/', '/look-asset/c/'),
    'a{b:url(/look-asset/c/x.png) url("data:x") url(/abs) url(/cfg/looks/p/../y.png)}');
  assert.deepEqual(mergeLayout({ areas: ['a'], list: { style: 'compact', showImages: true } }, { list: { style: 'cards' } }).list, { style: 'cards', showImages: true });
});

test('server serves merged themes and inherited assets', async () => {
  const s = await startCore();
  try {
    const c = s.core.config;
    const { child } = family(c);
    const css = await (await s.raw(`/look-theme/${child}.css`)).text();
    assert.match(css, /@part: tokens/);
    const svg = await s.raw(`/look-asset/${child}/wood.svg`);
    assert.equal(svg.status, 200);
    assert.equal((await s.raw(`/look-asset/${child}/..%2Fx`)).status, 404);
    const lib = await s.get('/api/library');
    assert.ok(Array.isArray(lib));
  } finally { s.close(); }
});

test('import reuses identical looks anywhere and can replace older versions', () => {
  const a = cfg();
  const { child } = family(a);
  const bundle = JSON.parse(JSON.stringify(a.exportLook(child)));
  const b = cfg();
  // an older, different look with the parent's id
  const old = b.createLook({ name: 'Sento', id: bundle.parents[0].look.id });
  b.writeFile(`looks/${old}/theme.css`, 'old{}');
  const r1 = b.importLook(bundle, { replace: true });
  assert.deepEqual(r1.replaced, [old]);
  assert.notEqual(b.readText(`looks/${old}/theme.css`), 'old{}');
  // the same bundle again: nothing new
  const before = b.listLooks().length;
  const r2 = b.importLook(bundle, { replace: true });
  assert.equal(r2.alreadyHad, r1.id);
  assert.equal(b.listLooks().length, before);
  // the parent's own bundle: reused, not duplicated
  const r3 = b.importLook(JSON.parse(JSON.stringify(a.exportLook(bundle.parents[0].look.id))));
  assert.equal(r3.alreadyHad, old);
});

test('replacing a parent look keeps its children attached', () => {
  const a = cfg();
  const { parent, child } = family(a);
  a.writeFile(`looks/${parent}/look.json`, JSON.stringify({ name: 'Sento', phone: { disableMods: ['wave.js'] } }));
  const bundle = JSON.parse(JSON.stringify(a.exportLook(parent)));
  const b = cfg();
  const fam = family(b);
  const r = b.importLook(bundle, { replace: true });
  assert.equal(r.id, fam.parent);
  assert.deepEqual(r.replaced, [fam.parent]);
  assert.deepEqual(b.chain(fam.child), [fam.parent, fam.child]);
  assert.deepEqual(b.lookBundle(fam.child).meta.phone, { disableMods: ['wave.js'] });
  void child;
});
