#!/usr/bin/env node
/**
 * Builds the host's copy of the plugin SDK: the three entries the host lends
 * to every plugin it loads (`HOST_PROVIDED_MODULES` in the contract), as
 * CommonJS, at plugins/dist/_sdk/{index,runtime,openai-compatible}.js
 * (refactor-4-17-plugin-contract.md §5.2).
 *
 * The output is generated, committed and never edited. It lives under
 * plugins/dist/ because that directory already ships in the standalone tarball
 * and both Docker images, and the plugin scanner ignores names that are not
 * `qtap-plugin-*`. Each entry is bundled from packages/plugin-sdk/src with the
 * SDK's own names, `zod` and `openai` left as `require()` calls: the lending
 * resolver (lib/cli-core/plugins/load-module.ts) answers the SDK names with
 * these files and `zod` with the app's copy, and `openai` resolves from the
 * app's node_modules. Unminified, so a stack trace through it is readable.
 *
 *   node scripts/build-plugin-sdk-host-copy.mjs           write the files
 *   node scripts/build-plugin-sdk-host-copy.mjs --check   fail when one is stale (npm run lint)
 */

import { build } from 'esbuild';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SDK_SRC = 'packages/plugin-sdk/src';
const OUT_DIR = 'plugins/dist/_sdk';
const check = process.argv.includes('--check');

/** Each lent entry: the output name and its source. */
const ENTRIES = [
  { out: 'index', source: `${SDK_SRC}/index.ts`, request: '@quilltap/plugin-sdk' },
  { out: 'runtime', source: `${SDK_SRC}/runtime/index.ts`, request: '@quilltap/plugin-sdk/runtime' },
  { out: 'openai-compatible', source: `${SDK_SRC}/openai-compatible.ts`, request: '@quilltap/plugin-sdk/openai-compatible' },
];

/** Left as `require()` calls: the SDK's own entries, and what the host provides. */
const EXTERNAL = [
  '@quilltap/plugin-sdk',
  '@quilltap/plugin-sdk/*',
  'zod',
  'zod/*',
  'openai',
  'openai/*',
];

const result = await build({
  entryPoints: ENTRIES.map((entry) => ({ in: path.join(ROOT, entry.source), out: entry.out })),
  outdir: path.join(ROOT, OUT_DIR),
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  external: EXTERNAL,
  write: false,
  legalComments: 'none',
  minify: false,
  treeShaking: true,
  logLevel: 'warning',
  absWorkingDir: ROOT,
  charset: 'utf8',
});

const outputs = ENTRIES.map((entry) => {
  const file = result.outputFiles.find((f) => path.basename(f.path) === `${entry.out}.js`);
  if (!file) throw new Error(`esbuild produced no ${entry.out}.js`);
  const header =
    '// GENERATED FILE — DO NOT EDIT BY HAND.\n' +
    `// The host's copy of ${entry.request}, lent to every plugin Quilltap loads,\n` +
    `// bundled from ${entry.source} by scripts/build-plugin-sdk-host-copy.mjs.\n` +
    '// Regenerate with `npm run build:plugin-sdk-host-copy`.\n';
  return { rel: `${OUT_DIR}/${entry.out}.js`, text: header + file.text };
});

if (check) {
  const stale = outputs.filter(({ rel, text }) => {
    const abs = path.join(ROOT, rel);
    return !existsSync(abs) || readFileSync(abs, 'utf8') !== text;
  });
  if (stale.length > 0) {
    console.error(
      `check-plugin-sdk-host-copy: ${stale.map((s) => s.rel).join(', ')} ${stale.length === 1 ? 'is' : 'are'} stale or missing: run \`npm run build:plugin-sdk-host-copy\`.`,
    );
    process.exit(1);
  }
  console.log(`check-plugin-sdk-host-copy: ${OUT_DIR} is current.`);
} else {
  mkdirSync(path.join(ROOT, OUT_DIR), { recursive: true });
  for (const { rel, text } of outputs) {
    writeFileSync(path.join(ROOT, rel), text, 'utf8');
    console.log(`Wrote ${rel} (${Math.round(text.length / 1024)} KB)`);
  }
}
