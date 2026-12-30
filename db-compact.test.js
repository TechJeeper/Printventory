#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const dbCompact = require('./db-compact');

const MB = 1024 * 1024;

async function test(name, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-compact-'));
  try {
    await fn(dir);
    console.log(`ok ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}:`, err);
    process.exitCode = 1;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function makeLibrary(dbPath, journalMode) {
  const db = new Database(dbPath);
  db.pragma(`journal_mode = ${journalMode}`);
  db.exec('CREATE TABLE models (id INTEGER PRIMARY KEY AUTOINCREMENT, filePath TEXT UNIQUE, thumbnail TEXT)');
  const insert = db.prepare('INSERT INTO models (filePath, thumbnail) VALUES (?, ?)');
  db.transaction(() => {
    for (let i = 0; i < 1000; i++) insert.run(`m${i}.stl`, 'x'.repeat(8000));
    db.prepare('DELETE FROM models WHERE id % 4 != 0').run();
  })();
  return db;
}

const rows = (db) => db.prepare('SELECT * FROM models ORDER BY id').all();

(async () => {
  for (const mode of ['wal', 'delete']) {
    await test(`compacts a ${mode} database while the app connection stays open`, async (dir) => {
      const dbPath = path.join(dir, 'printventory.db');
      const backupPath = dbCompact.backupPathFor(dbPath);
      fs.writeFileSync(backupPath, 'older backup');
      const db = makeLibrary(dbPath, mode);
      const select = db.prepare('SELECT COUNT(*) FROM models').pluck();
      const before = rows(db);
      assert.ok(dbCompact.readSpaceInfo(db).freeBytes > 4 * MB);

      const result = await dbCompact.runCompactWorker(dbPath, backupPath);

      assert.ok(result.sizeAfter < result.sizeBefore / 2 || mode === 'wal');
      assert.strictEqual(fs.statSync(dbPath).size, dbCompact.readSpaceInfo(db).totalBytes);
      assert.strictEqual(dbCompact.readSpaceInfo(db).freeBytes, 0);
      assert.strictEqual(db.pragma('journal_mode', { simple: true }), mode);
      assert.strictEqual(select.get(), 250);
      assert.deepStrictEqual(rows(db), before);
      assert.strictEqual(db.prepare('INSERT INTO models (filePath) VALUES (?)').run('new.stl').lastInsertRowid, 1001);
      db.close();

      const backup = new Database(backupPath);
      assert.strictEqual(backup.pragma('journal_mode', { simple: true }), mode);
      assert.deepStrictEqual(rows(backup), before);
      backup.close();
      assert.deepStrictEqual(fs.readdirSync(dir).filter((name) => name.includes('partial')), []);
    });
  }

  await test('a failed backup leaves the database alone', async (dir) => {
    const dbPath = path.join(dir, 'printventory.db');
    const db = makeLibrary(dbPath, 'delete');
    const size = fs.statSync(dbPath).size;
    await assert.rejects(dbCompact.runCompactWorker(dbPath, path.join(dir, 'missing', 'backup.db')));
    assert.strictEqual(fs.statSync(dbPath).size, size);
    assert.strictEqual(rows(db).length, 250);
    db.close();
  });

  await test('suggests only above 500 MB and 25% free', async () => {
    const suggest = (total, free) => dbCompact.shouldSuggestCompact({ totalBytes: total * MB, freeBytes: free * MB });
    assert.strictEqual(suggest(9000, 5800), true);
    assert.strictEqual(suggest(9000, 600), false);
    assert.strictEqual(suggest(600, 400), false);
  });

  await test('adds up disk needs per drive', async () => {
    assert.deepStrictEqual(dbCompact.diskNeeds(100 * MB, 'a', 'b', true), [{ dir: 'a', bytes: 364 * MB }]);
    assert.deepStrictEqual(dbCompact.diskNeeds(100 * MB, 'a', 'b', false), [
      { dir: 'a', bytes: 264 * MB },
      { dir: 'b', bytes: 164 * MB }
    ]);
    await assert.rejects(dbCompact.assertDiskSpace(path.join(os.tmpdir(), 'x.db'), 1e18), /Not enough disk space/);
  });

  await test('gate waits for running work, holds new work and reopens after a failure', async () => {
    const gate = dbCompact.createDbGate();
    const order = [];
    const end = gate.begin('save-model');
    const exclusive = gate.runExclusive(async () => { order.push('compact'); throw new Error('boom'); });
    const held = gate.whenIdle().then(() => order.push('held'));
    assert.strictEqual(gate.active, true);
    await assert.rejects(gate.runExclusive(async () => {}), /already/);
    order.push('running');
    end();
    await assert.rejects(exclusive, /boom/);
    await held;
    assert.deepStrictEqual(order, ['running', 'compact', 'held']);
    assert.strictEqual(gate.active, false);
  });

  await test('gate refuses when work does not finish', async () => {
    const gate = dbCompact.createDbGate();
    gate.begin('scan-directory');
    await assert.rejects(gate.runExclusive(async () => {}, { drainMs: 60 }), /scan-directory/);
    assert.strictEqual(gate.active, false);
  });
})();
