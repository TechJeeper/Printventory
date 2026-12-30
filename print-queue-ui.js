/**
 * Print queue Kanban board. Multi-part projects are one card.
 */
(function () {
  'use strict';

  const COLS = [
    { key: 'want', label: 'Want' },
    { key: 'queued', label: 'Queued' },
    { key: 'printing', label: 'Printing' },
    { key: 'printed', label: 'Printed' },
    { key: 'failed', label: 'Failed' }
  ];
  const STATUS_LABELS = { unprinted: 'Unprinted' };
  COLS.forEach((c) => { STATUS_LABELS[c.key] = c.label; });

  // Primary thumbnails are served at most 24 paths per call.
  const THUMB_BATCH = 24;

  const expanded = new Set();
  let current = { board: {}, totals: {}, filaments: {} };
  let dragged = null; // { parts, label }
  let renderSeq = 0;
  const changedModels = new Map(); // id -> print fields; the library is refreshed once, when the board closes

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  // Toasts render behind a modal dialog, so the board reports inside itself.
  function showMessage(text, { error = false, undo = null } = {}) {
    const bar = document.getElementById('print-queue-message');
    if (!bar) return;
    bar.innerHTML = '';
    bar.hidden = !text;
    bar.classList.toggle('error', error);
    if (!text) return;
    bar.appendChild(el('span', '', text));
    if (undo) {
      const btn = el('button', 'print-queue-undo', 'Undo');
      btn.type = 'button';
      btn.addEventListener('click', undo);
      bar.appendChild(btn);
    }
  }

  function partName(part) {
    return part.fileName || part.filePath || `#${part.id}`;
  }

  async function openBoard() {
    const dlg = document.getElementById('print-queue-dialog');
    if (!dlg) return;
    showMessage('');
    if (!dlg.open) dlg.showModal();
    await render();
  }

  async function render() {
    const boardEl = document.getElementById('print-queue-board');
    if (!boardEl || !window.electron?.getPrintQueue) return;
    const seq = ++renderSeq;
    let data;
    try {
      data = await window.electron.getPrintQueue();
    } catch (err) {
      showMessage(err.message || 'Could not load the print queue', { error: true });
      return;
    }
    if (seq !== renderSeq) return;
    current = data;

    const scrollTops = {};
    boardEl.querySelectorAll('.print-queue-column-body').forEach((b) => { scrollTops[b.dataset.status] = b.scrollTop; });
    const boardTop = boardEl.scrollTop;
    boardEl.innerHTML = '';
    for (const col of COLS) boardEl.appendChild(columnEl(col, data));
    boardEl.querySelectorAll('.print-queue-column-body').forEach((b) => { b.scrollTop = scrollTops[b.dataset.status] || 0; });
    boardEl.scrollTop = boardTop;
    loadThumbnails(boardEl, seq);
  }

  function columnEl(col, data) {
    const cards = data.board?.[col.key] || [];
    const total = data.totals?.[col.key] ?? cards.length;
    const column = el('div', 'print-queue-column');
    column.dataset.status = col.key;

    const head = el('div', 'print-queue-column-head');
    head.appendChild(el('strong', '', col.label));
    head.appendChild(el('span', '', String(total)));
    const filamentLinks = data.filaments?.[col.key];
    if (filamentLinks) head.appendChild(el('div', 'print-queue-filament-meta', `${filamentLinks} filament assignment${filamentLinks === 1 ? '' : 's'}`));
    column.appendChild(head);

    const body = el('div', 'print-queue-column-body');
    body.dataset.status = col.key;
    body.addEventListener('dragover', (e) => {
      if (!dragged) return;
      e.preventDefault();
      body.classList.add('drag-over');
    });
    body.addEventListener('dragleave', (e) => {
      if (!body.contains(e.relatedTarget)) body.classList.remove('drag-over');
    });
    body.addEventListener('drop', (e) => {
      e.preventDefault();
      body.classList.remove('drag-over');
      if (!dragged) return;
      const { parts, label, fromColumn } = dragged;
      dragged = null;
      // Dropping a project back where it came from is a cancelled drag, not a move.
      if (fromColumn === col.key) return;
      moveParts(parts, col.key, label);
    });
    for (const card of cards) body.appendChild(cardEl(card, col.key));
    if (total > cards.length) {
      body.appendChild(el('div', 'print-queue-more', `Showing ${cards.length} of ${total}`));
    }
    column.appendChild(body);
    return column;
  }

  function makeDraggable(node, parts, label, fromColumn) {
    node.draggable = true;
    node.addEventListener('dragstart', (e) => {
      e.stopPropagation();
      dragged = { parts, label, fromColumn };
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', label);
    });
    node.addEventListener('dragend', () => { dragged = null; });
  }

  function statusSelect(value, label, onChange, { placeholder = '' } = {}) {
    const select = el('select', 'print-queue-status-select');
    select.setAttribute('aria-label', label);
    if (placeholder) select.appendChild(new Option(placeholder, ''));
    for (const [key, text] of Object.entries(STATUS_LABELS)) select.appendChild(new Option(text, key));
    select.value = value;
    select.addEventListener('change', () => { if (select.value) onChange(select.value); });
    return select;
  }

  function cardEl(card, status) {
    const node = el('div', `print-queue-card${card.isProject ? ' is-project' : ''}`);
    node.dataset.key = card.key;
    makeDraggable(node, card.parts, card.label, status);

    const main = el('div', 'print-queue-card-main');
    const thumb = el('img', 'print-queue-card-thumb');
    thumb.src = '3d.png';
    thumb.alt = '';
    thumb.draggable = false;
    const thumbPart = card.parts.find((p) => p.hasThumbnail);
    if (thumbPart) thumb.dataset.thumbPath = thumbPart.filePath;
    main.appendChild(thumb);

    const info = el('div', 'print-queue-card-info');
    const title = el('div', 'print-queue-card-title', card.label);
    title.title = card.label;
    info.appendChild(title);
    main.appendChild(info);
    node.appendChild(main);

    if (card.isProject) addProjectControls(node, info, card, status);
    else if (status === 'want' || status === 'queued') {
      const start = el('button', 'print-queue-start', 'Start print');
      start.type = 'button';
      start.addEventListener('click', () => moveParts(card.parts, 'printing', card.label));
      node.appendChild(start);
    }
    return node;
  }

  function addProjectControls(node, info, card, status) {
    const count = card.parts.length;
    info.appendChild(el('div', 'print-queue-progress-text', `${card.printedCount}/${count} printed`));
    const bar = el('progress', 'print-queue-progress');
    bar.max = count;
    bar.value = card.printedCount;
    bar.setAttribute('aria-label', `${card.printedCount} of ${count} parts printed`);
    info.appendChild(bar);

    const list = el('div', 'print-queue-parts');
    const toggle = el('button', 'print-queue-expand');
    toggle.type = 'button';
    const actions = el('div', 'print-queue-project-actions');
    actions.appendChild(toggle);
    actions.appendChild(statusSelect('', `Move all parts of ${card.label}`, (next) => moveParts(card.parts, next, card.label), { placeholder: 'Move all…' }));
    node.appendChild(actions);
    node.appendChild(list);

    const sync = () => {
      const open = expanded.has(card.key);
      toggle.textContent = open ? 'Hide parts' : `${count} parts`;
      toggle.setAttribute('aria-expanded', String(open));
      list.hidden = !open;
      if (open && !list.childElementCount) {
        for (const part of card.parts) list.appendChild(partEl(part));
      }
    };
    toggle.addEventListener('click', () => {
      if (!expanded.delete(card.key)) expanded.add(card.key);
      sync();
    });
    sync();
  }

  function partEl(part) {
    const row = el('div', 'print-queue-part');
    row.dataset.modelId = String(part.id);
    makeDraggable(row, [part], partName(part), part.print_status);
    const name = el('span', 'print-queue-part-name', partName(part));
    name.title = partName(part);
    row.appendChild(name);
    row.appendChild(statusSelect(part.print_status, `Status of ${partName(part)}`, (next) => moveParts([part], next, partName(part))));
    return row;
  }

  async function applyStatuses(items) {
    const result = await window.electron.setPrintQueueStatuses(items);
    for (const m of result.models) changedModels.set(m.id, m);
    await render();
    return result.previous;
  }

  async function moveParts(parts, status, label) {
    const suffix = parts.length > 1 ? ` (${parts.length} parts)` : '';
    try {
      const previous = await applyStatuses(parts.map((p) => ({ modelId: p.id, status })));
      showMessage(`Moved ${label}${suffix} to ${STATUS_LABELS[status]}`, {
        undo: async () => {
          try {
            await applyStatuses(previous);
            showMessage(`Restored ${label}${suffix}`);
          } catch (err) {
            showMessage(err.message || 'Could not undo the move', { error: true });
          }
        }
      });
    } catch (err) {
      showMessage(err.message || 'Could not update status', { error: true });
      await render();
    }
  }

  async function refreshLibrary() {
    if (!changedModels.size) return;
    const changed = new Map(changedModels);
    changedModels.clear();
    const openPath = typeof getCurrentModelFilePath === 'function' ? getCurrentModelFilePath() : null;
    const refreshDetails = openPath && [...changed.values()].some((m) => m.filePath === openPath);

    // The grid reuses cards it already painted, so repaint from patched models first
    // (this also updates project badges)...
    const grid = document.querySelector('.file-grid');
    if (grid?.currentModels?.length && typeof rebuildVirtualGridFromCache === 'function') {
      const scrollTop = grid.scrollTop;
      const models = grid.currentModels.map((m) => (changed.has(m.id) ? { ...m, ...changed.get(m.id) } : m));
      rebuildVirtualGridFromCache(grid, models);
      grid.scrollTop = scrollTop;
    }
    // ...then re-query, since a move can change which models match the filters or sort.
    if (typeof window.performCombinedSearch === 'function') await window.performCombinedSearch({ preserveScroll: true });
    if (refreshDetails) await window.PrintHistory?.refreshAfterChange?.([openPath]);
  }

  async function loadThumbnails(boardEl, seq) {
    if (!window.electron.getThumbnailsPrimaryBatch) return;
    const images = [...boardEl.querySelectorAll('img[data-thumb-path]')];
    for (let i = 0; i < images.length; i += THUMB_BATCH) {
      const chunk = images.slice(i, i + THUMB_BATCH);
      let thumbs;
      try {
        ({ thumbs } = await window.electron.getThumbnailsPrimaryBatch(chunk.map((img) => img.dataset.thumbPath)));
      } catch (_) {
        return; // placeholders stay
      }
      if (seq !== renderSeq) return;
      for (const img of chunk) {
        const src = thumbs?.[img.dataset.thumbPath];
        if (src) img.src = src;
      }
    }
  }

  function exportCsv() {
    const rows = [['status', 'project', 'id', 'fileName', 'filePath']];
    for (const col of COLS) {
      for (const card of current.board?.[col.key] || []) {
        for (const p of card.parts) {
          rows.push([p.print_status, card.isProject ? card.label : '', p.id, p.fileName || '', p.filePath || '']);
        }
      }
    }
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'print-queue.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function wire() {
    document.getElementById('print-queue-button')?.addEventListener('click', openBoard);
    document.getElementById('print-queue-toolbar-button')?.addEventListener('click', openBoard);
    document.getElementById('print-queue-refresh')?.addEventListener('click', render);
    document.getElementById('print-queue-export')?.addEventListener('click', exportCsv);
    document.getElementById('print-queue-dialog')?.addEventListener('close', () => {
      refreshLibrary().catch((err) => console.error('Library refresh after print queue failed:', err));
    });
    if (window.electron?.onOpenPrintQueue) window.electron.onOpenPrintQueue(openBoard);
  }

  window.PrintQueueUI = { openBoard, render };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();
