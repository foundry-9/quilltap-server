#!/usr/bin/env node
/**
 * Bundles the theme engine for the `quilltap themes` CLI
 * (lib/themes/cli/index.ts → packages/quilltap/lib/theme-engine.generated.js).
 *
 * The output is generated, committed and never edited. zod and postcss are
 * bundled in, so the CLI gains no dependency; yauzl stays external (the CLI
 * already depends on it). The app logger is swapped for lib/themes/cli/logger.ts.
 * The bundling and the write-or-check step are scripts/lib/cli-bundle.mjs,
 * shared with scripts/build-cli-core.mjs.
 *
 *   node scripts/build-cli-theme-engine.mjs           write the file
 *   node scripts/build-cli-theme-engine.mjs --check   fail when it is stale (npm run lint)
 */

import path from 'node:path';
import { ROOT, bundleForCli, generatedHeader, writeOrCheck } from './lib/cli-bundle.mjs';

const { text } = await bundleForCli({
  entry: 'lib/themes/cli/index.ts',
  external: ['yauzl'],
  replace: { 'lib/logger': path.join(ROOT, 'lib/themes/cli/logger.ts') },
});

writeOrCheck({
  out: 'packages/quilltap/lib/theme-engine.generated.js',
  content:
    generatedHeader([
      '// The Quilltap theme engine for the CLI, bundled from lib/themes/cli/index.ts',
      '// by scripts/build-cli-theme-engine.mjs. Regenerate with `npm run build:cli-theme-engine`.',
    ]) + text,
  check: process.argv.includes('--check'),
  name: 'check-cli-theme-engine',
  command: 'npm run build:cli-theme-engine',
});
