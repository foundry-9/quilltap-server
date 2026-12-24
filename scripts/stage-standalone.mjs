#!/usr/bin/env node
/**
 * Assemble the tree every packaged Quilltap runs from, into dist/standalone/
 * (docs/developer/features/v5-0-server.md §5.9). It is what the release
 * tarball holds and what both Docker images start from: `server.js` at the
 * root, the root as the working directory, and `node_modules/` where the CLI,
 * the desktop shell or the image puts its own native builds.
 *
 * It holds no native package of the machine that builds it (node-pty excepted,
 * which carries its own prebuilds for macOS and Windows), so one tree, built
 * once, serves every platform.
 *
 * Where each part comes from:
 *   - .next/, package.json and Next's own packages: `next build --webpack`'s
 *     standalone output, which renders the React pages (`QUILLTAP_UI=react`)
 *     until React is deleted (5.0 cutover, C3);
 *   - .next/static/: the same build's browser files;
 *   - web/: `ng build`'s dist/web/, the Angular app, which is the default UI;
 *   - dist/server/: `vite build --app`, the server and the job child;
 *   - server.js: scripts/standalone-server-bootstrap.js;
 *   - the packages of server/externals.json and everything they need: a
 *     production install (`npm ci --omit=dev` from the lockfile);
 *   - what the server reads from its working directory: the repository
 *     (APP_FILES in scripts/lib/standalone-tree.mjs).
 *
 * Source maps stay behind, wherever they come from: `npm run build` writes
 * about 50 MB of them to dist/server/ for whoever works on the code.
 *
 * It builds nothing: run `npm run build` first, as
 * scripts/build-standalone-tarball.mjs, the Dockerfile and release.yml do.
 *
 * Usage: node scripts/stage-standalone.mjs [--install <dir>]
 *   --install <dir>  a production install of this package.json and lockfile to
 *                    copy the externals from. Without it, one is made in a
 *                    temporary folder and removed.
 */

import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';

import {
  ANGULAR_APP,
  APP_FILES,
  BUILT_FILES,
  INSTALL_DIR_PREFIX,
  PROJECT_ROOT,
  STANDALONE_DIR,
  assertRecordedClosure,
  closureExternals,
  copyAppFiles,
  copyPackages,
  installedClosure,
  isSourceMap,
  launcherSupplied,
  platformPackageNames,
  readExternals,
} from './lib/standalone-tree.mjs';

const NEXT_STANDALONE = join(PROJECT_ROOT, '.next', 'standalone');

function fail(message) {
  console.error(`stage-standalone: ${message}`);
  process.exit(1);
}

/** The `version` of an installed package, or null. */
function versionAt(root, path) {
  const file = join(root, path, 'package.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).version : null;
}

/** Install the production dependencies, as locked, into a new temporary folder. */
function productionInstall() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), INSTALL_DIR_PREFIX)));
  // The two scripts are the root package's `postinstall`.
  for (const file of ['package.json', 'package-lock.json', 'scripts/fix-node-pty-permissions.js', 'scripts/sync-pdf-worker.js']) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    copyFileSync(join(PROJECT_ROOT, file), join(dir, file));
  }
  // One command string: Windows starts npm through a shell.
  const result = spawnSync('npm ci --omit=dev --no-audit --no-fund', { cwd: dir, stdio: 'inherit', shell: true });
  if (result.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    fail('the production install (npm ci --omit=dev) failed');
  }
  return dir;
}

function stageExternals(installRoot) {
  const externals = readExternals();
  const names = closureExternals(externals);
  const closure = installedClosure(installRoot, names);
  assertRecordedClosure(externals, closure);

  // The bundle and the pages were built against the repository's own
  // node_modules: what ships beside them has to be the same versions.
  const drifted = closure.filter(({ path, version }) => versionAt(PROJECT_ROOT, path) !== version);
  if (drifted.length > 0) {
    throw new Error(
      `node_modules does not match package-lock.json (${drifted
        .map(({ path, version }) => `${path} is ${versionAt(PROJECT_ROOT, path) ?? 'missing'}, locked at ${version}`)
        .join('; ')}). Run npm ci and build again.`,
    );
  }

  const shipped = installedClosure(installRoot, names, { skip: launcherSupplied(externals) });
  copyPackages({ installRoot, targetRoot: STANDALONE_DIR, packages: shipped, externals });

  // Next traced some of the natives for the pages; each target brings its own.
  for (const name of [...launcherSupplied(externals), ...platformPackageNames(installRoot, closure)]) {
    rmSync(join(STANDALONE_DIR, 'node_modules', name), { recursive: true, force: true });
  }
  console.log(`==> Copied the externals and what they need (${shipped.length} packages): ${shipped.map(({ name, version }) => `${name}@${version}`).join(', ')}`);
}

const installFlag = process.argv.indexOf('--install');
const givenInstall = installFlag === -1 ? null : process.argv[installFlag + 1];
if (installFlag !== -1 && !givenInstall) fail('--install needs a folder');

for (const file of [...BUILT_FILES.serverBundle, ...BUILT_FILES.pages, '.next/standalone', `${ANGULAR_APP.built}/index.html`, ...APP_FILES.map(({ path }) => path)]) {
  if (!existsSync(join(PROJECT_ROOT, file))) {
    fail(`${file} not found. Run npm run build first.`);
  }
}

rmSync(STANDALONE_DIR, { recursive: true, force: true });
mkdirSync(STANDALONE_DIR, { recursive: true });

for (const entry of ['.next', 'node_modules', 'package.json']) {
  cpSync(join(NEXT_STANDALONE, entry), join(STANDALONE_DIR, entry), {
    recursive: true,
    dereference: true,
    filter: (from) => !isSourceMap(from) && !(/\.d\.m?ts$/.test(from) && relative(NEXT_STANDALONE, from).startsWith('node_modules')),
  });
}
cpSync(join(PROJECT_ROOT, '.next', 'static'), join(STANDALONE_DIR, '.next', 'static'), { recursive: true, filter: (from) => !isSourceMap(from) });
console.log("==> Copied the React pages: Next's standalone output and .next/static");

cpSync(join(PROJECT_ROOT, ANGULAR_APP.built), join(STANDALONE_DIR, ANGULAR_APP.shipped), {
  recursive: true,
  filter: (from) => !isSourceMap(from) && basename(from) !== '.DS_Store',
});
console.log(`==> Copied the Angular app: ${ANGULAR_APP.built}/ as ${ANGULAR_APP.shipped}/`);

cpSync(join(PROJECT_ROOT, 'dist', 'server'), join(STANDALONE_DIR, 'dist', 'server'), { recursive: true, filter: (from) => !isSourceMap(from) });
copyFileSync(join(PROJECT_ROOT, 'scripts', 'standalone-server-bootstrap.js'), join(STANDALONE_DIR, 'server.js'));
console.log('==> Copied dist/server/ and server.js');

copyAppFiles(STANDALONE_DIR);
console.log(`==> Copied ${APP_FILES.map(({ path }) => path).join(', ')}`);

const installRoot = givenInstall ? resolve(givenInstall) : productionInstall();
let problem = null;
try {
  stageExternals(installRoot);
} catch (error) {
  problem = error;
}
// Before `fail`, which exits at once.
if (!givenInstall) rmSync(installRoot, { recursive: true, force: true });
if (problem) fail(problem.message);

console.log(`==> The tree is at ${STANDALONE_DIR}`);
