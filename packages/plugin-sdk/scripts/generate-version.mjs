#!/usr/bin/env node
/**
 * Generates `src/contract/version.generated.ts` from the `version` field in
 * package.json.
 *
 * `SDK_VERSION` is a published, runtime-readable marker that the build stamps
 * into every plugin's manifest (`stampManifest`), so a hand-edited literal
 * would drift the moment someone bumped package.json without touching the
 * source. Generating it removes the chance to forget.
 *
 * Runs from `prebuild` and `pretypecheck`. The output is committed so a fresh
 * checkout (and the host, which compiles this package from source) type-checks
 * without a build first.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const outputPath = join(packageRoot, 'src', 'contract', 'version.generated.ts');

const { version } = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));

if (typeof version !== 'string' || version.length === 0) {
  throw new Error('package.json is missing a "version" field');
}

const contents = `/**
 * GENERATED FILE — DO NOT EDIT.
 *
 * Written by scripts/generate-version.mjs from the "version" field in
 * package.json. Bump the version there; this file follows on
 * \`npm run build\` / \`npm run typecheck\`.
 */

/** The version of \`@quilltap/plugin-sdk\`. */
export const SDK_VERSION = '${version}';
`;

let current = null;
try {
  current = readFileSync(outputPath, 'utf8');
} catch {
  // First run: the file does not exist yet.
}

if (current !== contents) {
  writeFileSync(outputPath, contents, 'utf8');
  console.log(`Generated src/contract/version.generated.ts (${version})`);
}
