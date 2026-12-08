#!/usr/bin/env node
/**
 * Bundles the CLI's core (lib/cli-core/index.ts →
 * packages/quilltap/lib/cli-core.generated.js): the server's own modules for
 * the decisions the CLI shares with it, so the CLI keeps no hand copy.
 *
 * The output is generated, committed and never edited. better-sqlite3 stays
 * external (the CLI opens its own driver and hands the connection in). There
 * is no logger stub: nothing the core reaches imports a logger.
 *
 * In both modes the build fails when the files esbuild read differ from
 * lib/cli-core/inputs.json, the exact list of what the bundle may contain;
 * __tests__/unit/cli/cli-core-purity.test.ts holds the same list against the
 * source's imports.
 *
 *   node scripts/build-cli-core.mjs           write the file
 *   node scripts/build-cli-core.mjs --check   fail when it is stale (npm run lint)
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, bundleForCli, generatedHeader, writeOrCheck } from './lib/cli-bundle.mjs';

const NAME = 'check-cli-core';
const INPUTS = 'lib/cli-core/inputs.json';

const { text, inputs } = await bundleForCli({
  entry: 'lib/cli-core/index.ts',
  external: ['better-sqlite3', 'better-sqlite3-multiple-ciphers'],
});

const listed = [...JSON.parse(readFileSync(path.join(ROOT, INPUTS), 'utf8'))].sort();
const unlisted = inputs.filter((p) => !listed.includes(p));
const unreached = listed.filter((p) => !inputs.includes(p));
if (unlisted.length > 0 || unreached.length > 0) {
  console.error(`${NAME}: the bundle's inputs differ from ${INPUTS}.`);
  for (const p of unlisted) console.error(`  bundled but not listed: ${p}`);
  for (const p of unreached) console.error(`  listed but not bundled: ${p}`);
  console.error('A new input must be pure (Node built-ins and other inputs only; no logger) and listed there.');
  process.exit(1);
}

writeOrCheck({
  out: 'packages/quilltap/lib/cli-core.generated.js',
  content:
    generatedHeader([
      '// The Quilltap instance core for the CLI, bundled from lib/cli-core/index.ts',
      '// by scripts/build-cli-core.mjs. Regenerate with `npm run build:cli-core`.',
    ]) + text,
  check: process.argv.includes('--check'),
  name: NAME,
  command: 'npm run build:cli-core',
});
