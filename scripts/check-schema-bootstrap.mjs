#!/usr/bin/env node
/**
 * Fails when the schema snapshot a new instance is created from
 * (migrations/bootstrap/current-schema.generated.json) was generated against
 * a different list of migrations than migrations/scripts/ holds now.
 *
 * This is the quick half of the check, part of `npm run lint`: it catches a
 * migration added, removed or renamed without regenerating the snapshot. The
 * full comparison of the schema itself is
 * __tests__/integration/migrations/bootstrap-matches-chain.integration.test.ts.
 *
 *   npm run build:schema-bootstrap    regenerate the snapshot
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SNAPSHOT = 'migrations/bootstrap/current-schema.generated.json';

const require = createRequire(import.meta.url);
const { extractMigrationsFromSource } = require(path.join(ROOT, 'packages/quilltap/lib/migrations-source.js'));

const registered = extractMigrationsFromSource(path.join(ROOT, 'migrations/scripts')).map((m) => m.id);
if (registered.length === 0) {
  console.error('check-schema-bootstrap: found no migrations in migrations/scripts/index.ts.');
  process.exit(1);
}

let snapshot;
try {
  snapshot = JSON.parse(readFileSync(path.join(ROOT, SNAPSHOT), 'utf8'));
} catch (error) {
  console.error(`check-schema-bootstrap: could not read ${SNAPSHOT}: ${error.message}`);
  process.exit(1);
}

const covered = new Set(snapshot.migrationIds ?? []);
const known = new Set(registered);
const missing = registered.filter((id) => !covered.has(id));
const extra = [...covered].filter((id) => !known.has(id));

if (missing.length > 0 || extra.length > 0 || !snapshot.databases?.main?.objects?.length) {
  console.error(`check-schema-bootstrap: ${SNAPSHOT} is stale: run \`npm run build:schema-bootstrap\`.`);
  if (missing.length > 0) console.error(`  migrations it does not cover: ${missing.join(', ')}`);
  if (extra.length > 0) console.error(`  migrations it lists that are gone: ${extra.join(', ')}`);
  process.exit(1);
}

console.log(`check-schema-bootstrap: ${SNAPSHOT} covers all ${registered.length} migrations.`);
