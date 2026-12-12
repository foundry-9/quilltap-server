#!/usr/bin/env node
/**
 * Fails when packages/plugin-sdk/ has its own copy of `zod` or `openai`.
 *
 * The SDK is built with the repository root's tools and never has its own
 * node_modules. The host, Jest and the bundled plugins compile `src/` in
 * the tree, so a module resolved from `src/` looks in this folder's
 * node_modules first: a local `openai` breaks the bundled plugins' type-check
 * (two `OpenAI` classes), and a local `zod` gives the host a second zod.
 * `.npmrc` stops `npm install` here from adding the peers; this check catches
 * a copy that arrives some other way.
 *
 * Runs from the SDK's `prebuild` and from `npm run lint` at the root.
 */

import { existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const nodeModules = join(packageRoot, 'node_modules');
const FORBIDDEN = ['zod', 'openai'];

const found = FORBIDDEN.filter((name) => existsSync(join(nodeModules, name)));

if (found.length > 0) {
  const where = relative(process.cwd(), nodeModules) || nodeModules;
  console.error(
    `${where} holds its own ${found.join(' and ')}. The plugin SDK is built with the repository root's ` +
      `tools and must not have its own node_modules: the in-tree host, Jest and the bundled plugins would ` +
      `resolve these copies instead of the root's. Remove ${where} and build again (npm run build there ` +
      `finds tsup and typescript at the root).`,
  );
  process.exit(1);
}
