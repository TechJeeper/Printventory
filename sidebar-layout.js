/**
 * Sidebar layout: pin search / sort / folders; collapse the long filter stack
 * behind "More filters". Auto-collapse again when model details open.
 * Also owns drag-resize for the sidebar and Folders panels, persisting widths.
 */
(function () {
  const DETAIL_IDS = ['model-details', 'bundle-details', 'multi-edit-panel'];
  const SIDEBAR_SETTING = 'sidebarWidth';
  const FOLDER_SETTING = 'folderTreeWidth';
  const SIDEBAR_MIN = 280;
  const SIDEBAR_MAX = 640;
  const SIDEBAR_DEFAULT = 350;
  const FOLDER_MIN = 180;
  const FOLDER_MAX = 560;
  const FOLDER_DEFAULT = 280;

  // The compact brand appears only once the tall logo (#sidebar-brand-hero) has scrolled out of
  // view; a fixed 64px threshold showed both at once while the logo's lower half was still on screen.
  // Hysteresis avoids flicker at the threshold; CSS transitions handle the fade.
  const BRAND_SHOW_FALLBACK = 64;
  // Small: showing/hiding the compact bar changes the pin height by ~52px and scroll anchoring moves
  // scrollTop the same way, which already keeps it from flickering at the threshold.
  const BRAND_HYSTERESIS = 2;

  function brandThresholds(root) {
    const hero = document.getElementById('sidebar-brand-hero');
    // Bottom of the logo block in the sidebar's scroll coordinates (0 when hidden)
    const heroBottom = hero && hero.offsetParent
      ? hero.getBoundingClientRect().bottom - root.getBoundingClientRect().top + root.scrollTop
      : 0;
    const showAt = heroBottom > 0 ? Math.max(BRAND_SHOW_FALLBACK, heroBottom) : BRAND_SHOW_FALLBACK;
    return { showAt, hideAt: Math.max(0, showAt - BRAND_HYSTERESIS) };
  }

  let expanded = false;
  let observer = null;
  let sidebarWidth = SIDEBAR_DEFAULT;
  let folderTreeWidth = FOLDER_DEFAULT;
  let brandScrollBound = false;
  let brandRaf = 0;
  let brandCompact = false;

  function sidebar() {
    return document.querySelector('.sidebar');
  }

  function updateBrandShrink() {
    const root = sidebar();
    if (!root) return;
    const brand = document.getElementById('sidebar-brand');
    if (!brand) return;

    const forced = root.classList.contains('details-open');
    let next = brandCompact;
    if (forced) {
      next = true;
    } else {
      const { showAt, hideAt } = brandThresholds(root);
      if (brandCompact && root.scrollTop <= hideAt) {
        next = false;
      } else if (!brandCompact && root.scrollTop >= showAt) {
        next = true;
      }
    }

    if (next === brandCompact && root.classList.contains('brand-compact') === next) {
      brand.setAttribute('aria-hidden', next ? 'false' : 'true');
      return;
    }

    brandCompact = next;
    root.classList.toggle('brand-compact', next);
    brand.setAttribute('aria-hidden', next ? 'false' : 'true');
  }

  function onBrandScroll() {
    if (brandRaf) return;
    brandRaf = requestAnimationFrame(() => {
      brandRaf = 0;
      updateBrandShrink();
    });
  }

  function bindBrandShrink(root) {
    if (!root || brandScrollBound) return;
    brandScrollBound = true;
    root.addEventListener('scroll', onBrandScroll, { passive: true });
    updateBrandShrink();
  }

  function clamp(n, min, max) {
    return Math.min(max, Math.max(min, n));
  }

  function parseWidth(value, fallback) {
    const n = parseInt(value, 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  }

  function applySidebarWidth(px) {
    sidebarWidth = clamp(Math.round(px), SIDEBAR_MIN, SIDEBAR_MAX);
    document.documentElement.style.setProperty('--sidebar-width', `${sidebarWidth}px`);
  }

  function applyFolderTreeWidth(px, extraMax) {
    const max = extraMax != null ? Math.min(FOLDER_MAX, extraMax) : FOLDER_MAX;
    folderTreeWidth = clamp(Math.round(px), FOLDER_MIN, Math.max(FOLDER_MIN, max));
    document.documentElement.style.setProperty('--folder-tree-width', `${folderTreeWidth}px`);
  }

  function persistWidth(key, px) {
    try {
      window.electron?.saveSetting?.(key, String(px));
    } catch (_) { /* ignore */ }
  }

  function bindResize(handle, options) {
    if (!handle || handle.dataset.resizeBound) return;
    if (document.body.classList.contains('mobile-ui')) return;
    handle.dataset.resizeBound = '1';
    handle.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startWidth = options.getStartWidth();
      handle.classList.add('is-active');
      document.body.classList.add('is-panel-resizing');
      function onMouseMove(ev) {
        options.onMove(startWidth + (ev.clientX - startX));
      }
      function onMouseUp() {
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);
        handle.classList.remove('is-active');
        document.body.classList.remove('is-panel-resizing');
        options.onEnd();
      }
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    });
  }

  function popoverMaxWidth() {
    const pop = document.getElementById('folder-tree-popover');
    if (!pop || pop.classList.contains('hidden')) return FOLDER_MAX;
    const left = pop.getBoundingClientRect().left;
    return Math.min(FOLDER_MAX, Math.max(FOLDER_MIN, window.innerWidth - left - 8));
  }

  function bindResizeHandles() {
    bindResize(document.getElementById('sidebar-resize-handle'), {
      getStartWidth: () => sidebarWidth,
      onMove: (next) => applySidebarWidth(next),
      onEnd: () => persistWidth(SIDEBAR_SETTING, sidebarWidth)
    });
    const onFolderMove = (next) => applyFolderTreeWidth(next, popoverMaxWidth());
    const onFolderEnd = () => persistWidth(FOLDER_SETTING, folderTreeWidth);
    bindResize(document.getElementById('folder-rail-resize-handle'), {
      getStartWidth: () => folderTreeWidth,
      onMove: (next) => applyFolderTreeWidth(next),
      onEnd: onFolderEnd
    });
    bindResize(document.getElementById('folder-tree-resize-handle'), {
      getStartWidth: () => folderTreeWidth,
      onMove: onFolderMove,
      onEnd: onFolderEnd
    });
  }

  async function loadSavedWidths() {
    try {
      const savedSidebar = await window.electron?.getSetting?.(SIDEBAR_SETTING);
      if (savedSidebar) applySidebarWidth(parseWidth(savedSidebar, SIDEBAR_DEFAULT));
    } catch (_) { /* ignore */ }
    try {
      const savedFolder = await window.electron?.getSetting?.(FOLDER_SETTING);
      if (savedFolder) applyFolderTreeWidth(parseWidth(savedFolder, FOLDER_DEFAULT));
    } catch (_) { /* ignore */ }
  }

  function detailsAreOpen() {
    const multi = document.getElementById('multi-edit-panel');
    if (multi && !multi.classList.contains('hidden')) return true;
    const bundle = document.getElementById('bundle-details');
    if (bundle && !bundle.classList.contains('hidden')) return true;
    const details = document.getElementById('model-details');
    if (!details || details.classList.contains('hidden')) return false;
    const path = document.getElementById('path-tree-container')?.getAttribute('data-file-path');
    return Boolean(path);
  }

  function applyExpanded(next) {
    expanded = !!next;
    const root = sidebar();
    if (root) root.classList.toggle('filters-expanded', expanded);
    const toggle = document.getElementById('filter-stack-toggle');
    if (toggle) {
      toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      const label = toggle.querySelector('.filter-stack-toggle-label');
      const chevron = toggle.querySelector('.filter-stack-toggle-chevron');
      if (label) label.textContent = expanded ? 'Filters' : 'More filters';
      if (chevron) chevron.textContent = expanded ? '▾' : '▸';
    }
  }

  function sync() {
    const root = sidebar();
    if (!root) return;
    const open = detailsAreOpen();
    root.classList.toggle('details-open', open);
    if (open && expanded) applyExpanded(false);
    updateBrandShrink();
  }

  function onToggleClick(e) {
    e.preventDefault();
    applyExpanded(!expanded);
  }

  function observe() {
    if (observer) observer.disconnect();
    observer = new MutationObserver(() => {
      const root = sidebar();
      if (!root) return;
      const open = detailsAreOpen();
      const wasOpen = root.classList.contains('details-open');
      root.classList.toggle('details-open', open);
      if (open && !wasOpen) applyExpanded(false);
      updateBrandShrink();
    });
    DETAIL_IDS.forEach((id) => {
      const el = document.getElementById(id);
      if (el) observer.observe(el, { attributes: true, attributeFilter: ['class'] });
    });
    const pathTree = document.getElementById('path-tree-container');
    if (pathTree) observer.observe(pathTree, { attributes: true, attributeFilter: ['data-file-path'] });
    sync();
  }

  async function init() {
    const toggle = document.getElementById('filter-stack-toggle');
    if (toggle && !toggle.dataset.sidebarLayoutBound) {
      toggle.dataset.sidebarLayoutBound = '1';
      toggle.addEventListener('click', onToggleClick);
    }
    applyExpanded(false);
    observe();
    bindResizeHandles();
    bindBrandShrink(sidebar());
    await loadSavedWidths();
    if (!window._sidebarDetailsResizeBound) {
      window._sidebarDetailsResizeBound = true;
      window.addEventListener('resize', () => {
        const root = sidebar();
        updateBrandShrink();
        if (!root || !detailsAreOpen()) return;
        const panel = DETAIL_IDS
          .map((id) => document.getElementById(id))
          .find((el) => el && !el.classList.contains('hidden'));
        if (!panel) return;
        const sidebarBox = root.getBoundingClientRect();
        const panelBox = panel.getBoundingClientRect();
        if (panelBox.top >= sidebarBox.bottom - 24) {
          panel.scrollIntoView({ block: 'nearest' });
        }
      });
    }
  }

  window.SidebarLayout = {
    init,
    sync,
    setExpanded: applyExpanded,
    collapseFiltersForDetails() {
      applyExpanded(false);
      sync();
    },
    getFolderTreeWidth() {
      return folderTreeWidth;
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
