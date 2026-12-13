'use strict';

const { clampFolderLevels, folderTagsFromPath } = require('./library-context');

function shouldAutoTagNewScanFiles(settingValue, levels) {
  if (String(settingValue) !== '1') return false;
  return clampFolderLevels(levels, 0) > 0;
}

// Tag names match without regard to case (#132). When older data already
// holds case variants ("kitchen" and "Kitchen"), the exact spelling wins,
// then the oldest row.
function findTagIdByName(db, name) {
  const row = db.prepare(
    'SELECT id FROM tags WHERE name = ? COLLATE NOCASE ORDER BY (name = ?) DESC, id ASC LIMIT 1'
  ).get(name, name);
  return row ? row.id : null;
}

// Returns the id of the tag matching name in any case, creating it if missing.
function ensureTagId(db, name) {
  const existing = findTagIdByName(db, name);
  if (existing != null) return existing;
  return Number(db.prepare('INSERT INTO tags (name) VALUES (?)').run(name).lastInsertRowid);
}

// Adds folder-name tags. Existing tag links are left in place (INSERT OR IGNORE).
function applyFolderTagsToModels(db, filePaths, levels) {
  const namesForPath = folderTagsFromPath;
  let updated = 0;
  let tagsAdded = 0;
  const linkTag = db.prepare('INSERT OR IGNORE INTO model_tags (model_id, tag_id) VALUES (?, ?)');
  const findModel = db.prepare('SELECT id FROM models WHERE filePath = ?');

  db.transaction(() => {
    for (const filePath of filePaths) {
      const model = findModel.get(filePath);
      if (!model) continue;
      let addedForModel = 0;
      for (const name of namesForPath(filePath, levels)) {
        const rel = linkTag.run(model.id, ensureTagId(db, name));
        if (rel.changes) addedForModel += 1;
      }
      if (addedForModel) {
        updated += 1;
        tagsAdded += addedForModel;
      }
    }
  })();

  return { updated, tagsAdded };
}

// Tag names on one model, sorted case-insensitively (the Copy Tags source).
function getTagNamesForPath(db, filePath) {
  return db.prepare(`
    SELECT t.name FROM tags t
    JOIN model_tags mt ON mt.tag_id = t.id
    JOIN models m ON m.id = mt.model_id
    WHERE m.filePath = ?
    ORDER BY t.name COLLATE NOCASE
  `).all(filePath).map((row) => row.name);
}

// Paste copied tag names onto models. mode 'add' keeps their tags; 'replace' leaves exactly
// these tags (names match without regard to case, like everywhere else).
function pasteTagsToModels(db, filePaths, tagNames, mode = 'add') {
  const seen = new Set();
  const names = [];
  for (const raw of Array.isArray(tagNames) ? tagNames : []) {
    const name = String(raw == null ? '' : raw).trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    names.push(name);
  }
  const replace = mode === 'replace';
  let updated = 0;
  let tagsAdded = 0;
  let tagsRemoved = 0;
  if (!names.length && !replace) return { updated, tagsAdded, tagsRemoved };

  const findModel = db.prepare('SELECT id FROM models WHERE filePath = ?');
  const linkTag = db.prepare('INSERT OR IGNORE INTO model_tags (model_id, tag_id) VALUES (?, ?)');
  const currentLinks = db.prepare('SELECT tag_id FROM model_tags WHERE model_id = ?');
  const unlinkTag = db.prepare('DELETE FROM model_tags WHERE model_id = ? AND tag_id = ?');

  db.transaction(() => {
    const tagIds = names.map((name) => ensureTagId(db, name));
    const keep = new Set(tagIds);
    for (const filePath of Array.isArray(filePaths) ? filePaths : []) {
      const model = findModel.get(filePath);
      if (!model) continue;
      let changed = 0;
      if (replace) {
        for (const row of currentLinks.all(model.id)) {
          if (keep.has(row.tag_id)) continue;
          unlinkTag.run(model.id, row.tag_id);
          tagsRemoved += 1;
          changed += 1;
        }
      }
      for (const tagId of tagIds) {
        if (linkTag.run(model.id, tagId).changes) {
          tagsAdded += 1;
          changed += 1;
        }
      }
      if (changed) updated += 1;
    }
  })();

  return { updated, tagsAdded, tagsRemoved };
}

module.exports = {
  shouldAutoTagNewScanFiles,
  applyFolderTagsToModels,
  getTagNamesForPath,
  pasteTagsToModels,
  findTagIdByName,
  ensureTagId
};
