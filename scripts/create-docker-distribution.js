#!/usr/bin/env node
// Cross-platform script to create Docker distribution package for Printventory

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const packageJson = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const version = packageJson.version;

const distDir = 'dist';
const dockerDistDir = path.join(distDir, `printventory-docker-${version}`);
const dockerDistZip = path.join(distDir, `printventory-docker-${version}.zip`);

console.log(`Creating Docker distribution for Printventory ${version}...`);

// Create distribution directory
if (!fs.existsSync(distDir)) {
  fs.mkdirSync(distDir, { recursive: true });
}
if (fs.existsSync(dockerDistDir)) {
  fs.rmSync(dockerDistDir, { recursive: true, force: true });
}
fs.mkdirSync(dockerDistDir, { recursive: true });

// Files to copy
const filesToCopy = [
  'Dockerfile',
  'docker-compose.yml',
  'docker-entrypoint.sh',
  '.dockerignore',
  'package.json',
  'package-lock.json',
  'main.js',
  'db-repair.js',
  'bundle-keys.js',
  'zip-extract.js',
  'preload.js',
  'input-dialog-preload.js',
  'input-dialog.html',
  'renderer.js',
  'notes-markdown.js',
  'dedup-preferred.js',
  'organize-library.js',
  'organize-library-ui.js',
  'organize-library.css',
  'notes-markdown.css',
  'printer-manager.js',
  'printer-discovery.js',
  'slicer-detect.js',
  'printer-management.js',
  'printer-management.css',
  'parts-stock.js',
  'parts-stock.css',
  'index.html',
  'favicon.ico',
  'manifest.webmanifest',
  'sw.js',
  'pwa.js',
  'mobile-ui.js',
  'mobile-ui.css',
  'styles.css',
  'theme.css',
  'preview-wall.css',
  'thumbnail-progress.css',
  'thumbnail-progress.js',
  'server-bridge.js',
  'scan-worker.js',
  'scan-skip.js',
  'slicer-launch.js',
  'slicer-protocol.js',
  'library-context.js',
  'folder-tags.js',
  'stl-sanity.js',
  'thumbnail-skip.js',
  'ai-rate-limit.js',
  'support-logs.js',
  'support-webhook.json',
  'parse-worker.js',
  'preview-3mf-worker-node.js',
  'threemf-loader-simple.js',
  'threemf-mesh-extract.js',
  'preview.js',
  'query-builder.js',
  'aitagging.js',
  'thumbnail-compress.js',
  'extract-lys-preview.js',
  'parse-lys-geometry.js',
  'parse-lyl-scene.js',
  'step-assembly.js',
  'slicer.js',
  'guide.js',
  'search.js',
  'grid-refresh.js',
  'sidebar-layout.js',
  'folder-tree.js',
  'folder-tree-lib.js',
  'filament.js',
  'print-events.js',
  'scheduled-backup.js',
  'db-compact.js',
  'db-compact-worker.js',
  'print-history.js',
  'spoolman.js',
  'mcp-server.js',
  'missing-thumbnails-query.js',
  'primary-thumbnails-query.js',
  'delete-model-file.js',
  'flatten-3mf-stl.js',
  'thumbnail-worker.js',
  'server-tls.js',
  'server-auth.js',
  'login.html',
  'extension-inbox.js'
];

// Copy files
console.log('Copying files...');
const missingFiles = filesToCopy.filter((file) => !fs.existsSync(file));
if (missingFiles.length) {
  console.error('Missing required files for Docker distribution:');
  missingFiles.forEach((file) => console.error(`  - ${file}`));
  process.exit(1);
}
filesToCopy.forEach((file) => {
  fs.copyFileSync(file, path.join(dockerDistDir, file));
});

// Copy assets
console.log('Copying assets...');
['*.png', '*.jpg', '*.bmp'].forEach(pattern => {
  try {
    const files = fs.readdirSync('.').filter(f => f.match(new RegExp(pattern.replace('*', '.*'))));
    files.forEach(file => {
      fs.copyFileSync(file, path.join(dockerDistDir, file));
    });
  } catch (err) {
    // Ignore errors
  }
});

if (fs.existsSync('helper')) {
  console.log('Copying helper directory...');
  fs.cpSync('helper', path.join(dockerDistDir, 'helper'), { recursive: true });
}

// Copy guide directory
if (fs.existsSync('guide')) {
  console.log('Copying guide directory...');
  fs.cpSync('guide', path.join(dockerDistDir, 'guide'), { recursive: true });
}

// Copy vendor (3D loaders, parse-worker importScripts)
if (fs.existsSync('vendor')) {
  console.log('Copying vendor directory...');
  fs.cpSync('vendor', path.join(dockerDistDir, 'vendor'), { recursive: true });
}

// Create README
const readmeContent = `# Printventory Docker Distribution

This package contains everything needed to run Printventory in server mode using Docker.

## Quick Start

1. **Extract this archive:**
   \`\`\`bash
   unzip printventory-docker-*.zip
   cd printventory-docker-*
   \`\`\`

2. **Build and run with Docker Compose:**
   \`\`\`bash
   docker-compose up -d
   \`\`\`

3. **Access the server:**
   Open your browser to: http://localhost:5000 (or https:// if you enable TLS)

## HTTPS in Docker (optional)

Use **Settings → HTTPS / SSL** in the web UI to point at custom PEM files, generate a self-signed cert, or request Let's Encrypt. Issued/generated certs are stored in the data volume (\`./data\`).

Let's Encrypt HTTP-01 needs the hostname reachable on **port 80** — publish \`80:80\` in compose. The app still serves on port 5000 (\`https://\` / \`wss://\`).

Environment variables \`PRINTVENTORY_TLS_CERT\` and \`PRINTVENTORY_TLS_KEY\` still override the UI (mount PEMs and point the vars at them). If you terminate TLS on Traefik/Caddy/nginx instead, leave TLS unset and configure **WebSocket upgrade** on the proxy.

## Password (optional)

Anyone who can reach the port has full control unless you set a password. Set \`PRINTVENTORY_PASSWORD\` (or \`PRINTVENTORY_PASSWORD_FILE\` for a Docker secret), or use **Settings → Password & API Token** in the web UI. MCP clients then need an API token.

## Alternative: Build and Run Manually

\`\`\`bash
# Build the image
docker build -t printventory:latest .

# Run the container
docker run -d \\
  --name printventory-server \\
  -p 5000:5000 \\
  -v printventory-data:/root/.config/printventory \\
  --restart unless-stopped \\
  printventory:latest
\`\`\`

## Network Shares

To access network shares, mount them into the container. See the main README.md for detailed instructions.

## Documentation

For complete documentation, see:
- Main README.md (included in full distribution)
- Docker section in application Help > Server Mode Info

## Support

For issues or questions, please refer to the main project repository.
`;

fs.writeFileSync(path.join(dockerDistDir, 'README.md'), readmeContent);

// Create zip archive
console.log('Creating zip archive...');
try {
  // Try using native zip command (Unix) or PowerShell (Windows)
  if (process.platform === 'win32') {
    // Use PowerShell Compress-Archive
    if (fs.existsSync(dockerDistZip)) {
      fs.unlinkSync(dockerDistZip);
    }
    execSync(`powershell -Command "Compress-Archive -Path '${dockerDistDir}\\*' -DestinationPath '${dockerDistZip}' -Force"`, { stdio: 'inherit' });
  } else {
    // Use zip command
    execSync(`cd ${dockerDistDir} && zip -r ../printventory-docker-${version}.zip .`, { stdio: 'inherit' });
  }
} catch (err) {
  console.error('Error creating zip archive:', err.message);
  console.log('Files are ready in:', dockerDistDir);
  console.log('Please create the zip archive manually.');
  process.exit(1);
}

const stats = fs.statSync(dockerDistZip);
const sizeMB = (stats.size / (1024 * 1024)).toFixed(2);

console.log('');
console.log('✓ Docker distribution created successfully!');
console.log(`  Location: ${dockerDistZip}`);
console.log(`  Size: ${sizeMB} MB`);
console.log('');
console.log('To distribute:');
console.log(`  1. Upload ${path.basename(dockerDistZip)} to your release page`);
console.log('  2. Users can extract and run: docker-compose up -d');






