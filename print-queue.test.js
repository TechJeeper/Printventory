#!/usr/bin/env node
'use strict';

const assert = require('assert');
const Database = require('better-sqlite3');
const printEvents = require('./print-events');
const printQueue = require('./print-queue');

function test(name, fn) {
  try {
    fn();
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
      printed INTEGER DEFAULT 0,
      print_status TEXT,
      print_count INTEGER DEFAULT 0,
      last_printed_at DATETIME,
      designer TEXT,
      rating INTEGER,
      favorite INTEGER,
      parentModel TEXT,
      bundleKey TEXT,
      bundleLabel TEXT,
      thumbnail TEXT,
      deleted_at DATETIME
    )
  `).run();
  db.prepare(`
    CREATE TABLE filaments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      vendor TEXT,
      material TEXT,
      color_hex TEXT,
      diameter REAL,
      spoolman_id INTEGER,
      source TEXT
    )
  `).run();
  printEvents.migratePrintLifecycle(db);
  return db;
}

test('getQueueBoard groups by print_status', () => {
  const db = createDb();
  db.prepare("INSERT INTO models (filePath, fileName, print_status) VALUES ('a.stl','a.stl','want')").run();
  db.prepare("INSERT INTO models (filePath, fileName, print_status) VALUES ('b.stl','b.stl','queued')").run();
  db.prepare("INSERT INTO models (filePath, fileName, print_status) VALUES ('c.stl','c.stl','printing')").run();
  const { board } = printQueue.getQueueBoard(db);
  assert.strictEqual(board.want.length, 1);
  assert.strictEqual(board.queued.length, 1);
  assert.strictEqual(board.printing.length, 1);
  db.close();
});

function addPart(db, name, status, extra = {}) {
  return Number(db.prepare(`
    INSERT INTO models (filePath, fileName, print_status, parentModel, bundleKey, bundleLabel, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(extra.filePath || name, name, status, extra.parentModel || null, extra.bundleKey || null,
    extra.bundleLabel || null, extra.deletedAt || null).lastInsertRowid);
}

test('parts of a parent model become one card counting untouched siblings', () => {
  const db = createDb();
  addPart(db, 'a.stl', 'printed', { parentModel: 'Ärobot' });
  addPart(db, 'b.stl', 'queued', { parentModel: 'ärobot ' });
  addPart(db, 'c.stl', 'unprinted', { parentModel: 'Ärobot' });
  addPart(db, 'gone.stl', 'queued', { parentModel: 'Ärobot', deletedAt: '2026-01-01' });
  addPart(db, 'other1.stl', 'unprinted', { parentModel: 'Idle' });
  addPart(db, 'other2.stl', 'unprinted', { parentModel: 'Idle' });
  const { board, totals } = printQueue.getQueueBoard(db);
  assert.strictEqual(board.queued.length, 1);
  assert.strictEqual(board.printed.length, 0);
  assert.strictEqual(board.queued[0].isProject, true);
  assert.strictEqual(board.queued[0].parts.length, 3);
  assert.strictEqual(board.queued[0].printedCount, 1);
  assert.deepStrictEqual(totals, { want: 0, queued: 1, printing: 0, printed: 0, failed: 0 });
  db.close();
});

test('archives group before parent models, and lone parts stay single cards', () => {
  const db = createDb();
  const zip = { bundleKey: 'zip:c:/kit.zip', bundleLabel: 'kit.zip', parentModel: 'Kit' };
  addPart(db, 'x.stl', 'want', { ...zip, filePath: 'C:/kit.zip::x.stl' });
  addPart(db, 'y.stl', 'unprinted', { ...zip, filePath: 'C:/kit.zip::y.stl' });
  addPart(db, 'loose.stl', 'want', { parentModel: 'Kit' });
  const { board } = printQueue.getQueueBoard(db);
  assert.deepStrictEqual(board.want.map((c) => [c.label, c.isProject, c.parts.length]), [
    ['kit.zip', true, 2],
    ['loose.stl', false, 1]
  ]);
  db.close();
});

test('project sits in the column where its work is', () => {
  const cases = [
    [['printed', 'printed'], 'printed'],
    [['printed', 'unprinted'], 'printed'],
    [['printed', 'failed'], 'failed'],
    [['failed', 'queued'], 'queued'],
    [['queued', 'printing', 'want'], 'printing']
  ];
  for (const [statuses, expected] of cases) {
    const db = createDb();
    statuses.forEach((s, i) => addPart(db, `${i}.stl`, s, { parentModel: 'P' }));
    const { board } = printQueue.getQueueBoard(db);
    assert.strictEqual(board[expected].length, 1, statuses.join('+'));
    db.close();
  }
});

test('totals report every card when a column is capped', () => {
  const db = createDb();
  for (let i = 0; i < 5; i++) addPart(db, `${i}.stl`, 'want');
  const { board, totals } = printQueue.getQueueBoard(db, { limitPerColumn: 2 });
  assert.strictEqual(board.want.length, 2);
  assert.strictEqual(totals.want, 5);
  db.close();
});

test('setStatuses moves together, undoes, and rolls back on a bad item', () => {
  const db = createDb();
  const a = addPart(db, 'a.stl', 'printed');
  const b = addPart(db, 'b.stl', 'unprinted');
  const statuses = () => db.prepare('SELECT print_status FROM models ORDER BY id').pluck().all();
  const { previous } = printQueue.setStatuses(db, [{ modelId: a, status: 'queued' }, { modelId: b, status: 'queued' }]);
  assert.deepStrictEqual(statuses(), ['queued', 'queued']);
  printQueue.setStatuses(db, previous);
  assert.deepStrictEqual(statuses(), ['printed', 'unprinted']);
  assert.throws(() => printQueue.setStatuses(db, [{ modelId: a, status: 'want' }, { modelId: 999, status: 'want' }]));
  assert.throws(() => printQueue.setStatuses(db, [{ modelId: a, status: 'bogus' }]));
  assert.deepStrictEqual(statuses(), ['printed', 'unprinted']);
  db.close();
});

test('startPrint sets status to printing', () => {
  const db = createDb();
  const id = db.prepare(
    "INSERT INTO models (filePath, fileName, print_status) VALUES ('d.stl','d.stl','queued')"
  ).run().lastInsertRowid;
  const result = printQueue.startPrint(db, id, { printerId: 1 });
  assert.strictEqual(result.status, 'printing');
  assert.strictEqual(db.prepare('SELECT print_status FROM models WHERE id = ?').get(id).print_status, 'printing');
  db.close();
});

test('filamentTotalsPerColumn returns counts per column', () => {
  const db = createDb();
  db.prepare("INSERT INTO models (filePath, fileName, print_status) VALUES ('e.stl','e.stl','want')").run();
  const totals = printQueue.filamentTotalsPerColumn(db);
  assert.ok('want' in totals);
  assert.ok('printing' in totals);
  db.close();
});
