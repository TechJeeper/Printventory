'use strict';

/**
 * Archives the library can look inside.
 *
 * - .zip is read with node-stream-zip (see zip-extract.js); this module only lists entries for it.
 * - .rar and .7z are read with 7-Zip compiled to WebAssembly (the 7z-wasm package), so no native
 *   binary is needed on any platform or in Docker. When that package is not installed, .rar / .7z
 *   simply report as unsupported.
 *
 * Library paths for archive entries keep the zip form: `C:\lib\pack.rar::folder/part.stl`.
 * This module takes no locks: callers serialize work per archive (zip-extract withZipFileLock).
 * It only needs Node built-ins so the scan worker can load it from app.asar.unpacked.
 */

const fs = require('fs');
const path = require('path');

const ZIP_ARCHIVE_EXTENSIONS = Object.freeze(['.zip']);
const SEVEN_ZIP_ARCHIVE_EXTENSIONS = Object.freeze(['.rar', '.7z']);
const ALL_ARCHIVE_EXTENSIONS = Object.freeze([...ZIP_ARCHIVE_EXTENSIONS, ...SEVEN_ZIP_ARCHIVE_EXTENSIONS]);

// 7-Zip would otherwise wait on stdin for a password; a wrong one makes encrypted archives fail fast.
const NO_PASSWORD_SWITCH = '-pprintventory-no-password';

let extraModuleDirs = [];
let sevenZipFactory;
let sevenZipLoadError = null;

/** Extension of the archive itself (the part before `::` for entry paths), lower case. */
function archiveExtension(filePath) {
  if (!filePath || typeof filePath !== 'string') return '';
  const archivePart = filePath.includes('::') ? filePath.split('::')[0] : filePath;
  return path.extname(archivePart).toLowerCase();
}

function isZipArchivePath(filePath) {
  return ZIP_ARCHIVE_EXTENSIONS.includes(archiveExtension(filePath));
}

function isSevenZipArchivePath(filePath) {
  return SEVEN_ZIP_ARCHIVE_EXTENSIONS.includes(archiveExtension(filePath));
}

/** Any archive extension we know about, whether or not its reader is installed. */
function isArchivePath(filePath) {
  return ALL_ARCHIVE_EXTENSIONS.includes(archiveExtension(filePath));
}

/** Extra node_modules folders to try for 7z-wasm (packaged builds, worker threads). */
function setModuleSearchPaths(dirs) {
  extraModuleDirs = (Array.isArray(dirs) ? dirs : [dirs]).filter((d) => typeof d === 'string' && d);
  if (!sevenZipFactory) {
    sevenZipFactory = undefined;
    sevenZipLoadError = null;
  }
}

function loadSevenZipFactory() {
  if (sevenZipFactory !== undefined) return sevenZipFactory;
  const candidates = ['7z-wasm'];
  for (const dir of extraModuleDirs) candidates.push(path.join(dir, '7z-wasm'));
  const resourcesPath = process.resourcesPath;
  if (resourcesPath) {
    candidates.push(path.join(resourcesPath, 'app.asar.unpacked', 'node_modules', '7z-wasm'));
    candidates.push(path.join(resourcesPath, 'app', 'node_modules', '7z-wasm'));
  }
  candidates.push(path.resolve(__dirname, '..', 'node_modules', '7z-wasm'));
  for (const candidate of candidates) {
    try {
      const mod = require(candidate);
      const factory = typeof mod === 'function' ? mod : (mod && typeof mod.default === 'function' ? mod.default : null);
      if (factory) {
        sevenZipFactory = factory;
        return factory;
      }
    } catch (error) {
      sevenZipLoadError = error;
    }
  }
  sevenZipFactory = null;
  return null;
}

/** True when .rar / .7z can be read (7z-wasm is installed). */
function isSevenZipAvailable() {
  return !!loadSevenZipFactory();
}

/** Archive extensions this install can open. */
function supportedArchiveExtensions() {
  return isSevenZipAvailable() ? ALL_ARCHIVE_EXTENSIONS.slice() : ZIP_ARCHIVE_EXTENSIONS.slice();
}

function isSupportedArchivePath(filePath) {
  return supportedArchiveExtensions().includes(archiveExtension(filePath));
}

function unsupportedArchiveError(archivePath) {
  const ext = archiveExtension(archivePath) || 'this archive type';
  const err = new Error(`Reading ${ext} archives needs the 7z-wasm package, which is not installed.`);
  err.code = 'ARCHIVE_FORMAT_UNAVAILABLE';
  if (sevenZipLoadError) err.cause = sevenZipLoadError;
  return err;
}

function normalizeEntryName(name) {
  return String(name || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

/**
 * Run one 7-Zip command in a fresh WASM instance with the archive's folder mounted read-only
 * at /src (and optionally a real output folder at /dest). Returns { code, out, err, sz }.
 */
async function runSevenZip(archivePath, buildArgs, { destDir } = {}) {
  const factory = loadSevenZipFactory();
  if (!factory) throw unsupportedArchiveError(archivePath);
  const out = [];
  const err = [];
  const sz = await factory({
    print: (line) => out.push(line),
    printErr: (line) => err.push(line)
  });
  sz.FS.mkdir('/src');
  sz.FS.mount(sz.NODEFS, { root: path.dirname(path.resolve(archivePath)) }, '/src');
  if (destDir) {
    sz.FS.mkdir('/dest');
    sz.FS.mount(sz.NODEFS, { root: path.resolve(destDir) }, '/dest');
  }
  const archiveArg = '/src/' + path.basename(archivePath);
  // On Node the 7z-wasm build sets process.exitCode to 7-Zip's exit status, which would leak into
  // the app (or the scan worker) exit code after e.g. one unreadable archive. Put it back.
  const savedExitCode = process.exitCode;
  let code;
  try {
    code = sz.callMain(buildArgs(archiveArg));
  } catch (error) {
    // Emscripten reports exit() as a thrown ExitStatus.
    code = error && typeof error.status === 'number' ? error.status : 2;
    if (!(error && typeof error.status === 'number')) err.push(error && error.message ? error.message : String(error));
  } finally {
    process.exitCode = savedExitCode;
  }
  return { code: typeof code === 'number' ? code : 0, out, err, sz };
}

function sevenZipFailure(archivePath, action, result) {
  const detail = result.err.filter(Boolean).slice(-3).join(' ').trim();
  const err = new Error(`Could not ${action} ${path.basename(archivePath)}${detail ? `: ${detail}` : ''}`);
  err.code = 'ARCHIVE_READ_FAILED';
  return err;
}

function parseSevenZipTime(value) {
  // "2024-05-01 13:45:12" (optionally with fractional seconds); 7-Zip prints local time.
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(value || ''));
  if (!m) return 0;
  const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
  return Number.isFinite(t) ? t : 0;
}

/** Parse `7z l -slt -ba` output into entries. */
function parseSevenZipListing(lines) {
  const entries = [];
  let current = null;
  for (const rawLine of lines) {
    // Progress text redrawn with backspaces can be glued to the front of a line; keep what follows it.
    const line = String(rawLine || '').replace(/^.*[\b\r]/, '');
    const m = /^([A-Za-z][A-Za-z ]*?) = (.*)$/.exec(line);
    if (!m) continue;
    const key = m[1];
    const value = m[2];
    if (key === 'Path') {
      current = { name: normalizeEntryName(value), size: 0, isDirectory: false, time: 0 };
      entries.push(current);
    } else if (current) {
      if (key === 'Size') current.size = Number(value) || 0;
      else if (key === 'Folder') current.isDirectory = value.trim() === '+';
      else if (key === 'Attributes' && /^D|\bD\b/.test(value.trim()) && !current.isDirectory) current.isDirectory = true;
      else if (key === 'Modified') current.time = parseSevenZipTime(value);
      else if (key === 'Encrypted') current.encrypted = value.trim() === '+';
    }
  }
  return entries.filter((e) => e.name);
}

async function listSevenZipEntries(archivePath) {
  const result = await runSevenZip(archivePath, (arc) => ['l', '-slt', '-ba', '-bsp0', '-sccUTF-8', NO_PASSWORD_SWITCH, arc]);
  if (result.code >= 2) throw sevenZipFailure(archivePath, 'read', result);
  return parseSevenZipListing(result.out);
}

async function listZipEntries(archivePath) {
  const StreamZip = require('node-stream-zip');
  const zip = new StreamZip.async({ file: archivePath });
  try {
    const entries = await zip.entries();
    return Object.values(entries).map((e) => ({
      name: normalizeEntryName(e.name),
      size: e.size,
      isDirectory: !!e.isDirectory,
      time: e.time ? Number(e.time) : 0
    }));
  } finally {
    await zip.close().catch(() => {});
  }
}

/**
 * Entries of any supported archive, keyed by entry name (same shape callers used from
 * node-stream-zip: { name, size, isDirectory, time }).
 */
async function listArchiveEntries(archivePath) {
  if (!fs.existsSync(archivePath)) {
    const err = new Error(`ENOENT: no such file or directory, open '${archivePath}'`);
    err.code = 'ENOENT';
    throw err;
  }
  const list = isSevenZipArchivePath(archivePath)
    ? await listSevenZipEntries(archivePath)
    : await listZipEntries(archivePath);
  const byName = {};
  for (const entry of list) byName[entry.name] = entry;
  return byName;
}

function findArchiveEntry(entries, entryPath) {
  if (!entries || !entryPath) return null;
  const wanted = normalizeEntryName(entryPath);
  if (entries[wanted]) return entries[wanted];
  for (const entry of Object.values(entries)) {
    if (entry && !entry.isDirectory && normalizeEntryName(entry.name) === wanted) return entry;
  }
  return null;
}

/** One file from a .rar / .7z as a Buffer. */
async function extractSevenZipEntryBuffer(archivePath, entryPath) {
  const wanted = normalizeEntryName(entryPath);
  if (!wanted) throw new Error('Archive entry path is required');
  if (!fs.existsSync(archivePath)) {
    const err = new Error(`ENOENT: no such file or directory, open '${archivePath}'`);
    err.code = 'ENOENT';
    throw err;
  }
  // -spd: take the entry name literally (no wildcard matching on [ ] * ?).
  const result = await runSevenZip(archivePath, (arc) => ['x', arc, '-o/out', '-y', '-bsp0', '-spd', '-sccUTF-8', NO_PASSWORD_SWITCH, '--', wanted]);
  const outPath = '/out/' + wanted;
  let data = null;
  try {
    data = result.sz.FS.readFile(outPath);
  } catch (_) {
    data = null;
  }
  if (!data) {
    if (result.code >= 2) throw sevenZipFailure(archivePath, 'extract from', result);
    throw new Error(`Archive entry not found: ${entryPath}`);
  }
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

/** Join an entry path onto a folder, refusing entries that would land outside it (zip-slip). */
function resolveEntryDestination(destinationPath, entryPath) {
  const root = path.resolve(destinationPath);
  const target = path.resolve(root, String(entryPath || '').replace(/^[\\/]+/, ''));
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  if (target !== root && !target.startsWith(rootWithSep)) {
    throw new Error(`Refusing to extract outside the destination folder: ${entryPath}`);
  }
  return target;
}

/**
 * Extract every file of a .rar / .7z into destRoot, keeping folders. Files that already exist are
 * left alone. skipEntry(name) can exclude entries (e.g. macOS resource forks).
 * Returns { extracted, skipped }.
 */
async function extractSevenZipArchiveTo(archivePath, destRoot, { skipEntry } = {}) {
  const entries = Object.values(await listArchiveEntries(archivePath)).filter((e) => !e.isDirectory);
  const wanted = [];
  let skipped = 0;
  for (const entry of entries) {
    if (typeof skipEntry === 'function' && skipEntry(entry.name)) continue;
    const target = resolveEntryDestination(destRoot, entry.name); // throws on ../ entries
    if (fs.existsSync(target)) {
      skipped++;
      continue;
    }
    wanted.push(entry.name);
  }
  if (!wanted.length) return { extracted: 0, skipped };
  await fs.promises.mkdir(destRoot, { recursive: true });
  // One pass over the archive, so a solid .7z / .rar is decompressed once. Names go straight in
  // as arguments (no OS command-line limit inside WASM); -aos never overwrites an existing file.
  const result = await runSevenZip(
    archivePath,
    (arc) => ['x', arc, '-o/dest', '-aos', '-y', '-bsp0', '-spd', '-sccUTF-8', NO_PASSWORD_SWITCH, '--', ...wanted],
    { destDir: destRoot }
  );
  if (result.code >= 2) throw sevenZipFailure(archivePath, 'extract', result);
  let extracted = 0;
  for (const name of wanted) {
    if (fs.existsSync(resolveEntryDestination(destRoot, name))) extracted++;
  }
  return { extracted, skipped };
}

module.exports = {
  ZIP_ARCHIVE_EXTENSIONS,
  SEVEN_ZIP_ARCHIVE_EXTENSIONS,
  ALL_ARCHIVE_EXTENSIONS,
  archiveExtension,
  isArchivePath,
  isZipArchivePath,
  isSevenZipArchivePath,
  isSupportedArchivePath,
  isSevenZipAvailable,
  supportedArchiveExtensions,
  setModuleSearchPaths,
  listArchiveEntries,
  findArchiveEntry,
  extractSevenZipEntryBuffer,
  extractSevenZipArchiveTo,
  resolveEntryDestination,
  parseSevenZipListing
};
