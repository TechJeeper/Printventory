#!/usr/bin/env node
'use strict';

// SQLite cases need Electron's better-sqlite3 binary:
//   $env:ELECTRON_RUN_AS_NODE='1'; npx electron library-import.test.js
const assert = require('assert');
const Database = require('better-sqlite3');
const printEvents = require('./print-events');
const printerManager = require('./printer-manager');
const filamentCost = require('./filament-cost');
const libraryImport = require('./library-import');

function test(name, fn) {
  try {
    fn();
    console.log(`ok ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}:`, err.stack || err.message);
    process.exitCode = 1;
  }
}

function createDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.prepare(`
    CREATE TABLE models (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filePath TEXT UNIQUE,
      fileName TEXT,
      printed INTEGER,
      print_status TEXT,
      print_count INTEGER,
      last_printed_at DATETIME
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
  db.prepare('CREATE TABLE slicers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, path TEXT NOT NULL)').run();
  printEvents.migratePrintLifecycle(db);
  printerManager.ensurePrinterSchema(db);
  filamentCost.ensureSchema(db);
  return db;
}

// Same shape buildLibraryExportData (main.js) writes.
function sampleExport() {
  return {
    version: '1.0',
    printers: [{
      nickname: 'Workshop X1',
      manufacturer: 'Bambu Lab',
      model: 'X1C',
      printer_type: 'fdm',
      firmware_type: 'bambu',
      is_klipper: 0,
      web_url: null,
      notes: 'left bench',
      created_at: '2025-01-02T00:00:00.000Z',
      updated_at: '2025-01-03T00:00:00.000Z',
      maintenanceLogs: [
        { maintenance_type: 'nozzle', title: 'Swap nozzle', description: '0.4 hardened', performed_at: '2025-02-01T00:00:00.000Z', created_at: '2025-02-01T00:00:00.000Z' }
      ],
      maintenanceReminders: [
        { title: 'Lube rods', maintenance_type: 'lubrication', due_date: '2025-03-01T00:00:00.000Z', interval_days: 30, notes: null, status: 'pending', last_completed_at: null, created_at: '2025-01-05T00:00:00.000Z' }
      ]
    }],
    parts: [
      { name: 'M3 heat insert', category: 'hardware', quantity: 40, unit: 'pcs', notes: null, low_stock: 10 },
      { name: 'Magnet 6x2', category: null, quantity: 12, unit: 'pcs', notes: null, low_stock: 0 }
    ],
    slicers: [{ name: 'OrcaSlicer', path: 'C:\\Program Files\\OrcaSlicer\\orca-slicer.exe' }],
    models: [{
      filePath: 'C:\\prints\\box.3mf',
      fileName: 'box.3mf',
      print_status: 'printed',
      printEvents: [
        {
          printed_at: '2025-02-10T12:00:00.000Z', outcome: 'printed', quantity: 2, notes: 'gift', created_at: '2025-02-10T12:00:00.000Z',
          printer_nickname: 'Workshop X1', printer_manufacturer: 'Bambu Lab', printer_model: 'X1C', printer_type: 'fdm',
          filaments: [{ name: 'PLA Basic', vendor: 'Bambu', material: 'PLA', color_hex: '#ffffff' }],
          parts: [{ name: 'M3 heat insert', category: 'hardware', unit: 'pcs', quantity: 8 }, { name: 'Rubber foot', category: null, unit: null, quantity: 4 }]
        },
        {
          printed_at: '2025-02-01T09:00:00.000Z', outcome: 'failed', quantity: 1, notes: null, created_at: '2025-02-01T09:00:00.000Z',
          printer_nickname: null, filaments: [], parts: []
        }
      ]
    }]
  };
}

function fakeUpsertFilament(db) {
  return (entry) => {
    const found = db.prepare('SELECT id FROM filaments WHERE name = ?').get(entry.name);
    if (found) return found.id;
    return db.prepare('INSERT INTO filaments (name, vendor, material, color_hex, source, remaining_weight_g) VALUES (?, ?, ?, ?, ?, ?)')
      .run(entry.name, entry.vendor || null, entry.material || null, entry.color_hex || null, 'manual', 750).lastInsertRowid;
  };
}

function importAll(db, data) {
  const catalog = libraryImport.importLibraryCatalog(db, data);
  let events = 0;
  for (const model of data.models) {
    let row = db.prepare('SELECT id FROM models WHERE filePath = ?').get(model.filePath);
    if (!row) {
      db.prepare("INSERT INTO models (filePath, fileName, printed, print_status, print_count) VALUES (?, ?, 0, ?, 0)")
        .run(model.filePath, model.fileName, model.print_status || 'unprinted');
      row = db.prepare('SELECT id FROM models WHERE filePath = ?').get(model.filePath);
    }
    events += libraryImport.importModelPrintEvents(db, row.id, model.printEvents, { upsertFilament: fakeUpsertFilament(db) });
  }
  return { ...catalog, events };
}

test('imports printers, maintenance, parts, slicers and print history', () => {
  const db = createDb();
  const counts = importAll(db, sampleExport());
  assert.deepStrictEqual(counts, { printers: 1, maintenanceLogs: 1, maintenanceReminders: 1, parts: 2, slicers: 1, events: 2 });

  const printer = db.prepare('SELECT * FROM printers').get();
  assert.strictEqual(printer.nickname, 'Workshop X1');
  assert.strictEqual(printer.printer_type, 'fdm');
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM printer_maintenance_logs WHERE printer_id = ?').get(printer.id).c, 1);
  const reminder = db.prepare('SELECT * FROM printer_maintenance_reminders').get();
  assert.strictEqual(reminder.interval_days, 30);

  const insert = db.prepare("SELECT * FROM parts WHERE name = 'M3 heat insert'").get();
  assert.strictEqual(insert.quantity, 40, 'importing history does not take parts out of stock');
  const foot = db.prepare("SELECT * FROM parts WHERE name = 'Rubber foot'").get();
  assert.strictEqual(foot.quantity, 0, 'a part only named in history is added with no stock');

  const model = db.prepare('SELECT * FROM models').get();
  assert.strictEqual(model.print_count, 2, 'derived print count comes from the imported printed event');
  assert.strictEqual(model.last_printed_at, '2025-02-10T12:00:00.000Z');
  assert.strictEqual(model.print_status, 'printed');

  const events = printEvents.getPrintEvents(db, model.id);
  assert.strictEqual(events.length, 2);
  const printed = events.find((e) => e.outcome === 'printed');
  assert.strictEqual(printed.printer_id, printer.id);
  assert.strictEqual(printed.filaments.length, 1);
  assert.strictEqual(printed.parts.length, 2);
  const filament = db.prepare("SELECT remaining_weight_g FROM filaments WHERE name = 'PLA Basic'").get();
  assert.strictEqual(filament.remaining_weight_g, 750, 'no grams taken for imported history');
  db.close();
});

test('importing the same file twice adds nothing the second time', () => {
  const db = createDb();
  importAll(db, sampleExport());
  const again = importAll(db, sampleExport());
  assert.deepStrictEqual(again, { printers: 0, maintenanceLogs: 0, maintenanceReminders: 0, parts: 0, slicers: 0, events: 0 });
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM print_events').get().c, 2);
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM printers').get().c, 1);
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM parts').get().c, 3);
  db.close();
});

test('existing printers and parts are reused and keep their current values', () => {
  const db = createDb();
  const now = new Date().toISOString();
  const printerId = db.prepare('INSERT INTO printers (nickname, manufacturer, model, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('workshop x1', 'bambu lab', 'x1c', 'mine', now, now).lastInsertRowid;
  db.prepare("INSERT INTO parts (name, category, quantity) VALUES ('m3 heat insert', 'Hardware', 3)").run();
  const counts = importAll(db, sampleExport());
  assert.strictEqual(counts.printers, 0);
  assert.strictEqual(counts.maintenanceLogs, 1, 'maintenance from the file is added to the matching printer');
  assert.strictEqual(db.prepare('SELECT notes FROM printers WHERE id = ?').get(printerId).notes, 'mine');
  assert.strictEqual(db.prepare("SELECT quantity FROM parts WHERE name = 'm3 heat insert'").get().quantity, 3);
  const event = db.prepare("SELECT printer_id FROM print_events WHERE outcome = 'printed'").get();
  assert.strictEqual(event.printer_id, printerId);
  db.close();
});

test('deleting an imported print event leaves part stock and filament weight alone', () => {
  const db = createDb();
  importAll(db, sampleExport());
  const event = db.prepare("SELECT id FROM print_events WHERE outcome = 'printed'").get();
  printEvents.deletePrintEvent(db, event.id);
  assert.strictEqual(db.prepare("SELECT quantity FROM parts WHERE name = 'M3 heat insert'").get().quantity, 40);
  assert.strictEqual(db.prepare("SELECT quantity FROM parts WHERE name = 'Rubber foot'").get().quantity, 0);
  assert.strictEqual(db.prepare("SELECT remaining_weight_g FROM filaments WHERE name = 'PLA Basic'").get().remaining_weight_g, 750);
  const model = db.prepare('SELECT print_count FROM models').get();
  assert.strictEqual(model.print_count, 0);
  db.close();
});

test('deleting a logged (not imported) event still restocks its parts', () => {
  const db = createDb();
  const modelId = db.prepare("INSERT INTO models (filePath, fileName, printed, print_status, print_count) VALUES ('a.stl', 'a.stl', 0, 'unprinted', 0)").run().lastInsertRowid;
  const partId = db.prepare("INSERT INTO parts (name, quantity) VALUES ('Bolt', 10)").run().lastInsertRowid;
  const logged = printEvents.logPrintEvent(db, { modelId, outcome: 'printed', parts: [{ id: partId, quantity: 3 }] });
  assert.strictEqual(db.prepare('SELECT quantity FROM parts WHERE id = ?').get(partId).quantity, 7);
  printEvents.deletePrintEvent(db, logged.eventId);
  assert.strictEqual(db.prepare('SELECT quantity FROM parts WHERE id = ?').get(partId).quantity, 10);
  db.close();
});

test('older exports without printers, parts or events still import', () => {
  const db = createDb();
  const counts = importAll(db, { version: '1.0', models: [{ filePath: 'old.stl', fileName: 'old.stl' }] });
  assert.deepStrictEqual(counts, { printers: 0, maintenanceLogs: 0, maintenanceReminders: 0, parts: 0, slicers: 0, events: 0 });
  assert.deepStrictEqual(libraryImport.importLibraryCatalog(db, null), { printers: 0, maintenanceLogs: 0, maintenanceReminders: 0, parts: 0, slicers: 0 });
  db.close();
});

test('bad entries are skipped instead of failing the import', () => {
  const db = createDb();
  const data = sampleExport();
  data.printers.push(null, { nickname: '' }, { nickname: 'No logs', maintenanceLogs: [{ title: 'missing type' }], maintenanceReminders: [{ title: 'no due date' }] });
  data.parts.push({ name: '   ' }, 'nope');
  data.slicers.push({ name: 'No path' });
  data.models[0].printEvents.push(null, { outcome: 'printed' }, { printed_at: '2025-04-01T00:00:00Z', outcome: 'weird', quantity: -5, parts: [null, { name: '' }] });
  const counts = importAll(db, data);
  assert.strictEqual(counts.printers, 2);
  assert.strictEqual(counts.maintenanceLogs, 1);
  assert.strictEqual(counts.maintenanceReminders, 1);
  assert.strictEqual(counts.parts, 2);
  assert.strictEqual(counts.slicers, 1);
  assert.strictEqual(counts.events, 3);
  db.close();
});

if (process.exitCode) {
  process.exit(process.exitCode);
}
console.log('library-import tests done');
