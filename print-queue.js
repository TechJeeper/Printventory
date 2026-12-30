'use strict';

const printEvents = require('./print-events');

const BOARD_COLUMNS = Object.freeze(['want', 'queued', 'printing', 'printed', 'failed']);
const COLUMNS = BOARD_COLUMNS;

function hasColumn(db, table, column) {
  try {
    return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
  } catch (_) {
    return false;
  }
}

function deletedFilter(db, alias = '') {
  const prefix = alias ? `${alias}.` : '';
  if (hasColumn(db, 'models', 'deleted_at')) {
    return ` AND ${prefix}deleted_at IS NULL`;
  }
  return '';
}

const PART_COLUMNS = `id, filePath, fileName, designer, parentModel, bundleKey, bundleLabel,
  COALESCE(NULLIF(print_status, ''), 'unprinted') AS print_status, print_count,
  CASE WHEN thumbnail IS NOT NULL AND thumbnail != '' AND thumbnail != '3d.png' THEN 1 ELSE 0 END AS hasThumbnail`;

function bundleKeyOf(part) {
  return String(part.filePath || '').includes('::') ? String(part.bundleKey || '').trim().toLowerCase() : '';
}

function parentKeyOf(value) {
  return String(value || '').trim().toLocaleLowerCase();
}

/**
 * One card per project, placed where its work currently is. Parts that are done
 * or untouched never hide parts that still need attention.
 */
function projectColumn(parts) {
  const present = new Set(parts.map((p) => p.print_status));
  return ['printing', 'queued', 'want', 'failed', 'printed'].find((s) => present.has(s)) || null;
}

/** Every part on the board, plus the untouched siblings of any project on it. */
function loadBoardParts(db) {
  const filter = deletedFilter(db);
  const parts = new Map();
  const add = (rows) => { for (const row of rows) parts.set(row.id, row); };

  add(db.prepare(`
    SELECT ${PART_COLUMNS} FROM models
    WHERE print_status IN ('want', 'queued', 'printing', 'printed', 'failed') ${filter}
  `).all());

  const wantedParents = new Set([...parts.values()].map((p) => parentKeyOf(p.parentModel)).filter(Boolean));
  if (wantedParents.size) {
    // Match in JS: SQLite only folds case for ASCII names.
    const names = db.prepare("SELECT DISTINCT parentModel FROM models WHERE parentModel IS NOT NULL AND parentModel != ''")
      .pluck().all().filter((name) => wantedParents.has(parentKeyOf(name)));
    add(db.prepare(`
      SELECT ${PART_COLUMNS} FROM models
      WHERE parentModel IN (SELECT value FROM json_each(?)) ${filter}
    `).all(JSON.stringify(names)));
  }

  const bundleKeys = new Set([...parts.values()].filter(bundleKeyOf).map((p) => p.bundleKey));
  if (bundleKeys.size) {
    add(db.prepare(`
      SELECT ${PART_COLUMNS} FROM models
      WHERE bundleKey IN (SELECT value FROM json_each(?)) ${filter}
    `).all(JSON.stringify([...bundleKeys])));
  }
  return [...parts.values()];
}

/**
 * Board of cards per column. Grouping matches the library grid: archive first,
 * then parent model, and a group needs at least two parts.
 */
function getQueueBoard(db, { limitPerColumn = 200 } = {}) {
  const limit = Math.max(1, Math.min(Number(limitPerColumn) || 200, 2000));
  const cards = [];

  const groupBy = (parts, prefix, keyOf, labelOf) => {
    const groups = new Map();
    const rest = [];
    for (const part of parts) {
      const key = keyOf(part);
      if (!key) { rest.push(part); continue; }
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(part);
    }
    for (const [key, members] of groups) {
      if (members.length < 2) { rest.push(...members); continue; }
      cards.push({ key: `${prefix}:${key}`, label: labelOf(members[0]), isProject: true, parts: members });
    }
    return rest;
  };

  let rest = groupBy(loadBoardParts(db), 'bundle', bundleKeyOf, (p) => (
    p.bundleLabel || String(p.filePath).split('::')[0].split(/[\\/]/).pop()
  ));
  rest = groupBy(rest, 'parent', (p) => parentKeyOf(p.parentModel), (p) => String(p.parentModel).trim());
  for (const part of rest) {
    cards.push({ key: `model:${part.id}`, label: part.fileName || part.filePath, isProject: false, parts: [part] });
  }

  const byName = (a, b) => String(a || '').localeCompare(String(b || ''), undefined, { numeric: true, sensitivity: 'base' });
  const board = {};
  const totals = {};
  for (const status of BOARD_COLUMNS) board[status] = [];
  for (const card of cards) {
    const column = projectColumn(card.parts);
    if (!column) continue; // pulled in as a sibling, nothing on the board
    card.parts.sort((a, b) => byName(a.fileName, b.fileName));
    card.printedCount = card.parts.filter((p) => p.print_status === 'printed').length;
    board[column].push(card);
  }
  for (const status of BOARD_COLUMNS) {
    totals[status] = board[status].length;
    board[status].sort((a, b) => byName(a.label, b.label));
    board[status] = board[status].slice(0, limit);
  }
  return { board, totals };
}

function filamentTotalsPerColumn(db) {
  const out = { want: 0, queued: 0, printing: 0, printed: 0, failed: 0 };
  const filter = deletedFilter(db, 'm');
  for (const status of BOARD_COLUMNS) {
    try {
      const row = db.prepare(`
        SELECT COUNT(mf.filament_id) AS filamentLinks
        FROM models m
        LEFT JOIN model_filaments mf ON mf.model_id = m.id
        WHERE COALESCE(m.print_status, 'unprinted') = ?
        ${filter}
      `).get(status);
      out[status] = Number(row?.filamentLinks) || 0;
    } catch (_) {
      out[status] = 0;
    }
  }
  return out;
}

/**
 * Move model to printing. Does not invent a successful print event unless logStub is set.
 */
function startPrint(db, modelId, options = {}) {
  const id = Number(modelId);
  if (!Number.isInteger(id) || id <= 0) throw new Error('Invalid model id');
  const printerIdRaw = options.printerId ?? options.printer_id;
  const printerId = printerIdRaw != null && Number(printerIdRaw) > 0 ? Number(printerIdRaw) : null;

  const model = db.prepare('SELECT id, print_status FROM models WHERE id = ?').get(id);
  if (!model) throw new Error('Model not found');

  const updated = printEvents.setPrintStatus(db, { modelId: id, printStatus: 'printing' });

  if (options.logStub) {
    try {
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO print_events (model_id, printed_at, outcome, quantity, notes, created_at, printer_id)
        VALUES (?, ?, 'cancelled', 1, ?, ?, ?)
      `).run(id, now, 'Started from queue', now, printerId);
    } catch (_) { /* print_events may lack printer_id in older DBs */ }
  }

  return { ok: true, model: updated, modelId: id, status: 'printing', printerId };
}

/**
 * Set each part's status in one transaction. Returns the previous statuses in the
 * same shape, so passing them back undoes the move, plus the updated print fields.
 */
function setStatuses(db, items) {
  if (!Array.isArray(items) || !items.length) throw new Error('No models to move');
  return db.transaction(() => {
    const previous = [];
    const models = [];
    const read = db.prepare("SELECT COALESCE(NULLIF(print_status, ''), 'unprinted') AS status FROM models WHERE id = ?");
    for (const item of items) {
      const modelId = Number(item?.modelId);
      if (!printEvents.PRINT_STATUSES.includes(item?.status)) throw new Error('Invalid print status');
      const row = Number.isInteger(modelId) ? read.get(modelId) : null;
      if (!row) throw new Error('Model not found');
      previous.push({ modelId, status: row.status });
      models.push(printEvents.setPrintStatus(db, { modelId, printStatus: item.status }));
    }
    return { previous, models };
  })();
}

module.exports = {
  BOARD_COLUMNS,
  COLUMNS,
  getQueueBoard,
  filamentTotalsPerColumn,
  startPrint,
  setStatuses
};
