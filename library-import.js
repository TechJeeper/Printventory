'use strict';

/**
 * Import the non-model parts of a library export (buildLibraryExportData in main.js):
 * printers with their maintenance logs and reminders, the parts catalog, slicers, and each
 * model's print events. Matching rows are reused, so importing the same file twice adds
 * nothing the second time.
 *
 * History is restored as history: importing a print event does not take parts out of stock
 * or grams off a spool, and it records no grams_used, so deleting it later gives nothing back.
 */

const printEvents = require('./print-events');

function hasTable(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

function hasColumn(db, table, column) {
  try {
    return db.prepare(`PRAGMA table_info(${table})`).all().some((col) => col.name === column);
  } catch (_) {
    return false;
  }
}

function cleanText(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text === '' ? null : text;
}

function cleanInt(value, fallback, min = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.floor(n)) : fallback;
}

function isoOr(value, fallback) {
  if (!value) return fallback;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

function findPrinterId(db, nickname, manufacturer, model) {
  const name = cleanText(nickname);
  if (!name || !hasTable(db, 'printers')) return null;
  const row = db.prepare(`
    SELECT id FROM printers
    WHERE nickname = ? COLLATE NOCASE
      AND IFNULL(manufacturer, '') = IFNULL(?, '') COLLATE NOCASE
      AND IFNULL(model, '') = IFNULL(?, '') COLLATE NOCASE
    ORDER BY id LIMIT 1
  `).get(name, cleanText(manufacturer), cleanText(model));
  return row ? row.id : null;
}

function importPrinters(db, printers, now) {
  const counts = { printers: 0, maintenanceLogs: 0, maintenanceReminders: 0 };
  if (!Array.isArray(printers) || !printers.length || !hasTable(db, 'printers')) return counts;

  const hasType = hasColumn(db, 'printers', 'printer_type');
  const insertPrinter = db.prepare(`
    INSERT INTO printers (nickname, manufacturer, model, ${hasType ? 'printer_type, ' : ''}firmware_type, is_klipper, web_url, notes, created_at, updated_at)
    VALUES (?, ?, ?, ${hasType ? '?, ' : ''}?, ?, ?, ?, ?, ?)
  `);
  const hasLogs = hasTable(db, 'printer_maintenance_logs');
  const hasReminders = hasTable(db, 'printer_maintenance_reminders');
  const hasLastCompleted = hasReminders && hasColumn(db, 'printer_maintenance_reminders', 'last_completed_at');

  for (const printer of printers) {
    if (!printer || typeof printer !== 'object') continue;
    const nickname = cleanText(printer.nickname);
    if (!nickname) continue;
    const manufacturer = cleanText(printer.manufacturer);
    const model = cleanText(printer.model);

    let printerId = findPrinterId(db, nickname, manufacturer, model);
    if (!printerId) {
      const created = isoOr(printer.created_at, now);
      const values = [nickname, manufacturer, model];
      if (hasType) values.push(cleanText(printer.printer_type));
      values.push(
        cleanText(printer.firmware_type),
        printer.is_klipper ? 1 : 0,
        cleanText(printer.web_url),
        cleanText(printer.notes),
        created,
        isoOr(printer.updated_at, created)
      );
      printerId = insertPrinter.run(...values).lastInsertRowid;
      counts.printers++;
    }

    if (hasLogs && Array.isArray(printer.maintenanceLogs)) {
      const findLog = db.prepare(`
        SELECT 1 FROM printer_maintenance_logs
        WHERE printer_id = ? AND maintenance_type = ? AND IFNULL(title, '') = IFNULL(?, '') AND performed_at = ?
      `);
      const insertLog = db.prepare(`
        INSERT INTO printer_maintenance_logs (printer_id, maintenance_type, title, description, performed_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const log of printer.maintenanceLogs) {
        if (!log || typeof log !== 'object') continue;
        const type = cleanText(log.maintenance_type);
        if (!type || !log.performed_at) continue;
        const title = cleanText(log.title);
        const performedAt = isoOr(log.performed_at, now);
        if (findLog.get(printerId, type, title, performedAt)) continue;
        insertLog.run(printerId, type, title, cleanText(log.description), performedAt, isoOr(log.created_at, now));
        counts.maintenanceLogs++;
      }
    }

    if (hasReminders && Array.isArray(printer.maintenanceReminders)) {
      const findReminder = db.prepare(`
        SELECT 1 FROM printer_maintenance_reminders
        WHERE printer_id = ? AND title = ? AND due_date = ?
      `);
      const insertReminder = db.prepare(`
        INSERT INTO printer_maintenance_reminders (printer_id, title, maintenance_type, due_date, interval_days, notes, status, ${hasLastCompleted ? 'last_completed_at, ' : ''}created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ${hasLastCompleted ? '?, ' : ''}?)
      `);
      for (const reminder of printer.maintenanceReminders) {
        if (!reminder || typeof reminder !== 'object') continue;
        const title = cleanText(reminder.title);
        if (!title || !reminder.due_date) continue;
        const dueDate = isoOr(reminder.due_date, now);
        if (findReminder.get(printerId, title, dueDate)) continue;
        const values = [
          printerId,
          title,
          cleanText(reminder.maintenance_type),
          dueDate,
          cleanInt(reminder.interval_days, 0),
          cleanText(reminder.notes),
          cleanText(reminder.status) || 'pending'
        ];
        if (hasLastCompleted) values.push(reminder.last_completed_at ? isoOr(reminder.last_completed_at, null) : null);
        values.push(isoOr(reminder.created_at, now));
        insertReminder.run(...values);
        counts.maintenanceReminders++;
      }
    }
  }
  return counts;
}

function findPartId(db, name, category) {
  const row = db.prepare(`
    SELECT id FROM parts
    WHERE name = ? COLLATE NOCASE AND IFNULL(category, '') = IFNULL(?, '') COLLATE NOCASE
    ORDER BY id LIMIT 1
  `).get(name, category);
  return row ? row.id : null;
}

// An existing part keeps its current stock: the file's quantity is only used for new parts.
function ensurePart(db, part, quantity) {
  const name = cleanText(part && part.name);
  if (!name) return { id: null, created: false };
  const category = cleanText(part.category);
  const existing = findPartId(db, name, category);
  if (existing) return { id: existing, created: false };
  const id = db.prepare(`
    INSERT INTO parts (name, category, quantity, unit, notes, low_stock)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    name,
    category,
    quantity,
    cleanText(part.unit),
    cleanText(part.notes),
    cleanInt(part.low_stock, 0)
  ).lastInsertRowid;
  return { id, created: true };
}

function importParts(db, parts) {
  let added = 0;
  if (!Array.isArray(parts) || !parts.length || !hasTable(db, 'parts')) return added;
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    if (ensurePart(db, part, cleanInt(part.quantity, 0)).created) added++;
  }
  return added;
}

function importSlicers(db, slicers) {
  let added = 0;
  if (!Array.isArray(slicers) || !slicers.length || !hasTable(db, 'slicers')) return added;
  const find = db.prepare('SELECT 1 FROM slicers WHERE name = ? AND path = ?');
  const insert = db.prepare('INSERT INTO slicers (name, path) VALUES (?, ?)');
  for (const slicer of slicers) {
    if (!slicer || typeof slicer !== 'object') continue;
    const name = cleanText(slicer.name);
    const slicerPath = cleanText(slicer.path);
    if (!name || !slicerPath || find.get(name, slicerPath)) continue;
    insert.run(name, slicerPath);
    added++;
  }
  return added;
}

/** Printers, parts and slicers from an export, in one transaction. */
function importLibraryCatalog(db, importData, options = {}) {
  const now = options.now || new Date().toISOString();
  const data = importData && typeof importData === 'object' ? importData : {};
  return db.transaction(() => {
    const printerCounts = importPrinters(db, data.printers, now);
    return {
      ...printerCounts,
      parts: importParts(db, data.parts),
      slicers: importSlicers(db, data.slicers)
    };
  })();
}

/**
 * One model's exported print events. upsertFilament(entry) maps an exported filament to a
 * filaments row id (main.js upsertImportedFilament). Returns the number of events added.
 */
function importModelPrintEvents(db, modelId, events, options = {}) {
  const id = Number(modelId);
  if (!Number.isInteger(id) || id <= 0 || !Array.isArray(events) || !events.length) return 0;
  if (!hasTable(db, 'print_events')) return 0;
  const now = options.now || new Date().toISOString();
  const upsertFilament = typeof options.upsertFilament === 'function' ? options.upsertFilament : null;
  const hasPrinterId = hasColumn(db, 'print_events', 'printer_id');
  const hasEventFilaments = hasTable(db, 'print_event_filaments') && hasTable(db, 'filaments');
  const hasEventParts = hasTable(db, 'print_event_parts') && hasTable(db, 'parts');
  const hasDeductedFlag = hasEventParts && hasColumn(db, 'print_event_parts', 'stock_deducted');

  return db.transaction(() => {
    const findEvent = db.prepare(`
      SELECT 1 FROM print_events
      WHERE model_id = ? AND printed_at = ? AND outcome = ? AND quantity = ? AND IFNULL(notes, '') = IFNULL(?, '')
    `);
    const insertEvent = db.prepare(`
      INSERT INTO print_events (model_id, printed_at, outcome, quantity, notes, created_at${hasPrinterId ? ', printer_id' : ''})
      VALUES (?, ?, ?, ?, ?, ?${hasPrinterId ? ', ?' : ''})
    `);
    const linkFilament = hasEventFilaments
      ? db.prepare('INSERT OR IGNORE INTO print_event_filaments (event_id, filament_id) VALUES (?, ?)')
      : null;
    const linkPart = hasEventParts
      ? db.prepare(hasDeductedFlag
        ? 'INSERT OR IGNORE INTO print_event_parts (event_id, part_id, quantity, name, stock_deducted) VALUES (?, ?, ?, ?, 0)'
        : 'INSERT OR IGNORE INTO print_event_parts (event_id, part_id, quantity, name) VALUES (?, ?, ?, ?)')
      : null;

    let added = 0;
    for (const event of events) {
      if (!event || typeof event !== 'object' || !event.printed_at) continue;
      const printedAt = isoOr(event.printed_at, now);
      const outcome = printEvents.normalizeOutcome(event.outcome);
      const quantity = printEvents.normalizeQuantity(event.quantity);
      const notes = cleanText(event.notes);
      if (findEvent.get(id, printedAt, outcome, quantity, notes)) continue;

      const values = [id, printedAt, outcome, quantity, notes, isoOr(event.created_at, now)];
      if (hasPrinterId) {
        values.push(findPrinterId(db, event.printer_nickname, event.printer_manufacturer, event.printer_model));
      }
      const eventId = insertEvent.run(...values).lastInsertRowid;
      added++;

      if (linkFilament && upsertFilament && Array.isArray(event.filaments)) {
        for (const filament of event.filaments) {
          const filamentId = upsertFilament(filament);
          if (filamentId) linkFilament.run(eventId, filamentId);
        }
      }
      if (linkPart && Array.isArray(event.parts)) {
        for (const part of event.parts) {
          if (!part || typeof part !== 'object') continue;
          const { id: partId } = ensurePart(db, part, 0);
          if (!partId) continue;
          linkPart.run(eventId, partId, cleanInt(part.quantity, 1, 1), cleanText(part.name));
        }
      }
    }

    if (added) printEvents.refreshPrintDerivedFields(db, id);
    return added;
  })();
}

module.exports = {
  importLibraryCatalog,
  importModelPrintEvents,
  importPrinters,
  importParts,
  importSlicers
};
