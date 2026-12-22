#!/usr/bin/env node
/**
 * Copy one platform's own packages out of a production install: the externals
 * of server/externals.json with everything they need, their platform binaries
 * included, and the npm CLI's dependencies. The Docker images lay the result
 * over the shipped tree (scripts/stage-standalone.mjs), which carries no
 * native package of the machine that built it.
 *
 * Node built-ins only, and only a few files of the repository: the Dockerfiles
 * run it in their install stage, which has no source tree.
 *
 * Usage: node scripts/copy-externals.mjs <installDir> <targetDir>
 *   <installDir>  where `npm ci --omit=dev` ran
 *   <targetDir>   gets node_modules/
 */

import { resolve } from 'node:path';

import {
  assertRecordedClosure,
  cliDependencies,
  closureExternals,
  copyPackages,
  installedClosure,
  readExternals,
} from './lib/standalone-tree.mjs';

const [installArg, targetArg] = process.argv.slice(2);
if (!installArg || !targetArg) {
  console.error('Usage: node scripts/copy-externals.mjs <installDir> <targetDir>');
  process.exit(1);
}
const installRoot = resolve(installArg);

const externals = readExternals();
const names = closureExternals(externals);
assertRecordedClosure(externals, installedClosure(installRoot, names));

const packages = installedClosure(installRoot, [...new Set([...names, ...cliDependencies()])], { platformPackages: true });
copyPackages({ installRoot, targetRoot: resolve(targetArg), packages, externals });
console.log(`Copied ${packages.length} packages: ${packages.map(({ path, version }) => `${path.replace(/^node_modules\//, '')}@${version}`).join(', ')}`);
