'use strict';

const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const Database = require('better-sqlite3');

function tableCounts(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").pluck().all();
  return JSON.stringify(tables.map((name) => [
    name,
    db.prepare(`SELECT COUNT(*) FROM "${name.replace(/"/g, '""')}"`).pluck().get()
  ]));
}

function removeDbFiles(filePath) {
  for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(filePath + suffix, { force: true });
}

// VACUUM INTO leaves the free pages out, so the backup is only as large as the real data.
function writeVerifiedBackup(db, backupPath, journalMode) {
  const partialPath = `${backupPath}.partial`;
  removeDbFiles(partialPath);
  try {
    db.prepare('VACUUM INTO ?').run(partialPath);
    const copy = new Database(partialPath, { fileMustExist: true });
    try {
      // VACUUM INTO always writes a rollback-journal file; keep the mode of the original.
      copy.pragma(`journal_mode = ${journalMode}`);
      if (copy.pragma('integrity_check', { simple: true }) !== 'ok' || tableCounts(copy) !== tableCounts(db)) {
        throw new Error('The safety backup did not match the database, so nothing was changed.');
      }
    } finally {
      copy.close();
    }
    // VACUUM INTO does not flush its output to disk.
    const fd = fs.openSync(partialPath, 'r+');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    removeDbFiles(backupPath);
    fs.renameSync(partialPath, backupPath);
  } catch (error) {
    try { removeDbFiles(partialPath); } catch (_) { /* report the original error */ }
    throw error;
  }
}

function compact({ dbPath, backupPath }) {
  const sizeBefore = fs.statSync(dbPath).size;
  const db = new Database(dbPath, { fileMustExist: true, timeout: 15000 });
  try {
    const journalMode = db.pragma('journal_mode', { simple: true });
    writeVerifiedBackup(db, backupPath, journalMode);
    db.exec('VACUUM');
    // In WAL mode the main file only shrinks at a checkpoint.
    if (journalMode === 'wal') db.pragma('wal_checkpoint(TRUNCATE)');
    if (db.pragma('quick_check', { simple: true }) !== 'ok') {
      throw new Error(`The database failed its check after compacting. Restore the backup at ${backupPath}.`);
    }
  } finally {
    db.close();
  }
  return { sizeBefore, sizeAfter: fs.statSync(dbPath).size, backupPath, backupSize: fs.statSync(backupPath).size };
}

try {
  parentPort.postMessage({ ok: true, result: compact(workerData) });
} catch (error) {
  parentPort.postMessage({ ok: false, error: error && error.message ? error.message : String(error) });
}
