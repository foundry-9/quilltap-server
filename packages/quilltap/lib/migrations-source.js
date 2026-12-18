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
 *
 * A file may define more than one migration. Given the name a migration is
 * exported under, the id is read from that export's own definition (from its
 * `export const` to the next one); without a name, or when the definition
 * holds no id, it is the first id in the file.
 */
function extractMigrationId(fileContent, exportName) {
  const definition = exportName ? exportDefinition(fileContent, exportName) : null;
  return (definition && firstId(definition, fileContent)) || firstId(fileContent, fileContent);
}

/** The text of `export const <name> ...`, up to the next top-level export. */
function exportDefinition(fileContent, exportName) {
  const start = fileContent.search(new RegExp(`^export\\s+const\\s+${exportName}\\b`, 'm'));
  if (start === -1) return null;
  const rest = fileContent.slice(start + 1);
  const next = rest.search(/^export\s/m);
  return next === -1 ? fileContent.slice(start) : fileContent.slice(start, start + 1 + next);
}

/**
 * The first `id:` in `text` that names an id: a string literal, or
 * `MIGRATION_ID` when the file declares that constant as a string literal
 * (a `MIGRATION_ID` taken from a factory's argument names nothing).
 */
function firstId(text, fileContent) {
  const constMatch = fileContent.match(/^\s*const\s+MIGRATION_ID\s*(?::\s*\w+\s*)?=\s*['"]([^'"]+)['"]/m);
  const pattern = constMatch
    ? /^\s*id:\s*(?:['"]([^'"]+)['"]|MIGRATION_ID\b)/m
    : /^\s*id:\s*['"]([^'"]+)['"]/m;
  const match = text.match(pattern);
  if (!match) return null;
  return match[1] || constMatch[1];
}

/**
 * Every `import { ... } from './file'` in index.ts, as name → { filePath, comment }.
 *
 * An import may name several migrations and span lines. A migration's
 * description is the `//` comment directly above its name inside the braces,
 * or else the one directly above the import.
 */
function readImports(indexContent) {
  const importInfo = {};
  const importPattern = /^import\s+\{([^}]*)\}\s+from\s+['"]\.\/([^'"]+)['"]/gm;
  let match;
  while ((match = importPattern.exec(indexContent)) !== null) {
    const [, names, filePath] = match;
    const above = commentDirectlyAbove(indexContent, match.index);
    let inner = '';
    for (const rawLine of names.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith('//')) {
        inner = line.replace(/^\/\/\s*/, '').trim();
        continue;
      }
      for (const part of line.split(',')) {
        const name = part.trim().split(/\s+as\s+/).pop();
        if (!/^\w+$/.test(name || '')) continue;
        importInfo[name] = { filePath, exportName: part.trim().split(/\s+as\s+/)[0], comment: inner || above };
      }
      inner = '';
    }
  }
  return importInfo;
}

/** The `//` comment on the line just before `index`, or ''. */
function commentDirectlyAbove(content, index) {
  const before = content.slice(0, index).replace(/\n$/, '');
  const line = before.slice(before.lastIndexOf('\n') + 1);
  const match = line.match(/^\s*\/\/\s+(.*)$/);
  return match ? match[1].trim() : '';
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

  // Pass 1: build name → { filePath, exportName, comment } from the imports.
  const importInfo = readImports(indexContent);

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
    const id = extractMigrationId(fileContent, info.exportName);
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
