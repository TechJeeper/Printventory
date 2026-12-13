#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const softDelete = require('./soft-delete');
const { trashLibraryFile, unlinkLibraryFile } = require('./delete-model-file');

function test(name, fn) {
  try {
    const result = fn();
    if (result && typeof result.then === 'function') {
      return result.then(
        () => console.log(`ok ${name}`),
        (err) => {
          console.error(`FAIL ${name}:`, err.message);
          process.exitCode = 1;
        }
      );
    }
    console.log(`ok ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}:`, err.message);
    process.exitCode = 1;
  }
}

function createDb() {
  const db = new Database(':memory:');
  db.prepare(`
    CREATE TABLE models (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filePath TEXT UNIQUE,
      fileName TEXT,
      notes TEXT,
      printed INTEGER DEFAULT 0
    )
  `).run();
  softDelete.ensureSchema(db);
  return db;
}

(async () => {
  await test('restore by model id removes that model snapshot, not the row whose id matches', () => {
    const db = createDb();
    const ins = db.prepare('INSERT INTO models (filePath, fileName) VALUES (?, ?)');
    for (let i = 1; i <= 3; i += 1) ins.run(`C:/m${i}.stl`, `m${i}.stl`);
    // Snapshot ids no longer line up with model ids: model 3 -> snap 1, model 1 -> snap 2, model 2 -> snap 3.
    softDelete.softRemoveFromLibrary(db, 3);
    softDelete.softRemoveFromLibrary(db, 1);
    softDelete.softRemoveFromLibrary(db, 2);
    softDelete.restore(db, 2);
    const remaining = db.prepare('SELECT model_id FROM removed_models ORDER BY model_id').all().map((r) => r.model_id);
    assert.deepStrictEqual(remaining, [1, 3]);
    assert.strictEqual(db.prepare('SELECT deleted_at FROM models WHERE id = 2').get().deleted_at, null);
    db.close();
  });

  await test('purgeOlderThan removes old soft-deleted rows in one pass', () => {
    const db = createDb();
    const ins = db.prepare('INSERT INTO models (filePath, fileName, deleted_at) VALUES (?, ?, ?)');
    ins.run('C:/old1.stl', 'old1.stl', '2000-01-01T00:00:00.000Z');
    ins.run('C:/old2.stl', 'old2.stl', '2000-01-01T00:00:00.000Z');
    ins.run('C:/new.stl', 'new.stl', new Date().toISOString());
    ins.run('C:/live.stl', 'live.stl', null);
    const result = softDelete.purgeOlderThan(db, 30);
    assert.strictEqual(result.purged, 2);
    const left = db.prepare('SELECT fileName FROM models ORDER BY fileName').all().map((r) => r.fileName);
    assert.deepStrictEqual(left, ['live.stl', 'new.stl']);
    db.close();
  });

  await test('softRemoveFromLibrary sets deleted_at and snapshots', () => {
    const db = createDb();
    const id = db.prepare(
      "INSERT INTO models (filePath, fileName, notes) VALUES ('C:/a.stl', 'a.stl', 'hello')"
    ).run().lastInsertRowid;
    const result = softDelete.softRemoveFromLibrary(db, id);
    assert.strictEqual(result.removed, true);
    const row = db.prepare('SELECT deleted_at FROM models WHERE id = ?').get(id);
    assert.ok(row.deleted_at);
    const recent = softDelete.listRecentlyRemoved(db);
    assert.strictEqual(recent.length, 1);
    assert.strictEqual(recent[0].fileName, 'a.stl');
    db.close();
  });

  await test('restore clears deleted_at', () => {
    const db = createDb();
    const id = db.prepare(
      "INSERT INTO models (filePath, fileName, notes) VALUES ('C:/b.stl', 'b.stl', 'note')"
    ).run().lastInsertRowid;
    softDelete.softRemoveFromLibrary(db, id);
    const removedId = softDelete.listRecentlyRemoved(db)[0].id;
    const restored = softDelete.restore(db, removedId);
    assert.strictEqual(restored.filePath, 'C:/b.stl');
    assert.strictEqual(restored.deleted_at, null);
    db.close();
  });

  await test('purgeOlderThan removes stale snapshots', () => {
    const db = createDb();
    const id = db.prepare(
      "INSERT INTO models (filePath, fileName) VALUES ('C:/c.stl', 'c.stl')"
    ).run().lastInsertRowid;
    softDelete.softRemoveFromLibrary(db, id);
    db.prepare("UPDATE removed_models SET removed_at = '2000-01-01T00:00:00.000Z'").run();
    db.prepare("UPDATE models SET deleted_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(id);
    const purged = softDelete.purgeOlderThan(db, 30);
    assert.ok(purged.purged >= 1);
    db.close();
  });

  await test('trashLibraryFile prefers injected trashFn', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-trash-'));
    const file = path.join(dir, 'x.stl');
    fs.writeFileSync(file, 'stl');
    let called = false;
    const result = await trashLibraryFile(file, {
      trashFn: async () => { called = true; }
    });
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.trashed, true);
    assert.strictEqual(called, true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await test('trashLibraryFile falls back to unlink when trash unavailable', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-trash2-'));
    const file = path.join(dir, 'y.stl');
    fs.writeFileSync(file, 'stl');
    const result = await trashLibraryFile(file, {});
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.trashed, false);
    assert.strictEqual(fs.existsSync(file), false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await test('unlinkLibraryFile still force-deletes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-unlink-'));
    const file = path.join(dir, 'z.stl');
    fs.writeFileSync(file, 'stl');
    const result = await unlinkLibraryFile(file);
    assert.strictEqual(result.ok, true);
    assert.strictEqual(fs.existsSync(file), false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
})();
