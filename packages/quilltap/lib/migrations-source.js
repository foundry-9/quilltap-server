'use strict';

/**
 * The list of migrations this version of Quilltap contains, for
 * `quilltap migrations`.
 *
 * In a source checkout the list is read live from migrations/scripts/. The npm
 * package ships only bin/ and lib/, so an installed CLI has no such folder; it
 * reads migrations.generated.js instead, which scripts/build-cli-migrations.mjs
 * writes from the same parser (issue #362). `npm run lint` fails while that
 * file is stale.
 */

const fs = require('fs');
const path = require('path');

const SOURCE_SCRIPTS_DIR = path.join(__dirname, '../../..', 'migrations/scripts');

/**
 * A migration's id is either a string literal on the object (`id: 'foo-v1'`)
 * or a module constant (`id: MIGRATION_ID` beside `const MIGRATION_ID = 'foo-v1'`).
 * Missing the constant form drops those migrations from "source", which then
 * report as retired on every instance that ran them.
 */
function extractMigrationId(fileContent) {
  const constMatch = fileContent.match(/^\s*const\s+MIGRATION_ID\s*(?::\s*\w+\s*)?=\s*['"]([^'"]+)['"]/m);
  if (constMatch && /^\s*id:\s*MIGRATION_ID\b/m.test(fileContent)) return constMatch[1];
  const literalMatch = fileContent.match(/^\s*id:\s*['"]([^'"]+)['"]/m);
  return literalMatch ? literalMatch[1] : null;
}

// Reads the registered migration list from migrations/scripts/index.ts and resolves each
// entry's real `id:` value by reading the imported source file. Heuristic camelCase→kebab
// conversion is unreliable (some migrations omit `-v1`, others use `-v2`), so we always
// trust the file.
function extractMigrationsFromSource(scriptsDir = SOURCE_SCRIPTS_DIR) {
  const indexPath = path.join(scriptsDir, 'index.ts');
  if (!fs.existsSync(indexPath)) {
    return [];
  }
  const indexContent = fs.readFileSync(indexPath, 'utf-8');

  // Pass 1: build name → { filePath, comment } from imports and preceding comments.
  const lines = indexContent.split('\n');
  const importInfo = {};
  let lastComment = '';
  for (const line of lines) {
    if (line.match(/^\s*\/\/\s+/)) {
      lastComment = line.replace(/^\s*\/\/\s+/, '').trim();
      continue;
    }
    const importMatch = line.match(/import\s+\{\s*(\w+)\s*\}\s+from\s+['"]\.\/([^'"]+)['"]/);
    if (importMatch) {
      const [, name, filePath] = importMatch;
      importInfo[name] = { filePath, comment: lastComment || '' };
      lastComment = '';
    } else if (line.trim() && !line.match(/^\s*\/\//) && !line.includes('import type')) {
      // Reset comment if we hit a non-comment non-import line
      if (!line.match(/^\s*$/)) lastComment = '';
    }
  }

  // Pass 2: find the active migrations array section and collect names in order.
  const arrayStart = indexContent.indexOf('export const migrations: Migration[] = [');
  if (arrayStart === -1) return [];
  const arrayEnd = indexContent.indexOf('];', arrayStart);
  if (arrayEnd === -1) return [];
  const arrayContent = indexContent.substring(arrayStart, arrayEnd);

  const activeNames = arrayContent.match(/\b([a-zA-Z]\w*Migration)\b/g) || [];
  const seen = new Set();

  // Pass 3: for each active name, read the corresponding file and extract the real `id:`.
  const migrations = [];
  for (const name of activeNames) {
    if (seen.has(name)) continue;
    seen.add(name);
    const info = importInfo[name];
    if (!info) continue;
    const filePath = path.join(scriptsDir, info.filePath + '.ts');
    if (!fs.existsSync(filePath)) continue;
    const fileContent = fs.readFileSync(filePath, 'utf-8');
    const id = extractMigrationId(fileContent);
    if (!id) continue;
    migrations.push({
      id,
      description: info.comment || id,
    });
  }

  return migrations;
}

/**
 * The migration list: live from a source checkout when there is one, otherwise
 * the generated list shipped in the package.
 */
function loadMigrationList(scriptsDir = SOURCE_SCRIPTS_DIR) {
  if (fs.existsSync(path.join(scriptsDir, 'index.ts'))) {
    return extractMigrationsFromSource(scriptsDir);
  }
  return require('./migrations.generated.js');
}

module.exports = {
  extractMigrationId,
  extractMigrationsFromSource,
  loadMigrationList,
};
