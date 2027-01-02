# Printventory Server Mode Docker Image
# better-sqlite3 13+ ships Node-API prebuilt binaries, so nothing is compiled here.
FROM node:22-trixie-slim

# Install system dependencies
RUN apt-get update && apt-get install -y \
    # Xvfb for headless display support
    xvfb \
    # Session bus so Electron/Chromium stops spamming dbus connection errors
    dbus \
    # Chromium dependencies for Puppeteer
    chromium \
    chromium-sandbox \
    # Additional dependencies
    ca-certificates \
    fonts-liberation \
    libappindicator3-1 \
    libasound2 \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libc6 \
    libcairo2 \
    libcups2 \
    libdbus-1-3 \
    libexpat1 \
    libfontconfig1 \
    libgbm1 \
    libgcc1 \
    libglib2.0-0 \
    libgtk-3-0 \
    libnspr4 \
    libnss3 \
    libpango-1.0-0 \
    libpangocairo-1.0-0 \
    libstdc++6 \
    libx11-6 \
    libx11-xcb1 \
    libxcb1 \
    libxcomposite1 \
    libxcursor1 \
    libxdamage1 \
    libxext6 \
    libxfixes3 \
    libxi6 \
    libxrandr2 \
    libxrender1 \
    libxss1 \
    libxtst6 \
    lsb-release \
    wget \
    xdg-utils \
    && rm -rf /var/lib/apt/lists/*

# Set working directory
WORKDIR /app

# Copy package files and scripts
COPY package*.json ./
COPY scripts/ ./scripts/

# Set environment variables for npm and electron
# Explicitly disable proxy settings that might interfere with Docker builds
ENV HTTP_PROXY=""
ENV HTTPS_PROXY=""
ENV http_proxy=""
ENV https_proxy=""
ENV NO_PROXY="*"
ENV no_proxy="*"
# Configure npm to handle network issues better with retries
ENV npm_config_fetch_retries=10
ENV npm_config_fetch_retry_mintimeout=20000
ENV npm_config_fetch_retry_maxtimeout=120000
ENV npm_config_fetch_timeout=300000
# Configure electron to download directly without proxy
ENV ELECTRON_GET_USE_PROXY=false
ENV ELECTRON_BUILDER_CACHE=/tmp/.electron-builder-cache
# Use electron mirror (optional - uncomment to use a specific mirror)
# ENV ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/

# Install npm dependencies (including devDependencies for Electron)
# --ignore-scripts: no dependency needs a native build
RUN npm config set proxy null && \
    npm config set https-proxy null && \
    npm config set registry https://registry.npmjs.org/ && \
    npm install --ignore-scripts || \
    (echo "First install attempt failed, retrying..." && \
     sleep 10 && \
     npm install --ignore-scripts) || \
    (echo "Second install attempt failed, retrying with clean cache..." && \
     npm cache clean --force && \
     sleep 10 && \
     npm install --ignore-scripts) && \
    npm cache clean --force

# Fail the build if the prebuilt SQLite module does not load on this platform
RUN node -e "new (require('better-sqlite3'))(':memory:').close()"

# Install the Electron binary into the image. --ignore-scripts skips it above, and
# Electron would otherwise download and unzip itself on first start with a native
# extractor that crashes on CPUs without AVX2 (issue #144).
RUN node scripts/install-electron.js && \
    test -x node_modules/electron/dist/electron && \
    rm -rf /root/.cache/electron

# Copy application files
COPY main.js db-repair.js bundle-keys.js zip-extract.js archive-formats.js preload.js input-dialog-preload.js input-dialog.html renderer.js notes-markdown.js dedup-preferred.js organize-library.js organize-library-ui.js organize-library.css index.html styles.css theme.css notes-markdown.css preview-wall.css thumbnail-progress.css thumbnail-progress.js ./
COPY printer-manager.js printer-discovery.js slicer-detect.js printer-management.js printer-management.css parts-stock.js parts-stock.css ./
COPY manifest.webmanifest sw.js pwa.js mobile-ui.js mobile-ui.css ./
COPY server-bridge.js scan-worker.js scan-skip.js parse-worker.js scheduled-backup.js db-compact.js db-compact-worker.js missing-thumbnails-query.js primary-thumbnails-query.js delete-model-file.js flatten-3mf-stl.js thumbnail-worker.js ./
COPY slicer-launch.js slicer-protocol.js library-context.js folder-tags.js stl-sanity.js thumbnail-skip.js ai-rate-limit.js support-logs.js support-webhook.json ./
COPY helper/ ./helper/
COPY preview-3mf-worker-node.js threemf-loader-simple.js threemf-mesh-extract.js ./
COPY preview.js query-builder.js aitagging.js slicer.js guide.js search.js grid-refresh.js thumbnail-compress.js filament.js print-events.js library-import.js print-history.js spoolman.js ./
COPY folder-tree-lib.js folder-tree.js sidebar-layout.js mcp-server.js server-tls.js server-auth.js login.html extension-inbox.js inbox-upload-lib.js ./
COPY collections.js saved-searches.js parent-safety.js path-display.js semantic-search.js geometry-fingerprint.js query-builder-filters.js dedup-ignores.js move-detect.js soft-delete.js undo-stack.js print-stats.js print-queue.js gcode-index.js filament-cost.js maintenance-notify.js ./
COPY toast.js toast.css jobs-panel.js jobs-panel.css theme-mode.js shortcuts.js command-palette.js command-palette.css grid-keyboard.js empty-state.js empty-state.css inbox-upload.js inbox-upload.css collections-ui.js collections-ui.css saved-searches-ui.js print-queue-ui.js print-queue-ui.css print-stats-ui.js feature-panels-ui.js feature-panels-ui.css ./
COPY extract-lys-preview.js extract-f3d-preview.js extract-chitubox-preview.js extract-voxl-preview.js parse-lys-geometry.js parse-lyl-scene.js step-assembly.js ./
COPY vendor/ ./vendor/
COPY favicon.ico ./
COPY *.png *.jpg *.bmp ./
COPY guide/ ./guide/

# Fail the build if required app modules were omitted from COPY above
RUN for f in db-repair.js bundle-keys.js zip-extract.js archive-formats.js thumbnail-compress.js threemf-mesh-extract.js print-events.js library-import.js folder-tree-lib.js mcp-server.js server-tls.js server-auth.js login.html extension-inbox.js inbox-upload-lib.js sidebar-layout.js folder-tree.js extract-lys-preview.js extract-f3d-preview.js extract-chitubox-preview.js extract-voxl-preview.js parse-lys-geometry.js parse-lyl-scene.js step-assembly.js manifest.webmanifest sw.js pwa.js mobile-ui.js mobile-ui.css theme.css notes-markdown.js notes-markdown.css dedup-preferred.js organize-library.js organize-library-ui.js organize-library.css printer-manager.js printer-discovery.js slicer-detect.js printer-management.js printer-management.css parts-stock.js parts-stock.css scheduled-backup.js db-compact.js db-compact-worker.js missing-thumbnails-query.js primary-thumbnails-query.js delete-model-file.js scan-skip.js slicer-launch.js slicer-protocol.js helper/printventory-helper.js helper/install-bundle.js library-context.js folder-tags.js grid-refresh.js stl-sanity.js thumbnail-skip.js ai-rate-limit.js support-logs.js support-webhook.json input-dialog-preload.js input-dialog.html collections.js saved-searches.js parent-safety.js path-display.js semantic-search.js geometry-fingerprint.js query-builder-filters.js dedup-ignores.js move-detect.js soft-delete.js undo-stack.js print-stats.js print-queue.js gcode-index.js filament-cost.js maintenance-notify.js inbox-upload.js inbox-upload.css toast.js jobs-panel.js saved-searches-ui.js collections-ui.js print-queue-ui.js print-stats-ui.js feature-panels-ui.js; do \
      test -f "$f" || (echo "Missing required app file: $f" >&2; exit 1); \
    done

# Copy entrypoint script (shared runner lives under scripts/, copied earlier)
COPY docker-entrypoint.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/docker-entrypoint.sh /app/scripts/run-server.sh

# Set environment variables
ENV DISPLAY=:99
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
# Disable dconf / dbus fatal warnings in headless Docker (session bus started in entrypoint)
ENV DCONF_DISABLE=1
ENV GIO_USE_VFS=local
ENV GIO_USE_VOLUME_MONITOR=unix
ENV DBUS_FATAL_WARNINGS=0

# Expose port 5000
EXPOSE 5000

# Set entrypoint
ENTRYPOINT ["docker-entrypoint.sh"]

# Default command
CMD ["--server"]

