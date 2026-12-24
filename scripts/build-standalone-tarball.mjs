#!/usr/bin/env node
/**
 * Build Quilltap Standalone Tarball
 *
 * Builds the plugins, both UIs and the server (`npm run build`), assembles
 * them into dist/standalone/ (scripts/stage-standalone.mjs, which says what
 * the tree holds and where each part comes from), checks the tree
 * (scripts/assert-standalone-portable.mjs) and packs it as
 * quilltap-standalone-<version>.tar.gz in the repository's root. GitHub
 * Releases carries it; the `quilltap` npm package and the desktop shell
 * download it on first run.
 *
 * The output is platform-agnostic. It leaves out better-sqlite3 and sharp's
 * and @napi-rs/canvas's per-platform binaries: the `quilltap` npm package
 * links the ones npm installed on the user's machine into the extracted
 * tree's node_modules/, and the desktop shell puts its own there.
 *
 * To prove a tarball starts: node scripts/check-standalone-start.mjs
 *
 * Plain .mjs on purpose: the release workflow runs this in a job that never
 * `npm ci`s (it only consumes the tree build-app staged), so anything needing
 * tsx would have to be fetched from the registry mid-release at an unpinned
 * version. Same reasoning as the scripts it runs.
 *
 * Usage:
 *   node scripts/build-standalone-tarball.mjs
 *   node scripts/build-standalone-tarball.mjs --skip-build
 *     packs dist/standalone/ as it stands (the release workflow's artifact),
 *     or, when there is none, stages it from the builds already in the tree
 */

import { execFileSync, execSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { PROJECT_ROOT, STANDALONE_DIR } from './lib/standalone-tree.mjs';

const skipBuild = process.argv.includes('--skip-build');

function run(cmd, description) {
  console.log(`> ${description}`);
  try {
    execSync(cmd, { stdio: 'inherit', cwd: PROJECT_ROOT });
  } catch {
    console.error(`Failed: ${description}`);
    process.exit(1);
  }
}

// Read root version
const version = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf-8')).version;
const tarballName = `quilltap-standalone-${version}.tar.gz`;
const tarballPath = join(PROJECT_ROOT, tarballName);

console.log('==> Building Quilltap standalone tarball');
console.log(`    Version: ${version}`);
console.log(`    Output:  ${tarballName}`);
console.log('');

if (skipBuild) {
  console.log('==> Step 1/4: Skipping the build (--skip-build)');
} else {
  // The one build command: the plugins, both UIs and the server, as a person
  // runs it. The React pages' build is webpack's (`build:next` in package.json, and
  // why: docs/developer/rules/platform.md, "The server's build").
  console.log('==> Step 1/4: Building the plugins, the React pages, the server and the Angular app');
  run('npm run build', 'npm run build');
}

const treeGiven = skipBuild && existsSync(STANDALONE_DIR);
if (treeGiven) {
  console.log('==> Step 2/4: Using the tree already staged in dist/standalone/');
} else {
  console.log('==> Step 2/4: Staging the tree');
  run('node scripts/stage-standalone.mjs', 'Assembling dist/standalone/');
}

console.log('==> Step 3/4: Checking the tree');
run('node scripts/assert-standalone-portable.mjs', 'Asserting the tree is complete and portable');

console.log('==> Step 4/4: Creating the tarball');
rmSync(tarballPath, { force: true });
// The tree's contents, not the folder itself. macOS's tar would add a `._`
// companion file for each extended attribute; COPYFILE_DISABLE stops it.
execFileSync('tar', ['-czf', tarballPath, '-C', STANDALONE_DIR, '.'], {
  stdio: 'inherit',
  env: { ...process.env, COPYFILE_DISABLE: '1' },
});

// The staged tree is the tarball's source, not a result; one that was handed
// to this script is left as it was.
if (!treeGiven) rmSync(STANDALONE_DIR, { recursive: true, force: true });

console.log('');
console.log('==> Done!');
console.log(`    Tarball: ${tarballPath}`);
console.log(`    Size:    ${(statSync(tarballPath).size / (1024 * 1024)).toFixed(1)} MB`);
console.log(`    Version: ${version}`);
console.log('');
console.log('Prove that it starts: node scripts/check-standalone-start.mjs');
