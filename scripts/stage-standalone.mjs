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
 *   - web/: `ng build`'s dist/web/, the Angular app;
 *   - dist/server/: `vite build --app`, the server and the job child;
 *   - server.js: scripts/standalone-server-bootstrap.js; package.json: the
 *     repository's;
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
import { basename, dirname, join, resolve } from 'node:path';

import {
  ANGULAR_APP,
  APP_FILES,
  INSTALL_DIR_PREFIX,
  PROJECT_ROOT,
  SERVER_BUNDLE,
  STANDALONE_DIR,
  assertRecordedClosure,
  closureExternals,
  copyAppFiles,
  copyPackages,
  installedClosure,
  isSourceMap,
  launcherSupplied,
  readExternals,
  stagedInstallEnv,
} from './lib/standalone-tree.mjs';

function fail(message) {
  console.error(`stage-standalone: ${message}`);
  process.exit(1);
}

/** Set once this run has begun writing dist/standalone/, and cleared when the tree is whole. */
let treeUnfinished = false;

// A tree this run started and did not finish is taken away again, however the
// run ends (`fail`, or an error thrown by a copy). Left behind, a later
// `build-standalone-tarball.mjs --skip-build` would take it for a staged tree.
process.on('exit', (code) => {
  if (code === 0 || !treeUnfinished) return;
  rmSync(STANDALONE_DIR, { recursive: true, force: true });
  console.error(`stage-standalone: removed the unfinished tree at ${STANDALONE_DIR}`);
});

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
  const { env, dropped } = stagedInstallEnv();
  if (dropped.length > 0) {
    console.log(`==> Not handing ${dropped.join(', ')} to the production install: npm refuses that setting from the environment there (EALLOWSCRIPTS). It follows allowScripts in package.json`);
  }
  // One command string: Windows starts npm through a shell.
  const result = spawnSync('npm ci --omit=dev --no-audit --no-fund', { cwd: dir, stdio: 'inherit', shell: true, env });
  if (result.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    fail(
      'the production install (npm ci --omit=dev) failed; npm\'s own error is above. '
      + 'It reads your npm configuration (.npmrc, NPM_CONFIG_* variables): a setting there that restricts install scripts or the registry applies to it too',
    );
  }
  return dir;
}

function stageExternals(installRoot) {
  const externals = readExternals();
  const names = closureExternals(externals);
  const closure = installedClosure(installRoot, names);
  assertRecordedClosure(externals, closure);

  // The bundle was built against the repository's own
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

  console.log(`==> Copied the externals and what they need (${shipped.length} packages): ${shipped.map(({ name, version }) => `${name}@${version}`).join(', ')}`);
}

const installFlag = process.argv.indexOf('--install');
const givenInstall = installFlag === -1 ? null : process.argv[installFlag + 1];
if (installFlag !== -1 && !givenInstall) fail('--install needs a folder');

for (const file of [...SERVER_BUNDLE, `${ANGULAR_APP.built}/index.html`, ...APP_FILES.map(({ path }) => path)]) {
  if (!existsSync(join(PROJECT_ROOT, file))) {
    fail(`${file} not found. Run npm run build first.`);
  }
}

rmSync(STANDALONE_DIR, { recursive: true, force: true });
treeUnfinished = true;
mkdirSync(STANDALONE_DIR, { recursive: true });

cpSync(join(PROJECT_ROOT, ANGULAR_APP.built), join(STANDALONE_DIR, ANGULAR_APP.shipped), {
  recursive: true,
  filter: (from) => !isSourceMap(from) && basename(from) !== '.DS_Store',
});
console.log(`==> Copied the Angular app: ${ANGULAR_APP.built}/ as ${ANGULAR_APP.shipped}/`);

cpSync(join(PROJECT_ROOT, 'dist', 'server'), join(STANDALONE_DIR, 'dist', 'server'), { recursive: true, filter: (from) => !isSourceMap(from) });
copyFileSync(join(PROJECT_ROOT, 'scripts', 'standalone-server-bootstrap.js'), join(STANDALONE_DIR, 'server.js'));
copyFileSync(join(PROJECT_ROOT, 'package.json'), join(STANDALONE_DIR, 'package.json'));
console.log('==> Copied dist/server/, server.js and package.json');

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
treeUnfinished = false;

console.log(`==> The tree is at ${STANDALONE_DIR}`);
