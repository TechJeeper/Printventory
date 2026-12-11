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

module.exports = {
  shouldAutoTagNewScanFiles,
  applyFolderTagsToModels,
  findTagIdByName,
  ensureTagId
};
