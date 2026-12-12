#!/usr/bin/env tsx
/**
 * Builds the bundled plugins in plugins/dist/ from the root node_modules.
 *
 * The work is in scripts/lib/plugin-build.ts: one type-check
 * (`tsc -p plugins/tsconfig.json`), each manifest stamped with the host's
 * X.Y.Z, one esbuild call for every plugin, and the import guard.
 *
 * Usage:
 *   npm run build:plugins                       build every plugin
 *   tsx scripts/build-plugins.ts --check        compare with the tree, write nothing
 *   tsx scripts/build-plugins.ts --only qtap-plugin-curl [qtap-plugin-mcp …]
 *
 * `--check` exits 1 and names the stale files when a bundle or stamped
 * manifest differs from what is committed (`npm run lint` runs it). The build
 * refuses to run while any plugins/dist/*\/node_modules exists.
 */

import { buildBundledPlugins, PluginBuildError } from './lib/plugin-build';

function parseArgs(argv: readonly string[]): { check: boolean; only: string[] } {
  let check = false;
  const only: string[] = [];
  let readingOnly = false;
  for (const arg of argv) {
    if (arg === '--check') {
      check = true;
      readingOnly = false;
    } else if (arg === '--only') {
      readingOnly = true;
    } else if (readingOnly && !arg.startsWith('--')) {
      only.push(arg.replace(/\/+$/, '').replace(/^plugins\/dist\//, ''));
    } else {
      throw new PluginBuildError(`Unknown argument: ${arg}. Usage: build-plugins [--check] [--only <dir>…]`);
    }
  }
  if (readingOnly && only.length === 0) {
    throw new PluginBuildError('--only needs at least one plugin directory, e.g. --only qtap-plugin-curl');
  }
  return { check, only };
}

async function main(): Promise<void> {
  const { check, only } = parseArgs(process.argv.slice(2));
  const result = await buildBundledPlugins({ check, only });

  if (check) {
    if (result.changed.length > 0) {
      console.error(
        [
          `build-plugins --check: ${result.changed.length} file(s) differ from a fresh build:`,
          ...result.changed.map((file) => `  ${file}`),
          'Run `npm run build:plugins` and commit the result.',
        ].join('\n'),
      );
      process.exit(1);
    }
    console.log(`build-plugins --check: ${result.plugins.length} plugin bundle(s) and manifests are current.`);
    return;
  }

  if (result.changed.length === 0) {
    console.log(`Built ${result.plugins.length} plugin(s); nothing changed.`);
  } else {
    console.log(`Built ${result.plugins.length} plugin(s); wrote ${result.changed.length} file(s):`);
    for (const file of result.changed) console.log(`  ${file}`);
  }
}

main().catch((error: unknown) => {
  if (error instanceof PluginBuildError) {
    console.error(error.message);
  } else {
    console.error('Fatal error building plugins:', error);
  }
  process.exit(1);
});
