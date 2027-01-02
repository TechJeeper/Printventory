#!/usr/bin/env node
'use strict';

const assert = require('assert');
const {
  normalizeDir,
  ancestorChain,
  toDirectoryFilter,
  directoryFilterLikePrefix,
  buildFolderForest
} = require('./folder-tree-lib');

function test(name, fn) {
  try {
    fn();
    console.log(`ok ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}:`, err.message);
    process.exitCode = 1;
  }
}

function findNode(nodes, path) {
  const want = String(path).replace(/\\/g, '/').toLowerCase();
  const stack = [...(nodes || [])];
  while (stack.length) {
    const n = stack.pop();
    if (String(n.path).replace(/\\/g, '/').toLowerCase() === want) return n;
    if (n.children) stack.push(...n.children);
  }
  return null;
}

test('normalizeDir strips trailing slashes and backslashes', () => {
  assert.strictEqual(normalizeDir('C:\\Models\\'), 'C:/Models');
  assert.strictEqual(normalizeDir('//nas/share/lib/'), '//nas/share/lib');
});

test('ancestorChain skips url-only models', () => {
  assert.deepStrictEqual(ancestorChain('url::https://example.com/m'), []);
});

test('ancestorChain walks folders and zip entries', () => {
  const chain = ancestorChain('C:\\Models\\Patreon\\Dragons\\foo.stl');
  assert.ok(chain.some((c) => c.path === 'C:/Models/Patreon/Dragons'));
  const zip = ancestorChain('C:/Models/pack.zip::inner/dir/part.stl');
  const zipNode = zip.find((c) => c.isBundle);
  assert.ok(zipNode);
  assert.strictEqual(zipNode.path, 'C:/Models/pack.zip');
  assert.ok(zip.some((c) => c.path === 'C:/Models/pack.zip::inner/dir'));
});

test('toDirectoryFilter suffixes zip bundles with ::', () => {
  assert.strictEqual(toDirectoryFilter('C:/Models/pack.zip', true), 'C:/Models/pack.zip::');
  assert.strictEqual(toDirectoryFilter('C:/Models/Patreon', false), 'C:/Models/Patreon');
});

test('directory filter prefix matches mixed-slash zip entries and not sibling folders', () => {
  const stored = 'C:\\Users\\cld\\Downloads\\pack.zip::3DPA/Build Plates/part.stl';
  const normalized = stored.replace(/\\/g, '/').toLowerCase();
  const inner = directoryFilterLikePrefix('C:/Users/cld/Downloads/pack.zip::3DPA/Build Plates');
  assert.strictEqual(inner, 'c:/users/cld/downloads/pack.zip::3dpa/build plates/%');
  assert.ok(normalized.startsWith(inner.slice(0, -1)));
  const sibling = 'c:/users/cld/downloads/pack.zip::3dpa/build plates extra/part.stl';
  assert.ok(!sibling.startsWith(inner.slice(0, -1)));
  const zip = directoryFilterLikePrefix('C:\\Users\\cld\\Downloads\\pack.zip::');
  assert.strictEqual(zip, 'c:/users/cld/downloads/pack.zip::%');
  assert.ok(normalized.startsWith(zip.slice(0, -1)));
  const folder = directoryFilterLikePrefix('C:\\Models\\Patreon');
  assert.strictEqual(folder, 'c:/models/patreon/%');
});

test('STL Home is labeled and nested counts include children', () => {
  const forest = buildFolderForest([
    'C:/Models/Patreon/Dragons/a.stl',
    'C:/Models/Patreon/Dragons/b.3mf',
    'C:/Models/Prints/box.stl'
  ], { stlHome: 'C:/Models' });
  assert.strictEqual(forest.roots.length, 1);
  assert.strictEqual(forest.roots[0].label, 'STL Home');
  assert.strictEqual(forest.roots[0].count, 3);
  const patreon = findNode(forest.roots, 'C:/Models/Patreon');
  assert.ok(patreon);
  assert.strictEqual(patreon.count, 2);
  const dragons = findNode(forest.roots, 'C:/Models/Patreon/Dragons');
  assert.strictEqual(dragons.count, 2);
  const prints = findNode(forest.roots, 'C:/Models/Prints');
  assert.strictEqual(prints.count, 1);
});

test('does not emit a drive-letter root above STL Home', () => {
  const forest = buildFolderForest([
    'C:/Models/a.stl'
  ], { stlHome: 'C:/Models' });
  assert.strictEqual(forest.roots.length, 1);
  assert.strictEqual(forest.roots[0].path, 'C:/Models');
});

test('zip bundles are marked and counted', () => {
  const forest = buildFolderForest([
    'C:/Models/pack.zip::folder/part.stl',
    'C:/Models/pack.zip::folder/other.3mf'
  ], { stlHome: 'C:/Models' });
  const zip = findNode(forest.roots, 'C:/Models/pack.zip');
  assert.ok(zip);
  assert.strictEqual(zip.isBundle, true);
  assert.strictEqual(zip.count, 2);
  const inner = findNode(forest.roots, 'C:/Models/pack.zip::folder');
  assert.ok(inner);
  assert.strictEqual(inner.count, 2);
});

test('orphan scans cluster by shared prefix, not the whole drive', () => {
  const forest = buildFolderForest([
    'D:/USB/Dragons/a.stl',
    'D:/USB/Cats/b.stl',
    'E:/Prints/foo.stl'
  ], { stlHome: 'C:/Models' });
  const labels = forest.roots.map((r) => r.path).sort();
  assert.ok(labels.includes('D:/USB'), labels.join(','));
  assert.ok(labels.includes('E:/Prints'), labels.join(','));
  assert.ok(!labels.includes('D:'), labels.join(','));
  assert.ok(!labels.includes('C:/Models'), labels.join(','));
});

test('UNC paths keep the share as a root when that is the scan dir', () => {
  const forest = buildFolderForest([
    '//nas/share/lib/Patreon/a.stl',
    '//nas/share/lib/Prints/b.stl'
  ], { stlHome: '//nas/share/lib' });
  assert.strictEqual(forest.roots.length, 1);
  assert.strictEqual(forest.roots[0].label, 'STL Home');
  assert.strictEqual(forest.roots[0].count, 2);
});

test('case-insensitive matching against STL Home', () => {
  const forest = buildFolderForest([
    'c:\\models\\patreon\\a.stl'
  ], { stlHome: 'C:/Models' });
  assert.strictEqual(forest.roots.length, 1);
  assert.strictEqual(forest.roots[0].label, 'STL Home');
  assert.strictEqual(forest.roots[0].count, 1);
});

test('scanning a subfolder of STL Home does not add a second root', () => {
  const files = ['/Volumes/nas/STL/Dryads/a.stl', '/Volumes/nas/STL/Other/b.stl'];
  const forest = buildFolderForest(files, {
    stlHome: '/Volumes/nas/STL',
    roots: ['/Volumes/nas/STL'],
    scans: ['/Volumes/nas/STL/Dryads/']
  });
  assert.deepStrictEqual(forest.roots.map((r) => r.label), ['STL Home']);
  assert.strictEqual(findNode(forest.roots, '/Volumes/nas/STL/Dryads').count, 1);
});

test('last scan outside STL Home is still its own root', () => {
  const forest = buildFolderForest([
    'C:/Models/a.stl',
    'C:/Models-old/b.stl'
  ], { stlHome: 'C:/Models', scans: ['C:\\Models-old'] });
  assert.deepStrictEqual(forest.roots.map((r) => r.path).sort(), ['C:/Models', 'C:/Models-old']);
});

test('scanned subfolder nests under its scanned parent without STL Home, in any order', () => {
  const files = ['C:\\Models\\a.stl', 'C:\\Models\\Sub\\b.stl', 'C:\\Models\\Sub\\Deep\\c.stl'];
  for (const scans of [
    ['C:\\Models', 'C:\\Models\\Sub'],
    ['C:\\Models\\Sub', 'C:\\Models'],
    ['C:\\Models\\Sub\\Deep', 'C:\\models\\sub', 'C:\\Models\\'],
    // Parent scan never recorded (older library): inferred from the models themselves.
    ['C:\\Models\\Sub']
  ]) {
    const forest = buildFolderForest(files, { stlHome: 'D:/Home', scans });
    assert.deepStrictEqual(forest.roots.map((r) => r.path), ['C:/Models'], scans.join(','));
    assert.strictEqual(forest.roots[0].count, 3);
    assert.strictEqual(findNode(forest.roots, 'C:/Models/Sub').count, 2);
  }
});

test('sibling scans stay separate roots', () => {
  const forest = buildFolderForest(['C:/Lib/A/a.stl', 'C:/Lib/B/b.stl'], { scans: ['C:/Lib/A', 'C:/Lib/B'] });
  assert.deepStrictEqual(forest.roots.map((r) => r.path), ['C:/Lib/A', 'C:/Lib/B']);
});

test('an inferred parent does not hide STL Home', () => {
  const forest = buildFolderForest([
    'C:/Users/me/STL/a.stl', 'C:/Users/me/Downloads/b.stl', 'C:/Users/me/Desktop/c.stl'
  ], { stlHome: 'C:/Users/me/STL' });
  assert.ok(forest.roots.some((r) => r.label === 'STL Home'));
});

test('does not emit a "/" root above POSIX library roots', () => {
  const forest = buildFolderForest([
    '/Volumes/nas/STL/a.stl',
    '/Users/me/3D Prints/b.stl'
  ], { stlHome: '/Volumes/nas/STL' });
  assert.deepStrictEqual(forest.roots.map((r) => r.path), ['/Users/me/3D Prints', '/Volumes/nas/STL']);
});

if (process.exitCode) {
  process.exit(process.exitCode);
}
