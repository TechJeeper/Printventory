'use strict';

// Compacting the library database (VACUUM). The heavy work runs in db-compact-worker.js so the
// main process stays responsive; the gate below keeps other database work out while it runs.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');

const MB = 1024 * 1024;
const SUGGEST_MIN_FREE_BYTES = 500 * MB;
const SUGGEST_MIN_FREE_RATIO = 0.25;
const DISK_MARGIN_BYTES = 64 * MB;
const DEFAULT_DRAIN_MS = 5000;
const BACKUP_FILE_NAME = 'printventory-before-compact.db';

function readSpaceInfo(db) {
  const pageSize = db.pragma('page_size', { simple: true });
  const pageCount = db.pragma('page_count', { simple: true });
  const freePages = db.pragma('freelist_count', { simple: true });
  const totalBytes = pageSize * pageCount;
  const freeBytes = pageSize * freePages;
  return { totalBytes, freeBytes, usedBytes: totalBytes - freeBytes };
}

function shouldSuggestCompact({ totalBytes, freeBytes }) {
  return freeBytes >= SUGGEST_MIN_FREE_BYTES && freeBytes > totalBytes * SUGGEST_MIN_FREE_RATIO;
}

function formatBytes(bytes) {
  if (bytes >= 1024 * MB) return `${(bytes / (1024 * MB)).toFixed(1)} GB`;
  return `${Math.ceil(bytes / MB)} MB`;
}

function backupPathFor(dbPath) {
  return path.join(path.dirname(dbPath), BACKUP_FILE_NAME);
}

// Where SQLite puts the temporary copy VACUUM builds.
function sqliteTempDir() {
  if (process.platform === 'win32') return os.tmpdir();
  const candidates = [process.env.SQLITE_TMPDIR, process.env.TMPDIR, '/var/tmp', '/usr/tmp', '/tmp'];
  for (const dir of candidates) {
    if (!dir) continue;
    try {
      fs.accessSync(dir, fs.constants.W_OK | fs.constants.X_OK);
      return dir;
    } catch (_) { /* try the next one */ }
  }
  return os.tmpdir();
}

// Next to the database: the backup plus the WAL/rollback journal. In the temp folder: one more copy.
function diskNeeds(usedBytes, dbDir, tempDir, sameVolume) {
  if (sameVolume) return [{ dir: dbDir, bytes: usedBytes * 3 + DISK_MARGIN_BYTES }];
  return [
    { dir: dbDir, bytes: usedBytes * 2 + DISK_MARGIN_BYTES },
    { dir: tempDir, bytes: usedBytes + DISK_MARGIN_BYTES }
  ];
}

async function assertDiskSpace(dbPath, usedBytes) {
  const dbDir = path.dirname(dbPath);
  const tempDir = sqliteTempDir();
  let needs;
  try {
    const [a, b] = await Promise.all([fs.promises.stat(dbDir), fs.promises.stat(tempDir)]);
    needs = diskNeeds(usedBytes, dbDir, tempDir, a.dev === b.dev);
  } catch (_) {
    needs = diskNeeds(usedBytes, dbDir, tempDir, false);
  }
  for (const need of needs) {
    let available;
    try {
      const stats = await fs.promises.statfs(need.dir);
      available = stats.bavail * stats.bsize;
    } catch (_) {
      continue; // Some network shares cannot report free space; SQLite rolls back if it runs out.
    }
    if (available < need.bytes) {
      throw new Error(
        `Not enough disk space. Compacting needs about ${formatBytes(need.bytes)} free on the drive holding ${need.dir}, which has ${formatBytes(available)}.`
      );
    }
  }
}

// Counts work in progress, and lets one exclusive task wait for it and hold back anything new.
function createDbGate() {
  const running = new Map();
  let activePromise = null;

  function begin(label) {
    running.set(label, (running.get(label) || 0) + 1);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      const left = running.get(label) - 1;
      if (left > 0) running.set(label, left);
      else running.delete(label);
    };
  }

  async function track(label, fn) {
    const end = begin(label);
    try {
      return await fn();
    } finally {
      end();
    }
  }

  // Resolves once no exclusive task is running, whether or not that task succeeded.
  async function whenIdle() {
    while (activePromise) await activePromise.catch(() => {});
  }

  function runExclusive(task, { busyReasons = () => [], drainMs = DEFAULT_DRAIN_MS } = {}) {
    if (activePromise) return Promise.reject(new Error('The database is already being compacted.'));
    const run = (async () => {
      const deadline = Date.now() + drainMs;
      for (;;) {
        const busy = [...busyReasons(), ...running.keys()];
        if (!busy.length) break;
        if (Date.now() >= deadline) {
          throw new Error(`Printventory is still busy (${busy.join(', ')}). Let it finish, then try again.`);
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return task();
    })();
    activePromise = run.finally(() => { activePromise = null; });
    return activePromise;
  }

  return {
    begin,
    track,
    whenIdle,
    runExclusive,
    get active() { return activePromise !== null; }
  };
}

function runCompactWorker(dbPath, backupPath) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'db-compact-worker.js'), {
      workerData: { dbPath, backupPath }
    });
    let outcome = null;
    worker.on('message', (message) => { outcome = message; });
    worker.on('error', reject);
    // Settle on exit, so the worker's connection is closed before anything else touches the file.
    worker.on('exit', (code) => {
      if (outcome && outcome.ok) resolve(outcome.result);
      else reject(new Error(outcome ? outcome.error : `Compacting stopped unexpectedly (exit code ${code})`));
    });
  });
}

module.exports = {
  readSpaceInfo,
  shouldSuggestCompact,
  formatBytes,
  backupPathFor,
  diskNeeds,
  assertDiskSpace,
  createDbGate,
  runCompactWorker
};
