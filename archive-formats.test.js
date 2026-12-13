#!/usr/bin/env node
'use strict';

// Archive layer: zip always; .rar / .7z only when the 7z-wasm package can be loaded.
// To exercise the 7-Zip cases without installing the package into this project, point
// PRINTVENTORY_7Z_WASM_DIR at a node_modules folder that contains 7z-wasm.
//   node archive-formats.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const JSZip = require('jszip');
const archiveFormats = require('./archive-formats');
const zipExtract = require('./zip-extract');

const FIXTURES = path.join(__dirname, 'tests', 'fixtures', 'archives');
const SEVEN_ZIP_FIXTURE = path.join(FIXTURES, 'models.7z');

if (process.env.PRINTVENTORY_7Z_WASM_DIR) {
  archiveFormats.setModuleSearchPaths([process.env.PRINTVENTORY_7Z_WASM_DIR]);
}
const sevenZip = archiveFormats.isSevenZipAvailable();

const results = [];
function test(name, fn, { needsSevenZip = false } = {}) {
  results.push({ name, fn, needsSevenZip });
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pv-archive-test-'));
}

test('archive extensions are recognised from container and entry paths', () => {
  assert.strictEqual(archiveFormats.archiveExtension('C:\\lib\\Pack.RAR::folder/part.stl'), '.rar');
  assert.strictEqual(archiveFormats.archiveExtension('/lib/pack.7z'), '.7z');
  assert.strictEqual(archiveFormats.archiveExtension('/lib/part.stl'), '.stl');
  assert.ok(archiveFormats.isArchivePath('a.zip'));
  assert.ok(archiveFormats.isArchivePath('a.rar::x.stl'));
  assert.ok(!archiveFormats.isArchivePath('a.3mf'));
  assert.ok(archiveFormats.isZipArchivePath('a.zip::x.stl'));
  assert.ok(archiveFormats.isSevenZipArchivePath('a.7z::x.stl'));
  assert.ok(!archiveFormats.isSevenZipArchivePath('a.zip'));
  assert.strictEqual(archiveFormats.archiveExtension(null), '');
});

test('supported extensions always include zip and add rar / 7z only with 7z-wasm', () => {
  const exts = archiveFormats.supportedArchiveExtensions();
  assert.ok(exts.includes('.zip'));
  assert.strictEqual(exts.includes('.rar'), sevenZip);
  assert.strictEqual(exts.includes('.7z'), sevenZip);
});

test('7-Zip listing output parses into entries', () => {
  const entries = archiveFormats.parseSevenZipListing([
    '  0M Scan /src/\b\b\b\b      \b\b\b\bPath = folder',
    'Folder = +',
    'Size = 0',
    '',
    'Path = folder\\cube.stl',
    'Folder = -',
    'Size = 105',
    'Modified = 2024-05-01 13:45:12.1234567',
    'Encrypted = -',
    '',
    'Path = locked.stl',
    'Size = 9',
    'Attributes = A',
    'Encrypted = +'
  ]);
  assert.strictEqual(entries.length, 3);
  assert.deepStrictEqual(entries.map((e) => [e.name, e.isDirectory, e.size]), [
    ['folder', true, 0],
    ['folder/cube.stl', false, 105],
    ['locked.stl', false, 9]
  ]);
  assert.strictEqual(new Date(entries[1].time).getFullYear(), 2024);
  assert.strictEqual(entries[2].encrypted, true);
});

test('entry destinations refuse paths outside the folder', () => {
  const root = path.resolve(os.tmpdir(), 'pv-dest');
  assert.strictEqual(archiveFormats.resolveEntryDestination(root, 'a/b.stl'), path.join(root, 'a', 'b.stl'));
  assert.throws(() => archiveFormats.resolveEntryDestination(root, '../evil.stl'), /outside the destination/);
  assert.throws(() => archiveFormats.resolveEntryDestination(root, 'a/../../evil.stl'), /outside the destination/);
});

test('zip entries list through the shared layer', async () => {
  const dir = tempDir();
  try {
    const zip = new JSZip();
    zip.file('folder/cube.stl', 'solid cube');
    zip.file('two.stl', 'solid two');
    const zipPath = path.join(dir, 'pack.zip');
    fs.writeFileSync(zipPath, await zip.generateAsync({ type: 'nodebuffer' }));
    const entries = await archiveFormats.listArchiveEntries(zipPath);
    assert.ok(entries['folder/cube.stl']);
    assert.strictEqual(entries['two.stl'].size, 'solid two'.length);
    assert.strictEqual(archiveFormats.findArchiveEntry(entries, 'folder\\cube.stl').name, 'folder/cube.stl');
    assert.strictEqual(archiveFormats.findArchiveEntry(entries, 'missing.stl'), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing archive reports ENOENT', async () => {
  await assert.rejects(archiveFormats.listArchiveEntries(path.join(os.tmpdir(), 'pv-no-such.7z')), (e) => e.code === 'ENOENT');
});

test('rar / 7z without 7z-wasm fail with a clear error', async () => {
  if (sevenZip) return;
  await assert.rejects(
    archiveFormats.listArchiveEntries(SEVEN_ZIP_FIXTURE),
    (e) => e.code === 'ARCHIVE_FORMAT_UNAVAILABLE' && /7z-wasm/.test(e.message)
  );
});

test('7z fixture lists its files and folders', async () => {
  const entries = await archiveFormats.listArchiveEntries(SEVEN_ZIP_FIXTURE);
  const files = Object.values(entries).filter((e) => !e.isDirectory).map((e) => e.name).sort();
  assert.deepStrictEqual(files, ['__MACOSX/._cube.stl', 'folder/cube.stl', 'folder/readme.txt', 'ünï [v2].stl']);
  assert.ok(entries['folder/cube.stl'].size > 0);
  assert.ok(entries.folder && entries.folder.isDirectory);
}, { needsSevenZip: true });

test('7z entries extract to buffers, names taken literally', async () => {
  const cube = await archiveFormats.extractSevenZipEntryBuffer(SEVEN_ZIP_FIXTURE, 'folder/cube.stl');
  assert.ok(cube.toString('utf8').startsWith('solid cube'));
  const odd = await archiveFormats.extractSevenZipEntryBuffer(SEVEN_ZIP_FIXTURE, 'ünï [v2].stl');
  assert.ok(odd.toString('utf8').startsWith('solid cube'));
  await assert.rejects(archiveFormats.extractSevenZipEntryBuffer(SEVEN_ZIP_FIXTURE, 'nope.stl'), /not found/);
}, { needsSevenZip: true });

test('zip-extract routes 7z entries to 7-Zip and keeps the exit code clean', async () => {
  const before = process.exitCode;
  const buf = await zipExtract.extractZipEntryBuffer(SEVEN_ZIP_FIXTURE, 'folder\\cube.stl');
  assert.ok(buf.toString('utf8').startsWith('solid cube'));
  const dir = tempDir();
  try {
    const bad = path.join(dir, 'broken.7z');
    fs.writeFileSync(bad, 'not an archive');
    await assert.rejects(archiveFormats.listArchiveEntries(bad), (e) => e.code === 'ARCHIVE_READ_FAILED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.strictEqual(process.exitCode, before);
}, { needsSevenZip: true });

test('whole 7z extraction keeps folders, skips junk and never overwrites', async () => {
  const dir = tempDir();
  try {
    const skipEntry = (name) => /(^|\/)__MACOSX\//.test(name);
    const first = await archiveFormats.extractSevenZipArchiveTo(SEVEN_ZIP_FIXTURE, dir, { skipEntry });
    assert.deepStrictEqual(first, { extracted: 3, skipped: 0 });
    assert.ok(fs.existsSync(path.join(dir, 'folder', 'cube.stl')));
    assert.ok(fs.existsSync(path.join(dir, 'ünï [v2].stl')));
    assert.ok(!fs.existsSync(path.join(dir, '__MACOSX')));
    fs.writeFileSync(path.join(dir, 'folder', 'cube.stl'), 'edited');
    const second = await archiveFormats.extractSevenZipArchiveTo(SEVEN_ZIP_FIXTURE, dir, { skipEntry });
    assert.deepStrictEqual(second, { extracted: 0, skipped: 3 });
    assert.strictEqual(fs.readFileSync(path.join(dir, 'folder', 'cube.stl'), 'utf8'), 'edited');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, { needsSevenZip: true });

const RAR4_FIXTURE = path.join(FIXTURES, 'libarchive-rar4.rar');
const RAR5_FIXTURE = path.join(FIXTURES, 'libarchive-rar5-stored.rar');

test('RAR4 lists files and folders and extracts an entry', async () => {
  const entries = await archiveFormats.listArchiveEntries(RAR4_FIXTURE);
  const files = Object.values(entries).filter((e) => !e.isDirectory).map((e) => e.name).sort();
  assert.ok(files.includes('test.txt'), files.join(','));
  assert.ok(files.includes('testdir/test.txt'), files.join(','));
  assert.ok(entries.testdir && entries.testdir.isDirectory);
  assert.ok(entries.testemptydir && entries.testemptydir.isDirectory);
  const buf = await zipExtract.extractZipEntryBuffer(RAR4_FIXTURE, 'testdir\\test.txt');
  assert.strictEqual(buf.toString('utf8'), 'test text document\r\n');
  assert.strictEqual(entries['test.txt'].size, buf.length);
}, { needsSevenZip: true });

test('RAR5 lists and extracts its entry', async () => {
  const entries = await archiveFormats.listArchiveEntries(RAR5_FIXTURE);
  assert.deepStrictEqual(Object.keys(entries), ['helloworld.txt']);
  const buf = await archiveFormats.extractSevenZipEntryBuffer(RAR5_FIXTURE, 'helloworld.txt');
  assert.strictEqual(buf.toString('utf8'), 'hello libarchive test suite!\n');
  assert.strictEqual(entries['helloworld.txt'].size, buf.length);
}, { needsSevenZip: true });

test('whole RAR extraction writes files into folders', async () => {
  const dir = tempDir();
  try {
    const summary = await archiveFormats.extractSevenZipArchiveTo(RAR4_FIXTURE, dir);
    assert.ok(summary.extracted >= 2, JSON.stringify(summary));
    assert.strictEqual(fs.readFileSync(path.join(dir, 'testdir', 'test.txt'), 'utf8'), 'test text document\r\n');
    const again = await archiveFormats.extractSevenZipArchiveTo(RAR4_FIXTURE, dir);
    assert.strictEqual(again.extracted, 0);
    assert.strictEqual(again.skipped, summary.extracted);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, { needsSevenZip: true });

(async () => {
  let failed = 0;
  for (const { name, fn, needsSevenZip } of results) {
    if (needsSevenZip && !sevenZip) {
      console.log(`skip ${name} (7z-wasm not installed)`);
      continue;
    }
    try {
      await fn();
      console.log(`ok ${name}`);
    } catch (err) {
      failed++;
      console.error(`FAIL ${name}:`, err && err.stack ? err.stack : err);
    }
  }
  if (failed) process.exit(1);
  console.log('archive-formats tests done');
})();
