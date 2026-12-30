#!/usr/bin/env node
// Install the Electron binary without electron/install.js.
//
// Electron's own installer unzips with @electron-internal/extract-zip, a native
// module that dies with "Illegal instruction" on x64 CPUs without AVX2 (issue #144).
// This does the same job with a pure-JS unzip. It is a no-op when Electron is
// already installed, so it is safe to run on every server start.
const fs = require('fs');
const path = require('path');
const StreamZip = require('node-stream-zip');

const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;

const PLATFORM_PATHS = {
  linux: 'electron',
  win32: 'electron.exe',
  darwin: 'Electron.app/Contents/MacOS/Electron'
};

function isInstalled(electronDir, version, platformPath) {
  try {
    return (
      fs.readFileSync(path.join(electronDir, 'dist', 'version'), 'utf8').trim().replace(/^v/, '') === version &&
      fs.readFileSync(path.join(electronDir, 'path.txt'), 'utf8') === platformPath &&
      fs.existsSync(path.join(electronDir, 'dist', platformPath))
    );
  } catch {
    return false;
  }
}

// node-stream-zip rejects entries that escape the target, but it drops Unix modes
// and writes symlinks as plain files, so both are restored here.
async function extractZip(zipPath, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const zip = new StreamZip.async({ file: zipPath });
  try {
    await zip.extract(null, dir);
    if (process.platform === 'win32') return;
    for (const entry of Object.values(await zip.entries())) {
      if (entry.isDirectory) continue;
      const mode = entry.attr >>> 16;
      const target = path.join(dir, entry.name);
      if ((mode & S_IFMT) === S_IFLNK) {
        const link = fs.readFileSync(target, 'utf8');
        fs.unlinkSync(target);
        fs.symlinkSync(link, target);
      } else if (mode & 0o777) {
        fs.chmodSync(target, mode & 0o777);
      }
    }
  } finally {
    await zip.close();
  }
}

async function main() {
  if (process.env.ELECTRON_OVERRIDE_DIST_PATH) return;

  const electronDir = path.dirname(require.resolve('electron/package.json'));
  const { version } = require('electron/package.json');
  const platformPath = PLATFORM_PATHS[process.platform];
  if (!platformPath) throw new Error(`Unsupported platform: ${process.platform}`);
  if (isInstalled(electronDir, version, platformPath)) return;

  console.log(`Installing Electron ${version} (${process.platform}-${process.arch})...`);
  const { downloadArtifact } = await import('@electron/get');
  const zipPath = await downloadArtifact({
    version,
    artifactName: 'electron',
    platform: process.platform,
    arch: process.arch,
    cacheRoot: process.env.electron_config_cache,
    checksums: require('electron/checksums.json')
  });

  const dist = path.join(electronDir, 'dist');
  fs.rmSync(path.join(electronDir, 'path.txt'), { force: true });
  fs.rmSync(dist, { recursive: true, force: true });
  await extractZip(zipPath, dist);
  // Written last: Electron treats path.txt as "install finished".
  fs.writeFileSync(path.join(electronDir, 'path.txt'), platformPath);
  console.log('Electron installed.');
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Electron install failed:', err.stack || err);
    process.exit(1);
  });
}

module.exports = { extractZip, isInstalled };
