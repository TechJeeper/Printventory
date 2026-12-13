// search.js
// This file provides functions to combine search term with the filters.
// It returns a set of filtered models and offers an initializer to add
// event listeners to the new search bar in the filter menu.

console.log('[search.js] Script loading...');

// Global variable to store the last non-empty search term
let lastSearchTerm = "";
// Flag to track if a filtering operation is in progress
let isFilteringInProgress = false;
// Generation counter so a filter change during progressive load wins over stale "rest" response
let searchGeneration = 0;

/** All-fields search includes notes unless the sidebar checkbox is off. Missing control means include. */
function searchIncludeNotesChecked() {
  const el = document.getElementById("search-include-notes");
  if (!el) return true;
  return !!el.checked;
}

function filterValueList(primaryArr, legacyStr) {
  const out = [];
  if (Array.isArray(primaryArr)) {
    for (const x of primaryArr) {
      if (x != null && String(x).trim() !== "") out.push(String(x).trim());
    }
  }
  if (!out.length && legacyStr != null && String(legacyStr).trim() !== "") {
    out.push(String(legacyStr).trim());
  }
  return out;
}

/** Snapshot of sidebar / query-builder filters (same atoms as View Entire Library). */
function getCurrentLibraryFilters() {
  const designer = document.getElementById("designer-select")?.value || "";
  const license = document.getElementById("license-select")?.value || "";
  const parentModel = document.getElementById("parent-select")?.value || "";
  const printStatus = document.getElementById("printed-select")?.value || "all";
  const newStatus = document.getElementById("new-select")?.value || "all";
  const favoriteStatus = document.getElementById("favorite-select")?.value || "all";
  const ratingStatus = document.getElementById("rating-select")?.value || "all";
  const ratingMinStatus = document.getElementById("rating-min-select")?.value || "all";
  const tagFilter = document.getElementById("tag-filter")?.value || "";
  const filamentFilter = document.getElementById("filament-filter")?.value || "";
  const fileType = document.getElementById("filetype-select")?.value || "";

  const filters = {
    designerInverted: window.invertedFilters?.designer || false,
    dateAdded: window.dateAddedFilter || null,
    licenseInverted: window.invertedFilters?.license || false,
    parentModelInverted: window.invertedFilters?.parentModel || false,
    printed: printStatus === "all" ? undefined : printStatus,
    isNew: newStatus === "all" ? undefined : newStatus,
    favorite: favoriteStatus === "all" ? undefined : favoriteStatus,
    rating: ratingStatus === "all" ? undefined : ratingStatus,
    ratingMin: ratingMinStatus === "all" ? undefined : ratingMinStatus,
    tagInverted: window.invertedFilters?.tag || false,
    filamentInverted: window.invertedFilters?.filament || false,
    fileType,
    searchInverted: window.invertedFilters?.search || false,
    directory: window.currentDirectoryFilter
  };
  if (typeof window.queryBuilderAppendExtendedFilterFields === "function") {
    window.queryBuilderAppendExtendedFilterFields(filters);
  } else {
    const searchInputValue = (document.getElementById("search-filter-input")?.value || "").trim();
    const resolvedSearchTerm = searchInputValue || lastSearchTerm || "";
    filters.designer = designer;
    filters.license = license;
    filters.parentModel = parentModel;
    filters.tag = tagFilter;
    if (filamentFilter) filters.filament = filamentFilter;
    filters.search = resolvedSearchTerm;
  }
  filters.searchIncludeNotes = searchIncludeNotesChecked();
  const collectionFilter = document.getElementById('collection-filter')?.value || '';
  if (collectionFilter) filters.collectionId = Number(collectionFilter);
  else if (window.activeCollectionId) filters.collectionId = Number(window.activeCollectionId);

  const numeric = {
    sizeGt: numFilterVal('filter-size-gt'),
    dateAddedWithinDays: numFilterVal('filter-date-within-days'),
    printCountGt: numFilterVal('filter-print-count-gt'),
    ratingGte: numFilterVal('filter-rating-gte'),
    lastPrintedBefore: document.getElementById('filter-last-printed-before')?.value || null
  };
  if (window._savedSearchNumeric && typeof window._savedSearchNumeric === 'object') {
    Object.assign(numeric, window._savedSearchNumeric);
  }
  Object.keys(numeric).forEach((k) => {
    if (numeric[k] == null || numeric[k] === '') delete numeric[k];
  });
  if (Object.keys(numeric).length) {
    filters.sizeGt = numeric.sizeGt;
    filters.dateAddedWithinDays = numeric.dateAddedWithinDays;
    filters.printCountGt = numeric.printCountGt;
    filters.ratingGte = numeric.ratingGte;
    filters.lastPrintedBefore = numeric.lastPrintedBefore;
    filters.numeric = numeric;
  }
  return filters;
}

function numFilterVal(id) {
  const el = document.getElementById(id);
  if (!el || el.value === '' || el.value == null) return null;
  const n = Number(el.value);
  return Number.isFinite(n) ? n : null;
}

function libraryFiltersAreActive(filters) {
  const f = filters || getCurrentLibraryFilters();
  if (!f) return false;
  if (filterValueList(f.designers, f.designer).length) return true;
  if (filterValueList(f.licenses, f.license).length) return true;
  if (filterValueList(f.parentModels, f.parentModel).length) return true;
  if (Array.isArray(f.tags) ? f.tags.length : f.tag) return true;
  if (Array.isArray(f.filaments) ? f.filaments.length : f.filament) return true;
  if (f.printed) return true;
  if (f.isNew && f.isNew !== "all") return true;
  if (f.favorite && f.favorite !== "all") return true;
  if (f.rating && f.rating !== "all") return true;
  if (f.ratingMin && f.ratingMin !== "all") return true;
  if (f.fileType) return true;
  if (f.directory) return true;
  if (f.dateAdded) return true;
  if (Array.isArray(f.searchTokens) && f.searchTokens.length) return true;
  if (Array.isArray(f.searchClauses) && f.searchClauses.length) return true;
  if (f.search && String(f.search).trim()) return true;
  if (f.collectionId) return true;
  if (f.sizeGt != null || f.dateAddedWithinDays != null || f.printCountGt != null || f.ratingGte != null || f.lastPrintedBefore) return true;
  return false;
}

function describeLibraryFilters(filters) {
  const f = filters || getCurrentLibraryFilters();
  if (!f) return "";
  const parts = [];
  const designers = filterValueList(f.designers, f.designer);
  if (designers.length) parts.push(`Designer: ${designers.join(", ")}`);
  const licenses = filterValueList(f.licenses, f.license);
  if (licenses.length) parts.push(`License: ${licenses.join(", ")}`);
  const parents = filterValueList(f.parentModels, f.parentModel);
  if (parents.length) parts.push(`Parent: ${parents.join(", ")}`);
  const tags = Array.isArray(f.tags) ? f.tags : (f.tag ? [f.tag] : []);
  if (tags.length) parts.push(`Tag: ${tags.join(", ")}`);
  const filamentIds = Array.isArray(f.filaments) ? f.filaments : (f.filament ? [f.filament] : []);
  if (filamentIds.length) {
    const labels = filamentIds.map((id) => {
      const key = String(id);
      return (window.filamentLabelById && window.filamentLabelById[key]) || key;
    });
    parts.push(`Filament: ${labels.join(", ")}`);
  }
  if (f.printed && f.printed !== "all") parts.push((window.PrintHistory && window.PrintHistory.filterLabel(f.printed)) || f.printed);
  if (f.isNew === "new") parts.push("New");
  if (f.isNew === "not-new") parts.push("Not new");
  if (f.favorite === "favorited") parts.push("Favorites");
  if (f.favorite === "not-favorited") parts.push("Not favorited");
  if (f.rating && f.rating !== "all") parts.push(f.rating === "unrated" ? "Unrated" : `Rating ${f.rating}`);
  if (f.ratingMin && f.ratingMin !== "all") parts.push(`Rating ≥ ${f.ratingMin}`);
  if (f.fileType) parts.push(`Type: ${f.fileType}`);
  if (f.directory) {
    const bits = String(f.directory).split(/[/\\]/).filter(Boolean);
    parts.push(`Folder: ${bits[bits.length - 1] || f.directory}`);
  }
  if (f.collectionId) parts.push(`Collection #${f.collectionId}`);
  if (f.sizeGt != null) parts.push(`Size > ${f.sizeGt}`);
  if (f.dateAddedWithinDays != null) parts.push(`Added ≤ ${f.dateAddedWithinDays}d`);
  if (f.printCountGt != null) parts.push(`Prints > ${f.printCountGt}`);
  if (f.ratingGte != null) parts.push(`Rating ≥ ${f.ratingGte}`);
  if (f.lastPrintedBefore) parts.push(`Last printed before ${f.lastPrintedBefore}`);
  if (f.dateAdded) parts.push("Date added");
  const notesOffLabel = searchSummaryOmitsNotes(f) ? " · notes off" : "";
  if (Array.isArray(f.searchTokens) && f.searchTokens.length) parts.push(`Query${notesOffLabel}`);
  else if (Array.isArray(f.searchClauses) && f.searchClauses.length) parts.push(`Search${notesOffLabel}`);
  else if (f.search && String(f.search).trim()) parts.push(`Search: ${String(f.search).trim()}${notesOffLabel}`);
  return parts.join(" · ");
}

/** True when an all-fields search is active and the notes checkbox is off. */
function searchSummaryOmitsNotes(filters) {
  if (searchIncludeNotesChecked()) return false;
  const f = filters || {};
  const tokens = Array.isArray(f.searchTokens) ? f.searchTokens : [];
  if (tokens.some((t) => t && t.t === "clause" && (!t.field || t.field === "all"))) return true;
  const clauses = Array.isArray(f.searchClauses) ? f.searchClauses : [];
  if (clauses.some((c) => c && (!c.field || c.field === "all"))) return true;
  if (!tokens.length && !clauses.length && f.search && String(f.search).trim()) return true;
  return false;
}

// Optional overrides: { limit, offset } for progressive load when clearing filters (Server/Docker)
async function getCombinedFilteredModels(overrides = {}) {
  const sortSelect = document.getElementById("sort-select");
  const sortOption = sortSelect ? sortSelect.value : "date-desc";
  const filters = getCurrentLibraryFilters();
  filters.sortOption = sortOption;

  if (libraryFiltersAreActive(filters) && window.viewingEntireLibrary) {
    window.viewingEntireLibrary = false;
    console.log("Reset viewingEntireLibrary flag due to active filters");
  }

  if (overrides.limit != null) filters.limit = overrides.limit;
  if (overrides.offset != null) filters.offset = overrides.offset;

  try {
    const models = await window.electron.getModelsFiltered(filters);
    return models;
  } catch (error) {
    console.error("Error fetching filtered models:", error);
    return [];
  }
}

function setLibrarySelectValue(id, value) {
  const el = document.getElementById(id);
  if (el) el.value = value;
}

/** Reset sidebar / query-builder filters to the unfiltered library. */
function clearAllLibraryFilters() {
  setLibrarySelectValue("designer-select", "");
  setLibrarySelectValue("license-select", "");
  setLibrarySelectValue("parent-select", "");
  setLibrarySelectValue("printed-select", "all");
  setLibrarySelectValue("new-select", "all");
  setLibrarySelectValue("favorite-select", "all");
  setLibrarySelectValue("rating-select", "all");
  setLibrarySelectValue("rating-min-select", "all");
  setLibrarySelectValue("tag-filter", "");
  setLibrarySelectValue("filament-filter", "");
  setLibrarySelectValue("filetype-select", "");
  if (typeof window.queryBuilderClearAllMultiChips === "function") {
    window.queryBuilderClearAllMultiChips();
  }
  if (typeof window.clearSearchClauseList === "function") {
    window.clearSearchClauseList();
  }
  const searchInput = document.getElementById("search-filter-input");
  const clearSearchButton = document.getElementById("clear-filter-search-button");
  if (searchInput) searchInput.value = "";
  if (clearSearchButton) clearSearchButton.style.display = "none";
  window.currentDirectoryFilter = "";
  window.dateAddedFilter = null;
  window._lastDateAddedFilter = null;
  lastSearchTerm = "";
  resetCurrentFilterPanelShell();
  if (window.invertedFilters) {
    window.invertedFilters.tag = false;
    window.invertedFilters.filament = false;
    window.invertedFilters.designer = false;
    window.invertedFilters.license = false;
    window.invertedFilters.parentModel = false;
    window.invertedFilters.search = false;
  }
  const invertBtn = document.getElementById("invert-filter-button");
  if (invertBtn) {
    invertBtn.classList.remove("active");
    invertBtn.title = "Invert the current filter (NOT equal instead of equal)";
  }
  window.viewingEntireLibrary = true;
}

function yieldForProgressiveLibraryLoad() {
  return new Promise((r) => {
    if (typeof requestIdleCallback !== "undefined") {
      requestIdleCallback(() => r(), { timeout: 100 });
    } else {
      setTimeout(r, 48);
    }
  });
}

function syncSelectionAfterFilteredLoad(models) {
  if (typeof window.syncSelectionWithFilteredModels !== "function") return;
  window.syncSelectionWithFilteredModels(models);
  requestAnimationFrame(() => {
    if (typeof window.syncSelectionWithFilteredModels === "function") {
      window.syncSelectionWithFilteredModels(models);
    }
  });
}

async function performCombinedSearch(options) {
  const force = !!(options && options.force);
  // Background refreshes keep the user's place. Rendering the short first page collapses the grid.
  const preserveScroll = !!(options && options.preserveScroll);
  const scrollGrid = preserveScroll ? document.querySelector(".file-grid") : null;
  const savedScrollTop = scrollGrid ? scrollGrid.scrollTop : 0;
  const shownCount = scrollGrid && Array.isArray(scrollGrid.currentModels) ? scrollGrid.currentModels.length : 0;
  let scrollRestored = !scrollGrid;
  let renderedCount = 0;
  const holdProgressivePage = window.gridRefresh && window.gridRefresh.shouldHoldProgressiveRender
    ? window.gridRefresh.shouldHoldProgressiveRender
    : function (keep, modelsLength, shown, pageComplete) {
        return !!(keep && !pageComplete && modelsLength < shown);
      };
  const renderPage = async (models, done) => {
    if (myGeneration && searchGeneration !== myGeneration) return;
    if (holdProgressivePage(preserveScroll, models.length, shownCount, done)) return;
    await window.renderFiles(models);
    renderedCount = models.length;
    if (!scrollRestored) {
      scrollRestored = true;
      if (scrollGrid.scrollTop !== savedScrollTop) scrollGrid.scrollTop = savedScrollTop;
    }
  };
  let myGeneration = 0;
  try {
    if (isFilteringInProgress && !force) {
      console.log("Filtering operation already in progress, replacing it with the latest request");
    }

    myGeneration = ++searchGeneration;
    isFilteringInProgress = true;
    window._progressiveLibraryLoadActive = true;

    console.log("Performing combined search...", window.dateAddedFilter ? `dateAddedFilter: ${window.dateAddedFilter}` : "no dateAddedFilter");

    // CRITICAL: If dateAddedFilter was set but is now null, restore it
    // This prevents it from being cleared by other code
    if (!window.dateAddedFilter && window._lastDateAddedFilter) {
      console.warn("dateAddedFilter was cleared! Restoring from _lastDateAddedFilter:", window._lastDateAddedFilter);
      window.dateAddedFilter = window._lastDateAddedFilter;
    }

    const filtersActive = libraryFiltersAreActive();

    // When clearing filters (full library load), skip spinner so UI feels responsive
    if (filtersActive) {
      const spinner = document.getElementById("spinner");
      if (spinner) spinner.classList.remove("hidden");
      toggleFilterControls(false);
    }

    const viewLibMsg = document.getElementById("view-library-message");
    if (viewLibMsg) viewLibMsg.style.display = "none";

    // Filtered and unfiltered views both page in SQL. Tags/filaments are already in the WHERE clause.
    // Each later page doubles (up to the max) so a large library loads in a few round trips:
    // every page re-runs the query with a larger OFFSET and re-renders the grid.
    const PROGRESSIVE_INITIAL = 500;
    const PROGRESSIVE_CHUNK = 1200;
    const PROGRESSIVE_CHUNK_MAX = 9600;

    const filteredModels = await getCombinedFilteredModels({ limit: PROGRESSIVE_INITIAL });
    if (searchGeneration !== myGeneration) return;

    if (filteredModels.length === 0) {
      // Empty library is normal; do not reopen the onboarding welcome dialog here —
      // that caused a loop (dismiss → search → 0 models → showModal again).
      const emptyMsg = document.getElementById("view-library-message");
      if (emptyMsg) emptyMsg.style.display = "none";
      window._progressiveLibraryLoadActive = false;
      updateFilterIndicator(0);
      if (typeof window.showLibraryEmptyState === "function") {
        const filtersOn = typeof filtersActive === "boolean"
          ? filtersActive
          : !!(window.multiFilterChips && Object.values(window.multiFilterChips).some((a) => a && a.length));
        window.showLibraryEmptyState(!filtersOn);
      }
      await renderPage(filteredModels, true);
      if (filtersActive) syncSelectionAfterFilteredLoad(filteredModels);
      return;
    }
    if (typeof window.showLibraryEmptyState === "function") {
      window.showLibraryEmptyState(false);
    }

    updateFilterIndicator(filteredModels.length);
    await renderPage(filteredModels, filteredModels.length < PROGRESSIVE_INITIAL);
    if (searchGeneration !== myGeneration) return;

    if (filteredModels.length < PROGRESSIVE_INITIAL) {
      window._progressiveLibraryLoadActive = false;
      if (filtersActive) syncSelectionAfterFilteredLoad(filteredModels);
      return;
    }

    (async () => {
      try {
        let acc = filteredModels.slice();
        let offset = acc.length;
        let chunkLimit = PROGRESSIVE_CHUNK;
        while (true) {
          const chunk = await getCombinedFilteredModels({
            limit: chunkLimit,
            offset
          });
          if (searchGeneration !== myGeneration) return;
          if (!chunk || chunk.length === 0) break;
          acc = acc.concat(chunk);
          offset += chunk.length;
          updateFilterIndicator(acc.length);
          const lastPage = chunk.length < chunkLimit;
          await renderPage(acc, lastPage);
          if (lastPage) break;
          chunkLimit = Math.min(chunkLimit * 2, PROGRESSIVE_CHUNK_MAX);
          await yieldForProgressiveLibraryLoad();
        }
        if (searchGeneration !== myGeneration) return;
        if (renderedCount !== acc.length) await renderPage(acc, true);
        window._progressiveLibraryLoadActive = false;
        if (filtersActive) syncSelectionAfterFilteredLoad(acc);
      } catch (err) {
        console.error("Progressive library load failed:", err);
        if (searchGeneration === myGeneration) {
          window._progressiveLibraryLoadActive = false;
        }
      }
    })();
  } catch (error) {
    console.error("Error performing combined search:", error);
    if (myGeneration && searchGeneration === myGeneration) {
      window._progressiveLibraryLoadActive = false;
    }
  } finally {
    if (myGeneration && searchGeneration === myGeneration) {
      toggleFilterControls(true);
      const spinner = document.getElementById("spinner");
      if (spinner) spinner.classList.add("hidden");
      isFilteringInProgress = false;
    }
  }
}

/** Clears pill list and hides logic toolbar + clear button without removing persistent #current-filter children. */
function resetCurrentFilterPanelShell() {
  const panel = document.getElementById("current-filter");
  const body = document.getElementById("current-filter-body");
  const tb = document.getElementById("search-boolean-toolbar");
  const clearBtn = document.getElementById("clear-all-filters-button");
  if (body) body.innerHTML = "";
  if (tb) tb.hidden = true;
  if (clearBtn) clearBtn.hidden = true;
  if (panel) panel.classList.remove("visible");
}

// Function to update the filter indicator with active filters
function updateFilterIndicator(count) {
  const filterIndicator = document.getElementById("current-filter");
  const filterBody = document.getElementById("current-filter-body");
  if (!filterIndicator || !filterBody) return;
  
  // Get active filter values
  const designer = document.getElementById("designer-select")?.value || "";
  const license = document.getElementById("license-select")?.value || "";
  const parentModel = document.getElementById("parent-select")?.value || "";
  const printStatus = document.getElementById("printed-select")?.value || "all";
  const newStatus = document.getElementById("new-select")?.value || "all";
  const favoriteStatus = document.getElementById("favorite-select")?.value || "all";
  const ratingStatus = document.getElementById("rating-select")?.value || "all";
  const ratingMinStatus = document.getElementById("rating-min-select")?.value || "all";
  const tagFilter = document.getElementById("tag-filter")?.value || "";
  const filamentFilter = document.getElementById("filament-filter")?.value || "";
  const fileType = document.getElementById("filetype-select")?.value || "";
  const inverted = window.invertedFilters || {};
  const qbClauses =
    typeof window.queryBuilderHasActiveSearchClauses === "function" &&
    window.queryBuilderHasActiveSearchClauses();
  const qbMulti =
    typeof window.queryBuilderHasActiveMultiFilters === "function" &&
    window.queryBuilderHasActiveMultiFilters();

  // Draft text in the search box does not show the filter strip until you press search.
  const hasActiveFilters =
    designer ||
    license ||
    parentModel ||
    printStatus !== "all" ||
    newStatus !== "all" ||
    favoriteStatus !== "all" ||
    ratingStatus !== "all" ||
    ratingMinStatus !== "all" ||
    tagFilter ||
    filamentFilter ||
    fileType ||
    qbClauses ||
    qbMulti ||
    window.currentDirectoryFilter ||
    window.dateAddedFilter;
  
  // Start with basic count message
  let message = "";
  
  if (count === 0) {
    message = `<div class="no-results">No models match your filters</div>`;
  } else {
    message = `<div class="filter-count">Showing ${count} models</div>`;
  }

  if (hasActiveFilters) {
    message += `<div class="filter-pills-container">`;

      // Search clauses + tag chips: one row that wraps within the sidebar — e.g. Search… AND Tag: 1 AND Tag: 2
      const esc = (t) =>
        String(t)
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;");
      const escAttr = (t) =>
        String(t)
          .replace(/&/g, "&amp;")
          .replace(/"/g, "&quot;")
          .replace(/'/g, "&#39;");
      const chipTags = (window.multiFilterChips && window.multiFilterChips.tags && window.multiFilterChips.tags.length)
        ? window.multiFilterChips.tags.slice()
        : [];
      const tagVals = chipTags.length ? chipTags : tagFilter ? [tagFilter] : [];
      const tagsActive = tagVals.length > 0;
      const tokens =
        qbClauses && typeof window.queryBuilderReadSearchBoolTokens === "function"
          ? window.queryBuilderReadSearchBoolTokens()
          : [];
      const openSearchTagChain = tokens.length > 0 || tagsActive;
      const staticAnd = () => {
        message += `<span class="filter-pill-search-op filter-pill-logic-connector" aria-hidden="true">AND</span>`;
      };
      if (openSearchTagChain) {
        message += `<div class="filter-pills-search-chain">`;
        const invertLabel = inverted.search ? '<span class="pill-invert">NOT</span>' : "";
        const isQueryChainOperand = (tok) =>
          !!(
            tok &&
            (tok.t === "clause" ||
              tok.t === "filter" ||
              tok.t === "filterMulti")
          );

        tokens.forEach((tok, i) => {
          if (tok.t === "op") {
            message += `<span class="filter-pill filter-pill-search-op" data-filter-type="searchToken" data-token-index="${i}">
              ${tok.op === "OR" ? "OR" : "AND"}
              <span class="filter-remove" data-filter-type="searchToken" data-token-index="${i}">×</span>
            </span>`;
          } else if (tok.t === "not") {
            message += `<span class="filter-pill filter-pill-search-op" data-filter-type="searchToken" data-token-index="${i}">
              NOT
              <span class="filter-remove" data-filter-type="searchToken" data-token-index="${i}">×</span>
            </span>`;
          } else if (tok.t === "clause" && String(tok.value || "").trim()) {
            const isAll = !tok.field || tok.field === "all";
            const flab =
              typeof window.queryBuilderSearchFieldLabel === "function"
                ? window.queryBuilderSearchFieldLabel(tok.field)
                : tok.field;
            const notesOff = isAll && !searchIncludeNotesChecked()
              ? ' <span class="pill-notes-off">notes off</span>'
              : "";
            const searchLine = isAll
              ? `Search: &quot;${esc(tok.value)}&quot;${notesOff} ${invertLabel}`
              : `Search (${esc(flab)}): &quot;${esc(tok.value)}&quot; ${invertLabel}`;
            message += `<div class="filter-pill filter-pill-search-clause ${inverted.search ? "inverted" : ""}" data-filter-type="searchToken" data-token-index="${i}">
              ${searchLine}
              <span class="filter-remove" data-filter-type="searchToken" data-token-index="${i}">×</span>
            </div>`;
          } else if (tok.t === "filter" || tok.t === "filterMulti") {
            const plain =
              typeof window.queryBuilderSidebarFilterTokenLabel === "function"
                ? window.queryBuilderSidebarFilterTokenLabel(tok)
                : "Filter";
            const invFlip =
              typeof window.queryBuilderInvertedFilterKindsForAtom === "function" &&
              window.queryBuilderInvertedFilterKindsForAtom(tok);
            const invLbl = invFlip ? '<span class="pill-invert">NOT</span>' : "";
            message += `<div class="filter-pill filter-pill-search-clause filter-pill-query-atom ${invFlip ? "inverted" : ""}" data-filter-type="searchToken" data-token-index="${i}">
              ${esc(plain)} ${invLbl}
              <span class="filter-remove" data-filter-type="searchToken" data-token-index="${i}">×</span>
            </div>`;
          }
        });
        const lastTok = tokens.length ? tokens[tokens.length - 1] : null;
        if (tagsActive && tokens.length && lastTok && isQueryChainOperand(lastTok)) {
          staticAnd();
        }
        if (tagsActive) {
          const combine = document.querySelector('input[name="tags-combine"]:checked')?.value || "AND";
          tagVals.forEach((tv, ti) => {
            if (ti > 0) staticAnd();
            const inv = inverted.tag ? '<span class="pill-invert">NOT</span>' : "";
            const av = escAttr(tv);
            message += `<div class="filter-pill filter-pill-search-clause filter-pill-tag-chip ${inverted.tag ? "inverted" : ""}" data-filter-type="tagChip" data-tag-value="${av}">
              Tag: ${esc(tv)} ${inv}
              <span class="filter-remove" data-filter-type="tagChip" data-tag-value="${av}">×</span>
            </div>`;
          });
          if (tagVals.length > 1) {
            message += `<span class="filter-pill-tag-combine-hint">(${combine === "AND" ? "all" : "any"})</span>`;
          }
        }
        message += `</div>`;
      }

      // Add designer filter pill if active
      if (designer || (window.multiFilterChips && (window.multiFilterChips.designer || []).length)) {
        const list = (window.multiFilterChips && window.multiFilterChips.designer && window.multiFilterChips.designer.length)
          ? window.multiFilterChips.designer.map((d) => (d === "__none__" ? "No designer" : d)).join(", ")
          : (designer === "__none__" ? "No designer" : designer);
        const dMode = (window.multiFilterChips && window.multiFilterChips.designer && window.multiFilterChips.designer.length > 1)
          ? ` (${document.querySelector('input[name="designer-combine"]:checked')?.value === "AND" ? "all" : "any"})` : "";
        const invertLabel = inverted.designer ? '<span class="pill-invert">NOT</span>' : '';
        message += `<div class="filter-pill ${inverted.designer ? 'inverted' : ''}" data-filter-type="designer">
          Designer: ${esc(list)}${dMode} ${invertLabel}
          <span class="filter-remove" data-filter-type="designer">×</span>
        </div>`;
      }
      
      // Add license filter pill if active
      if (license || (window.multiFilterChips && (window.multiFilterChips.license || []).length)) {
        const list = (window.multiFilterChips && window.multiFilterChips.license && window.multiFilterChips.license.length)
          ? window.multiFilterChips.license.map((d) => (d === "__none__" ? "No license" : d)).join(", ")
          : (license === "__none__" ? "No license" : license);
        const lMode = (window.multiFilterChips && window.multiFilterChips.license && window.multiFilterChips.license.length > 1)
          ? ` (${document.querySelector('input[name="license-combine"]:checked')?.value === "AND" ? "all" : "any"})` : "";
        const invertLabel = inverted.license ? '<span class="pill-invert">NOT</span>' : '';
        message += `<div class="filter-pill ${inverted.license ? 'inverted' : ''}" data-filter-type="license">
          License: ${esc(list)}${lMode} ${invertLabel}
          <span class="filter-remove" data-filter-type="license">×</span>
        </div>`;
      }
      
      // Add parent model filter pill if active
      if (parentModel || (window.multiFilterChips && (window.multiFilterChips.parentModel || []).length)) {
        const list = (window.multiFilterChips && window.multiFilterChips.parentModel && window.multiFilterChips.parentModel.length)
          ? window.multiFilterChips.parentModel.map((d) => (d === "__none__" ? "No parent" : d)).join(", ")
          : (parentModel === "__none__" ? "No parent model" : parentModel);
        const pMode = (window.multiFilterChips && window.multiFilterChips.parentModel && window.multiFilterChips.parentModel.length > 1)
          ? ` (${document.querySelector('input[name="parentModel-combine"]:checked')?.value === "AND" ? "all" : "any"})` : "";
        const invertLabel = inverted.parentModel ? '<span class="pill-invert">NOT</span>' : '';
        message += `<div class="filter-pill ${inverted.parentModel ? 'inverted' : ''}" data-filter-type="parentModel">
          Parent: ${esc(list)}${pMode} ${invertLabel}
          <span class="filter-remove" data-filter-type="parentModel">×</span>
        </div>`;
      }
      
      // Add print status filter pill if active
      if (printStatus !== "all") {
        const displayText = (window.PrintHistory && window.PrintHistory.filterLabel(printStatus)) || printStatus;
        message += `<div class="filter-pill" data-filter-type="printStatus">
          ${displayText}
          <span class="filter-remove" data-filter-type="printStatus">×</span>
        </div>`;
      }

      if (newStatus !== "all") {
        const displayText = newStatus === "new" ? "New models only" : "Exclude new models";
        message += `<div class="filter-pill" data-filter-type="newStatus">
          ${displayText}
          <span class="filter-remove" data-filter-type="newStatus">×</span>
        </div>`;
      }

      if (favoriteStatus !== "all") {
        const displayText = favoriteStatus === "favorited" ? "Favorites" : "Not favorites";
        message += `<div class="filter-pill" data-filter-type="favoriteStatus">
          ${displayText}
          <span class="filter-remove" data-filter-type="favoriteStatus">×</span>
        </div>`;
      }

      if (ratingStatus !== "all") {
        const displayText = ratingStatus === "unrated" ? "Unrated" : `${ratingStatus} star${ratingStatus === "1" ? "" : "s"}`;
        message += `<div class="filter-pill" data-filter-type="ratingStatus">
          Rating: ${displayText}
          <span class="filter-remove" data-filter-type="ratingStatus">×</span>
        </div>`;
      }

      if (ratingMinStatus !== "all") {
        message += `<div class="filter-pill" data-filter-type="ratingMinStatus">
          Min rating: ${ratingMinStatus}+
          <span class="filter-remove" data-filter-type="ratingMinStatus">×</span>
        </div>`;
      }
      
      // Tags are rendered in filter-pills-search-chain (per-tag AND Tag: n); skip merged pill here
      
      // Add file type filter pill if active
      if (fileType) {
        message += `<div class="filter-pill" data-filter-type="fileType">
          Type: ${esc(fileType)}
          <span class="filter-remove" data-filter-type="fileType">×</span>
        </div>`;
      }
      
      // Add directory filter pill if active
      if (window.currentDirectoryFilter) {
        message += `<div class="filter-pill" data-filter-type="directory">
          Directory: ${esc(window.currentDirectoryFilter)}
          <span class="filter-remove" data-filter-type="directory">×</span>
        </div>`;
      }

    message += `</div>`;
  }

  const searchBoolToolbar = document.getElementById("search-boolean-toolbar");
  const clearFilterButton = document.getElementById("clear-all-filters-button");

  if (hasActiveFilters) {
    filterBody.innerHTML = message;
    filterIndicator.classList.add("visible");
    if (searchBoolToolbar) searchBoolToolbar.hidden = false;
    if (clearFilterButton) clearFilterButton.hidden = false;
  } else {
    filterBody.innerHTML = "";
    filterIndicator.classList.remove("visible");
    if (searchBoolToolbar) searchBoolToolbar.hidden = true;
    if (clearFilterButton) clearFilterButton.hidden = true;
  }

  if (clearFilterButton) {
    clearFilterButton.onclick = async () => {
      clearAllLibraryFilters();
      // Let the cleared UI paint first, then run the search (reduces perceived delay)
      await new Promise(r => requestAnimationFrame(r));
      if (typeof window.resetFilterSelectionAndDetails === 'function') {
        window.resetFilterSelectionAndDetails();
      }
      await performCombinedSearch();
    };
  }

  const removeButtons = filterBody.querySelectorAll(".filter-remove");
  removeButtons.forEach(button => {
    button.addEventListener('click', async (e) => {
      const filterType = e.target.dataset.filterType;
      
      // Clear the specific filter based on its type
      switch (filterType) {
        case 'designer':
          document.getElementById("designer-select").value = "";
          if (window.multiFilterChips) window.multiFilterChips.designer = [];
          if (typeof window.queryBuilderRenderMultiChips === "function") {
            window.queryBuilderRenderMultiChips("designer");
          }
          if (window.invertedFilters) window.invertedFilters.designer = false;
          break;
        case 'license':
          document.getElementById("license-select").value = "";
          if (window.multiFilterChips) window.multiFilterChips.license = [];
          if (typeof window.queryBuilderRenderMultiChips === "function") {
            window.queryBuilderRenderMultiChips("license");
          }
          if (window.invertedFilters) window.invertedFilters.license = false;
          break;
        case 'parentModel':
          document.getElementById("parent-select").value = "";
          if (window.multiFilterChips) window.multiFilterChips.parentModel = [];
          if (typeof window.queryBuilderRenderMultiChips === "function") {
            window.queryBuilderRenderMultiChips("parentModel");
          }
          if (window.invertedFilters) window.invertedFilters.parentModel = false;
          break;
        case 'printStatus':
          document.getElementById("printed-select").value = "all";
          break;
        case 'newStatus':
          document.getElementById("new-select").value = "all";
          break;
        case 'favoriteStatus':
          document.getElementById("favorite-select").value = "all";
          break;
        case 'ratingStatus':
          document.getElementById("rating-select").value = "all";
          break;
        case 'ratingMinStatus':
          document.getElementById("rating-min-select").value = "all";
          break;
        case 'tagFilter':
          document.getElementById("tag-filter").value = "";
          if (window.multiFilterChips) window.multiFilterChips.tags = [];
          if (typeof window.queryBuilderRenderMultiChips === "function") {
            window.queryBuilderRenderMultiChips("tags");
          }
          if (window.invertedFilters) window.invertedFilters.tag = false;
          break;
        case 'filamentFilter':
          document.getElementById("filament-filter").value = "";
          if (window.multiFilterChips) window.multiFilterChips.filaments = [];
          if (typeof window.queryBuilderRenderMultiChips === "function") {
            window.queryBuilderRenderMultiChips("filaments");
          }
          if (window.invertedFilters) window.invertedFilters.filament = false;
          break;
          break;
        case "tagChip": {
          const raw = e.target.getAttribute("data-tag-value");
          if (raw != null && typeof window.queryBuilderRemoveMultiFilterChip === "function") {
            window.queryBuilderRemoveMultiFilterChip("tags", raw);
          }
          const tagSel = document.getElementById("tag-filter");
          if (tagSel && tagSel.value === raw) tagSel.value = "";
          if (typeof window.queryBuilderRenderMultiChips === "function") {
            window.queryBuilderRenderMultiChips("tags");
          }
          const left = (window.multiFilterChips && window.multiFilterChips.tags && window.multiFilterChips.tags.length) || 0;
          const selLeft = tagSel && tagSel.value ? String(tagSel.value).trim() : "";
          if (!left && !selLeft && window.invertedFilters) window.invertedFilters.tag = false;
          break;
        }
        case 'fileType':
          document.getElementById("filetype-select").value = "";
          break;
        case 'searchTerm':
          const searchInput = document.getElementById("search-filter-input");
          const clearSearchButton = document.getElementById("clear-filter-search-button");
          if (searchInput) {
            searchInput.value = "";
            if (clearSearchButton) {
              clearSearchButton.style.display = "none";
            }
          }
          if (typeof window.clearSearchClauseList === "function") {
            window.clearSearchClauseList();
          }
          if (window.invertedFilters) window.invertedFilters.search = false;
          break;
        case "searchToken": {
          const idx = parseInt(e.target.getAttribute("data-token-index"), 10);
          if (!Number.isNaN(idx) && typeof window.removeSearchTokenAt === "function") {
            window.removeSearchTokenAt(idx);
          }
          if (window.invertedFilters) window.invertedFilters.search = false;
          break;
        }
        case 'directory':
          window.currentDirectoryFilter = "";
          break;
      }
      
      if (typeof window.resetFilterSelectionAndDetails === 'function') {
        window.resetFilterSelectionAndDetails();
      }
      // Perform search with updated filters
      await performCombinedSearch();
    });
  });

  if (typeof window.FolderTree?.syncControl === 'function') {
    window.FolderTree.syncControl();
  }

}

async function initializeCombinedSearch() {
  const searchInput = document.getElementById("search-filter-input");
  const searchButton = document.getElementById("filter-search-button");
  const clearButton = document.getElementById("clear-filter-search-button");

  if (!searchInput || !searchButton || !clearButton) {
    console.error("Combined search elements not found in filter menu!");
    return;
  }

  console.log("Combined search elements found, initializing event listeners.");

  // search.js and renderer.js both call this. The filter selects below are cloned (old listeners
  // dropped) on every call, but the search button, input, clear button, notes toggle and AND/OR/NOT
  // links are not, so a second call doubled their handlers (Enter ran ~4 searches; NOT added twice).
  const wireOnce = searchButton.dataset.combinedSearchWired !== "1";
  searchButton.dataset.combinedSearchWired = "1";

  // Add filter change handlers
  const filterElements = [
    'designer-select',
    'license-select',
    'parent-select',
    'printed-select',
    'new-select',
    'favorite-select',
    'rating-select',
    'rating-min-select',
    'tag-filter',
    'filament-filter',
    'filetype-select'
  ];

  // Remove any existing event listeners first
  filterElements.forEach(elementId => {
    const element = document.getElementById(elementId);
    if (element) {
      const newElement = element.cloneNode(true);
      element.parentNode.replaceChild(newElement, element);
    }
  });

  // Handle sort-select separately
  const sortSelect = document.getElementById('sort-select');
  if (sortSelect) {
    // Preserve the current value before cloning
    const currentValue = sortSelect.value;
    
    // Remove any existing event listeners
    const newSortSelect = sortSelect.cloneNode(true);
    sortSelect.parentNode.replaceChild(newSortSelect, sortSelect);
    
    // Load saved sort preference and set it (this will override the current value if a saved preference exists)
    const savedSortOption = await window.electron.getSetting('sortOption');
    if (savedSortOption) {
      // Validate that the saved option is a valid sort option
      const validOptions = ['name-asc', 'name-desc', 'size-asc', 'size-desc', 'date-asc', 'date-desc', 'dateadded-asc', 'dateadded-desc', 'directory-asc', 'directory-desc', 'designer-asc', 'designer-desc', 'parentmodel-asc', 'parentmodel-desc', 'printed-asc', 'printed-desc', 'printstatus-asc', 'printstatus-desc', 'printcount-asc', 'printcount-desc', 'lastprinted-asc', 'lastprinted-desc', 'rating-asc', 'rating-desc'];
      if (validOptions.includes(savedSortOption)) {
        newSortSelect.value = savedSortOption;
      } else {
        // If saved value is invalid, use the current value
        newSortSelect.value = currentValue;
      }
    } else {
      // If no saved preference, use the current value (which might be the default)
      newSortSelect.value = currentValue;
    }
    
    // Add new event listener specifically for sort
    newSortSelect.addEventListener('change', async (e) => {
      const sortValue = e.target.value;
      console.log(`Sort changed: ${sortValue}`);
      
      // Update sort indicators in list view header
      const listHeader = document.querySelector('.list-view-header');
      if (listHeader && listHeader.updateSortIndicators) {
        listHeader.updateSortIndicators();
      }
      
      // Save the sort preference to the database
      try {
        await window.electron.saveSetting('sortOption', sortValue);
      } catch (error) {
        console.error('Error saving sort preference:', error);
      }
      
      // Just re-run performCombinedSearch which will use the current sort option
      await performCombinedSearch();
    });
  }

  const notesToggle = document.getElementById("search-include-notes");
  if (notesToggle) {
    try {
      const savedNotes = await window.electron.getSetting("searchIncludeNotes");
      if (savedNotes === "0") notesToggle.checked = false;
    } catch (error) {
      console.error("Error loading searchIncludeNotes:", error);
    }
    if (wireOnce) notesToggle.addEventListener("change", async () => {
      try {
        await window.electron.saveSetting("searchIncludeNotes", notesToggle.checked ? "1" : "0");
      } catch (error) {
        console.error("Error saving searchIncludeNotes:", error);
      }
      await performCombinedSearch();
    });
  }

  // Add new event listeners for other filters
  filterElements.forEach(elementId => {
    const element = document.getElementById(elementId);
    if (element) {
      element.addEventListener('change', async (e) => {
        // Skip if we're programmatically updating filters (e.g., when applying dateAdded filter)
        if (window._suppressFilterEvents) {
          return;
        }

        let consumedAwaitingTag = false;
        if (elementId === "tag-filter") {
          const raw = (e.target.value || "").trim();
          if (raw) {
            if (
              typeof window.queryBuilderTryConsumeAwaitingTagPick === "function" &&
              window.queryBuilderTryConsumeAwaitingTagPick(raw)
            ) {
              consumedAwaitingTag = true;
              e.target.value = "";
            } else if (typeof window.addMultiTagFilter === "function") {
              window.addMultiTagFilter(raw);
              e.target.value = "";
            }
          } else if (window.multiFilterChips && (window.multiFilterChips.tags || []).length) {
            window.multiFilterChips.tags = [];
            if (typeof window.queryBuilderRenderMultiChips === "function") {
              window.queryBuilderRenderMultiChips("tags");
            }
          }
        }

        if (elementId === "filament-filter") {
          const raw = (e.target.value || "").trim();
          if (raw) {
            if (
              typeof window.queryBuilderTryConsumeAwaitingFilterFromElement === "function" &&
              window.queryBuilderTryConsumeAwaitingFilterFromElement(elementId)
            ) {
              consumedAwaitingTag = true;
              e.target.value = "";
            } else if (typeof window.setFilamentMultiFilter === "function") {
              const existing = (window.multiFilterChips && window.multiFilterChips.filaments) || [];
              window.setFilamentMultiFilter([...existing, raw]);
              e.target.value = "";
            }
          } else if (window.multiFilterChips && (window.multiFilterChips.filaments || []).length) {
            window.multiFilterChips.filaments = [];
            if (typeof window.queryBuilderRenderMultiChips === "function") {
              window.queryBuilderRenderMultiChips("filaments");
            }
          }
        }

        console.log(`Filter changed: ${elementId} = ${e.target.value}`);

        let consumedAwaitingFilter = false;
        if (
          elementId !== "tag-filter" &&
          elementId !== "filament-filter" &&
          typeof window.queryBuilderTryConsumeAwaitingFilterFromElement === "function"
        ) {
          consumedAwaitingFilter = window.queryBuilderTryConsumeAwaitingFilterFromElement(elementId);
        }

        if (
          !consumedAwaitingTag &&
          !consumedAwaitingFilter &&
          typeof window.queryBuilderDismissSearchAwaiting === "function"
        ) {
          window.queryBuilderDismissSearchAwaiting();
        }

        // If dateAddedFilter is active, only clear it if user manually changed a filter
        // (not when we're programmatically setting it via _suppressFilterEvents)
        if (window.dateAddedFilter && !window._suppressFilterEvents) {
          // User manually changed a filter, so clear dateAddedFilter
          console.log('User manually changed filter, clearing dateAddedFilter');
          window.dateAddedFilter = null;
          window._lastDateAddedFilter = null;
        }
        
        // Reset the viewingEntireLibrary flag when filters are applied
        window.viewingEntireLibrary = false;
        
        // DO NOT clear search input - preserve the search term
        // Clear selection + Model Details synchronously before await (renderer.js state; avoids stale sidebar)
        if (typeof window.resetFilterSelectionAndDetails === 'function') {
          window.resetFilterSelectionAndDetails();
        }
        await performCombinedSearch();
      });
    }
  });

  if (wireOnce) searchButton.addEventListener("click", async () => {
    const raw = searchInput.value.trim();
    lastSearchTerm = raw;
    console.log("Filter search button clicked with term:", raw);
    if (raw && typeof window.appendSearchClauseFromSidebar === "function") {
      window.appendSearchClauseFromSidebar("all", raw);
      searchInput.value = "";
      clearButton.classList.add("hidden");
      clearButton.style.display = "none";
    }
    // Clear dateAddedFilter when user searches
    if (window.dateAddedFilter) {
      console.log('User performed search, clearing dateAddedFilter');
      window.dateAddedFilter = null;
      window._lastDateAddedFilter = null;
    }
    // Reset the viewingEntireLibrary flag when search is applied
    window.viewingEntireLibrary = false;
    if (typeof window.resetFilterSelectionAndDetails === 'function') {
      window.resetFilterSelectionAndDetails();
    }
    await performCombinedSearch();
  });

  if (wireOnce) searchInput.addEventListener("keypress", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      console.log("Enter pressed in search field:", searchInput.value);
      // Clear dateAddedFilter when user searches
      if (window.dateAddedFilter) {
        console.log('User performed search (Enter key), clearing dateAddedFilter');
        window.dateAddedFilter = null;
        window._lastDateAddedFilter = null;
      }
      searchButton.click();
    }
  });

  if (wireOnce) clearButton.addEventListener("click", async () => {
    console.log("Clear filter search button clicked");
    searchInput.value = "";
    lastSearchTerm = "";
    clearButton.classList.add("hidden");
    clearButton.style.display = "none";
    if (typeof window.clearSearchClauseList === "function") {
      window.clearSearchClauseList();
    }
    if (window.invertedFilters) window.invertedFilters.search = false;
    if (typeof window.resetFilterSelectionAndDetails === 'function') {
      window.resetFilterSelectionAndDetails();
    }
    await performCombinedSearch();
    searchInput.focus();
  });

  if (wireOnce) searchInput.addEventListener("input", () => {
    if (searchInput.value.trim()) {
      clearButton.classList.remove("hidden");
      clearButton.style.display = "block";
    } else {
      clearButton.classList.add("hidden");
      clearButton.style.display = "none";
    }
  });

  const wireSearchBoolLink = (id, fn) => {
    const el = document.getElementById(id);
    if (!wireOnce || !el || typeof fn !== "function") return;
    el.addEventListener("click", async (e) => {
      e.preventDefault();
      if (el.getAttribute("aria-disabled") === "true") return;
      fn();
      if (typeof window.resetFilterSelectionAndDetails === "function") {
        window.resetFilterSelectionAndDetails();
      }
      await performCombinedSearch();
    });
  };
  wireSearchBoolLink("search-add-and-btn", () => {
    if (typeof window.appendSearchBoolOp === "function") window.appendSearchBoolOp("AND");
  });
  wireSearchBoolLink("search-add-or-btn", () => {
    if (typeof window.appendSearchBoolOp === "function") window.appendSearchBoolOp("OR");
  });
  wireSearchBoolLink("search-add-not-btn", () => {
    if (typeof window.appendSearchBoolNot === "function") window.appendSearchBoolNot();
  });

  if (typeof window.queryBuilderWireMultiFilterUI === "function") {
    window.queryBuilderWireMultiFilterUI();
  }
  if (typeof window.queryBuilderWireSearchQueryBuilder === "function") {
    window.queryBuilderWireSearchQueryBuilder();
  }
  if (typeof window.queryBuilderInitState === "function") {
    window.queryBuilderInitState();
  }
}

// Attach functions to the global window object IMMEDIATELY
// This ensures they're available before renderer.js tries to use them
window.getCurrentLibraryFilters = getCurrentLibraryFilters;
window.libraryFiltersAreActive = libraryFiltersAreActive;
window.describeLibraryFilters = describeLibraryFilters;
window.searchIncludeNotesChecked = searchIncludeNotesChecked;
window.getCombinedFilteredModels = getCombinedFilteredModels;
window.resetCurrentFilterPanelShell = resetCurrentFilterPanelShell;
window.clearAllLibraryFilters = clearAllLibraryFilters;
window.updateFilterIndicator = updateFilterIndicator;
window.performCombinedSearch = performCombinedSearch;
window.initializeCombinedSearch = initializeCombinedSearch;
window.isFilteringInProgress = isFilteringInProgress;
window.checkFilterStatus = function() {
  return isFilteringInProgress;
};

console.log('[search.js] Functions attached to window object');

// Make sure renderFiles is accessible
document.addEventListener("DOMContentLoaded", async () => {
  console.log("Initializing combined search from search.js");
  await initializeCombinedSearch();
  
  // Ensure renderFiles is accessible
  if (typeof renderFiles === 'function') {
    window.renderFiles = renderFiles;
  }
});

// Helper function to toggle the enabled state of all filter controls
function toggleFilterControls(enabled) {
  const filterElements = [
    'designer-select',
    'license-select',
    'parent-select',
    'printed-select',
    'new-select',
    'favorite-select',
    'rating-select',
    'rating-min-select',
    'tag-filter',
    'filament-filter',
    'filetype-select',
    'folder-select',
    'sort-select',
    'search-filter-input',
    'search-include-notes',
    'filter-search-button',
    'clear-filter-search-button',
    'folder-tree-button',
    'view-library-button'
  ];
  
  // Apply loading class to filter section container
  const filterSection = document.querySelector('.filter-section');
  if (filterSection) {
    if (enabled) {
      filterSection.classList.remove('loading');
    } else {
      filterSection.classList.add('loading');
    }
  }
  
  filterElements.forEach(id => {
    const element = document.getElementById(id);
    if (element) {
      element.disabled = !enabled;
      // Add visual indication that controls are disabled
      if (enabled) {
        element.classList.remove('disabled-during-loading');
      } else {
        element.classList.add('disabled-during-loading');
      }
    }
  });
  
  // Also disable any clear filter buttons
  const clearFilterButtons = document.querySelectorAll('.clear-filter-button, .filter-remove');
  clearFilterButtons.forEach(button => {
    if (button) {
      button.disabled = !enabled;
      if (enabled) {
        button.classList.remove('disabled-during-loading');
      } else {
        button.classList.add('disabled-during-loading');
      }
    }
  });

  document
    .querySelectorAll(
      "#search-add-and-btn, #search-add-or-btn, #search-add-not-btn, .filter-combine-row input"
    )
    .forEach((el) => {
      if (!el) return;
      if (el.tagName === "A" && el.classList.contains("search-boolean-op-link")) {
        el.setAttribute("aria-disabled", enabled ? "false" : "true");
        el.tabIndex = enabled ? 0 : -1;
        if (enabled) el.classList.remove("disabled-during-loading");
        else el.classList.add("disabled-during-loading");
        return;
      }
      el.disabled = !enabled;
      if (enabled) el.classList.remove("disabled-during-loading");
      else el.classList.add("disabled-during-loading");
    });
}
