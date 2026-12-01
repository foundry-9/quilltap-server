#!/usr/bin/env node
/**
 * Writes the migration list the npm-installed `quilltap migrations` reads
 * (migrations/scripts/ → packages/quilltap/lib/migrations.generated.js).
 *
 * The npm package ships no migrations/scripts folder, so the CLI cannot read
 * the list live the way a source checkout does. The output is generated,
 * committed and never edited.
 *
 *   node scripts/build-cli-migrations.mjs           write the file
 *   node scripts/build-cli-migrations.mjs --check   fail when it is stale (npm run lint)
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = 'packages/quilltap/lib/migrations.generated.js';
const check = process.argv.includes('--check');

const require = createRequire(import.meta.url);
const { extractMigrationsFromSource } = require(path.join(ROOT, 'packages/quilltap/lib/migrations-source.js'));

const migrations = extractMigrationsFromSource(path.join(ROOT, 'migrations/scripts'));
if (migrations.length === 0) {
  console.error('build-cli-migrations: found no migrations in migrations/scripts/index.ts.');
  process.exit(1);
}

const output =
  '// GENERATED FILE — DO NOT EDIT BY HAND.\n' +
  '// The migration list for the npm-installed CLI, read from migrations/scripts/\n' +
  '// by scripts/build-cli-migrations.mjs. Regenerate with `npm run build:cli-migrations`.\n' +
  "'use strict';\n\n" +
  `module.exports = ${JSON.stringify(migrations, null, 2)};\n`;

const outPath = path.join(ROOT, OUT);
if (check) {
  const committed = existsSync(outPath) ? readFileSync(outPath, 'utf8') : null;
  if (committed !== output) {
    console.error(`check-cli-migrations: ${OUT} is ${committed === null ? 'missing' : 'stale'}: run \`npm run build:cli-migrations\`.`);
    process.exit(1);
  }
  console.log(`check-cli-migrations: ${OUT} is current.`);
} else {
  writeFileSync(outPath, output, 'utf8');
  console.log(`Wrote ${OUT} (${migrations.length} migrations)`);
}
