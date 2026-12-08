#!/usr/bin/env node
/**
 * Checks the built package before it is packed, so `npm pack` and
 * `npm publish` cannot ship an empty or half-built SDK.
 *
 * Runs from `prepack`, after `npm run build`. For every entry in the
 * `exports` map it checks that each file the map names exists, that the
 * CommonJS and ESM builds load (the SDK's own name resolves to this package
 * by self-reference) and export the same names, and that the stamped
 * versions agree with package.json: `SDK_VERSION` equals `version`, and
 * `CONTRACT_VERSION` equals its major.
 */

import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
const require = createRequire(join(packageRoot, 'package.json'));

const problems = [];

/** Every file path a conditions object names, depth first. */
function targets(conditions, trail = []) {
  if (typeof conditions === 'string') return [{ trail, file: conditions }];
  return Object.entries(conditions).flatMap(([condition, value]) => targets(value, [...trail, condition]));
}

for (const field of ['main', 'module', 'types']) {
  if (!existsSync(join(packageRoot, pkg[field]))) problems.push(`"${field}" names ${pkg[field]}, which was not built`);
}

for (const required of ['README.md', 'LICENSE']) {
  if (!existsSync(join(packageRoot, required))) problems.push(`${required} is missing`);
}

const entries = Object.entries(pkg.exports).filter(([subpath]) => subpath !== './package.json');

for (const [subpath, conditions] of entries) {
  const files = targets(conditions);
  for (const { trail, file } of files) {
    if (!existsSync(join(packageRoot, file))) problems.push(`exports["${subpath}"].${trail.join('.')} names ${file}, which was not built`);
  }

  const cjsFile = files.find(({ trail }) => trail[0] === 'require' && trail.at(-1) === 'default');
  const esmFile = files.find(({ trail }) => trail[0] === 'import' && trail.at(-1) === 'default');
  if (!cjsFile || !esmFile) {
    problems.push(`exports["${subpath}"] needs both an import and a require build`);
    continue;
  }

  let cjsNames;
  let esmNames;
  try {
    cjsNames = Object.keys(require(join(packageRoot, cjsFile.file))).sort();
  } catch (error) {
    problems.push(`exports["${subpath}"]: ${cjsFile.file} does not load: ${error.message}`);
  }
  try {
    esmNames = Object.keys(await import(pathToFileURL(join(packageRoot, esmFile.file)).href)).sort();
  } catch (error) {
    problems.push(`exports["${subpath}"]: ${esmFile.file} does not load: ${error.message}`);
  }
  if (!cjsNames || !esmNames) continue;

  if (cjsNames.length === 0) problems.push(`exports["${subpath}"] exports nothing`);
  const onlyCjs = cjsNames.filter((name) => !esmNames.includes(name));
  const onlyEsm = esmNames.filter((name) => !cjsNames.includes(name) && name !== 'default');
  if (onlyCjs.length || onlyEsm.length) {
    problems.push(`exports["${subpath}"]: the builds differ (CommonJS only: ${onlyCjs.join(', ') || 'none'}; ESM only: ${onlyEsm.join(', ') || 'none'})`);
  }
}

const contractFile = join(packageRoot, pkg.main);
if (existsSync(contractFile)) {
  const contract = require(contractFile);
  if (contract.SDK_VERSION !== pkg.version) {
    problems.push(`SDK_VERSION is ${contract.SDK_VERSION}, package.json says ${pkg.version}`);
  }
  if (contract.CONTRACT_VERSION !== Number(pkg.version.split('.')[0])) {
    problems.push(`CONTRACT_VERSION is ${contract.CONTRACT_VERSION}, the package major is ${pkg.version.split('.')[0]}`);
  }
}

if (problems.length > 0) {
  console.error(`${pkg.name}@${pkg.version} is not ready to pack:`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

console.log(`${pkg.name}@${pkg.version}: ${entries.length} entries built and loaded, versions agree`);
