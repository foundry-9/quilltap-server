#!/usr/bin/env node
/**
 * Bundles the CLI's core: the server's own modules for the decisions the CLI
 * shares with it, so the CLI keeps no hand copy. Two entries, one rule:
 *
 *   lib/cli-core/index.ts          → packages/quilltap/lib/cli-core.generated.js
 *   lib/cli-core/plugins/index.ts  → packages/quilltap/lib/plugin-kit.generated.js
 *                                    (`quilltap plugins`, refactor-4-17-plugin-contract.md §5.10)
 *
 * The outputs are generated, committed and never edited. better-sqlite3 stays
 * external (the CLI opens its own driver and hands the connection in). There
 * is no logger stub: nothing either entry reaches imports a logger. The plugin
 * SDK is not bundled: the kit loads the SDK a plugin is lent at run time.
 *
 * In both modes the build fails when the files esbuild read for an entry
 * differ from the `inputs.json` beside it, the exact list of what that bundle
 * may contain; __tests__/unit/cli/cli-core-purity.test.ts holds the same lists
 * against the source's imports.
 *
 *   node scripts/build-cli-core.mjs           write the files
 *   node scripts/build-cli-core.mjs --check   fail when one is stale (npm run lint)
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, bundleForCli, generatedHeader, writeOrCheck } from './lib/cli-bundle.mjs';

const NAME = 'check-cli-core';
const check = process.argv.includes('--check');

const BUNDLES = [
  {
    entry: 'lib/cli-core/index.ts',
    inputs: 'lib/cli-core/inputs.json',
    out: 'packages/quilltap/lib/cli-core.generated.js',
    header: '// The Quilltap instance core for the CLI, bundled from lib/cli-core/index.ts',
  },
  {
    entry: 'lib/cli-core/plugins/index.ts',
    inputs: 'lib/cli-core/plugins/inputs.json',
    out: 'packages/quilltap/lib/plugin-kit.generated.js',
    header: "// The CLI's plugin kit, bundled from lib/cli-core/plugins/index.ts",
  },
];

for (const bundle of BUNDLES) {
  const { text, inputs } = await bundleForCli({
    entry: bundle.entry,
    external: ['better-sqlite3', 'better-sqlite3-multiple-ciphers'],
  });

  const listed = [...JSON.parse(readFileSync(path.join(ROOT, bundle.inputs), 'utf8'))].sort();
  const unlisted = inputs.filter((p) => !listed.includes(p));
  const unreached = listed.filter((p) => !inputs.includes(p));
  if (unlisted.length > 0 || unreached.length > 0) {
    console.error(`${NAME}: the bundle's inputs differ from ${bundle.inputs}.`);
    for (const p of unlisted) console.error(`  bundled but not listed: ${p}`);
    for (const p of unreached) console.error(`  listed but not bundled: ${p}`);
    console.error('A new input must be pure (Node built-ins and other inputs only; no logger) and listed there.');
    process.exit(1);
  }

  writeOrCheck({
    out: bundle.out,
    content:
      generatedHeader([
        bundle.header,
        '// by scripts/build-cli-core.mjs. Regenerate with `npm run build:cli-core`.',
      ]) + text,
    check,
    name: NAME,
    command: 'npm run build:cli-core',
  });
}
