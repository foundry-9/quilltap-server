/**
 * What the shipped server tree holds, and where each part comes from
 * (docs/developer/features/v5-0-server.md §5.9). One tree goes to every
 * target: the release tarball that `npx quilltap` and the desktop shell
 * download is this tree, and both Dockerfiles copy it and add one platform's
 * native packages.
 *
 * Shared by scripts/stage-standalone.mjs (assembles the tree),
 * scripts/copy-externals.mjs (the Docker images' native packages),
 * scripts/build-standalone-tarball.mjs (packs it) and
 * scripts/assert-standalone-portable.mjs (checks it).
 *
 * Node built-ins only: the release workflow's tarball job and the Dockerfiles'
 * install stage run these scripts without the project's dependencies.
 */

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Where scripts/stage-standalone.mjs assembles the tree (git-ignored). */
export const STANDALONE_DIR = join(PROJECT_ROOT, 'dist', 'standalone');

/** The temporary production install's folder name begins with this, so a path to it can be found in the tree. */
export const INSTALL_DIR_PREFIX = 'quilltap-production-install-';

/**
 * The environment for the staged production install, and the names taken out
 * of it. npm refuses `allow-scripts` from the command line or the environment
 * in a project's own install (`EALLOWSCRIPTS`), and an `npm run` above this
 * script can hand the setting of a person's `.npmrc` down as
 * `npm_config_allow_scripts`. The install does not need it: the policy it
 * follows is `allowScripts` in the `package.json` copied beside it, and the
 * `.npmrc` files are still read.
 */
export function stagedInstallEnv(env = process.env) {
  const dropped = Object.keys(env).filter((name) => /^npm_config_allow[-_]scripts$/i.test(name));
  const kept = Object.fromEntries(Object.entries(env).filter(([name]) => !dropped.includes(name)));
  return { env: kept, dropped };
}

/**
 * A source map, by its file's name. A build writes them for whoever works on
 * the code (`vite.config.mts`); nothing opens one at run time, and the tree
 * holds none. A built file may still end by naming its map: Node reads that
 * line only under `--enable-source-maps`, and does without the file.
 */
export const isSourceMap = (path) => path.endsWith('.map');

const isJunk = (name) => name === '.DS_Store' || name === 'node_modules' || name === '.cache' || isSourceMap(name);

/**
 * The application's own files the running server reads relative to its working
 * directory, which is the tree's root. `path` is the same in the repository
 * and in the tree; `keep` narrows what of a folder ships; `requires` names
 * files that must be there. `readBy` says who opens it.
 *
 * `__tests__/unit/config/standalone-layout.test.ts` fails when server code
 * reads a top-level path from the working directory that is not here.
 */
export const APP_FILES = [
  {
    path: 'plugins/dist',
    readBy: 'the plugin scanner and the plugin SDK lent to plugins (lib/cli-core/plugins/load-module.ts)',
    requires: ['_sdk/index.js', '_sdk/runtime.js', '_sdk/openai-compatible.js'],
  },
  {
    path: 'help',
    readBy: 'the help pages (lib/help/help-doc-sync.ts)',
    keep: (name) => name.endsWith('.md'),
    requires: ['characters.md'],
  },
  {
    path: 'themes/bundled',
    readBy: 'the theme registry (lib/paths.ts getBundledThemesDir)',
    requires: ['art-deco/theme.json'],
  },
  {
    path: 'first-startup',
    readBy: 'the first start of a new instance (first-startup/index.ts, itself bundled)',
    keep: (name) => !name.endsWith('.ts'),
    requires: ['imports/lorian-and-riya.qtap', 'avatars/Lorian.webp', 'avatars/Riya.webp'],
  },
  {
    path: 'docs/CHANGELOG.md',
    readBy: 'the self_inventory tool (lib/tools/handlers/self-inventory/builders.ts)',
  },
  {
    path: 'docs/releases',
    readBy: 'the self_inventory tool (lib/tools/handlers/self-inventory/builders.ts)',
    keep: (name) => name.endsWith('.md'),
  },
];

/**
 * The Angular app: where `ng build` leaves it in the repository, and where the
 * tree holds it (`findStaticRoot`, server/http/static.ts, looks in both).
 * `requires` names the files the app asks for by a fixed address and cannot do
 * its work without; `namedAssets` finds every other one in the build itself.
 * It holds everything in `public/`, which the tree does not carry beside it.
 */
export const ANGULAR_APP = {
  built: 'dist/web',
  shipped: 'web',
  requires: [
    { file: 'pdf.worker.mjs', readBy: 'the PDF preview (web/src/app/surfaces/library/file-preview-pdf.ts)' },
    { file: 'emoji/emoji-index.v2.json', readBy: 'the emoji picker (lib/char-insert/profiles/emoji.ts)' },
    { file: 'unicode/unicode-index.v1.json', readBy: 'the character picker (lib/char-insert/profiles/unicode.ts)' },
  ],
};

/**
 * The files a built script or style sheet names by an address from the site's
 * root (`"/pdf.worker.mjs"`, `url(/fonts/Inter-Bold.woff2)`), without the
 * leading slash: pictures, icons, fonts and data copied from `public/`, which
 * the build does not rename and so does not check.
 */
export function namedAssets(source) {
  return [...new Set([...source.matchAll(/["'`(]\/((?:[\w.-]+\/)*[\w.-]+\.[a-z][a-z0-9]{1,4})["'`)]/g)].map((match) => match[1]))];
}

/** The server and the job child, as `vite build --app` leaves them; at the same paths in the tree. */
export const SERVER_BUNDLE = ['dist/server/main.mjs', 'dist/server/child-entry.mjs'];

/** `server/externals.json`, the one list of what the server's bundle leaves to `node_modules`. */
export function readExternals(projectRoot = PROJECT_ROOT) {
  return JSON.parse(readFileSync(join(projectRoot, 'server', 'externals.json'), 'utf8'));
}

function readManifest(packageDir) {
  return JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
}

/**
 * The folder `name` resolves to from inside `fromDir`, looking in each
 * `node_modules` upwards and no higher than `root`, as Node does; null when it
 * is not there.
 */
function resolvePackage(root, fromDir, name) {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    if (basename(dir) !== 'node_modules') {
      const candidate = join(dir, 'node_modules', name);
      if (existsSync(join(candidate, 'package.json'))) return candidate;
    }
    if (dir === root || dir === dirname(dir)) return null;
  }
}

/**
 * Every package `names` need at run time, themselves included, as installed
 * under `root/node_modules`: their `dependencies`, transitively, each resolved
 * from the package that asks for it, so a nested copy at another version is
 * found where it lies (the lockfile, `overrides` included, has already decided
 * the versions).
 *
 * - `platformPackages`: also the installed `optionalDependencies`, which is how
 *   sharp and @napi-rs/canvas carry their per-platform binaries.
 * - `skip`: names left out, with whatever only they need.
 *
 * Returns `[{ name, version, path }]`, `path` relative to `root`, sorted.
 * Throws when a dependency is not installed.
 */
export function installedClosure(root, names, { platformPackages = false, skip = [] } = {}) {
  const found = new Map();
  const visit = (name, fromDir, wantedBy, optional) => {
    if (skip.includes(name)) return;
    const dir = resolvePackage(root, fromDir, name);
    if (dir === null) {
      if (optional) return;
      throw new Error(`${name}, needed by ${wantedBy}, is not installed under ${root}`);
    }
    const path = relative(root, dir).split(sep).join('/');
    if (found.has(path)) return;
    const manifest = readManifest(dir);
    found.set(path, { name, version: manifest.version, path });
    const optionalNames = Object.keys(manifest.optionalDependencies ?? {});
    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
      // npm copies an optional dependency into `dependencies` in some manifests.
      if (!optionalNames.includes(dependency)) visit(dependency, dir, name, false);
    }
    if (platformPackages) for (const dependency of optionalNames) visit(dependency, dir, name, true);
  };
  for (const name of names) visit(name, root, 'server/externals.json', false);
  return [...found.values()].sort((a, b) => a.path.localeCompare(b.path));
}

/** The names of the externals that ship from a production install. */
export function closureExternals(externals) {
  return externals.external.filter((entry) => entry.ship === 'closure').map((entry) => entry.name);
}

/** The externals the shipped tree leaves out because whoever runs it supplies them. */
export function launcherSupplied(externals) {
  return externals.external.filter((entry) => entry.supplied === 'launcher').map((entry) => entry.name);
}

/** Fail when the installed closure is not the one `server/externals.json` records. */
export function assertRecordedClosure(externals, packages) {
  const installed = [...new Set(packages.map((entry) => entry.name))].sort();
  const recorded = [...externals.closure].sort();
  const added = installed.filter((name) => !recorded.includes(name));
  const gone = recorded.filter((name) => !installed.includes(name));
  if (added.length > 0 || gone.length > 0) {
    throw new Error(
      'The installed closure of the externals is not the one server/externals.json records; update its `closure`.' +
        (added.length > 0 ? ` New: ${added.join(', ')}.` : '') +
        (gone.length > 0 ? ` No longer needed: ${gone.join(', ')}.` : ''),
    );
  }
}

/** Whether `path` (forward slashes, relative to its package) matches an `externals.json` `files` pattern: `**` + `/*.ext` or `**` + `/name`. */
function matchesFilesPattern(path, pattern) {
  const match = /^\*\*\/(\*?)([^*/]+)$/.exec(pattern);
  if (!match) throw new Error(`server/externals.json: unsupported \`files\` pattern "${pattern}"`);
  const name = path.slice(path.lastIndexOf('/') + 1);
  return match[1] === '*' ? name.endsWith(match[2]) : name === match[2];
}

/**
 * Whether a package's file ships. Left out: type declarations and source maps,
 * and what a native build leaves beside its result, which is of no use at run
 * time and names the build machine's folders (node-pty on Linux, where it has
 * no prebuilt binary).
 */
export function shipsPackageFile(path, files) {
  if (isSourceMap(path) || /\.d\.m?ts$/.test(path)) return false;
  if (path.startsWith('build/') && /(?:^|\/)(?:obj\.target|\.deps|node_modules|Makefile|config\.gypi)(?:\/|$)|\.mk$|\.Makefile$/.test(path)) return false;
  return files === undefined || files.some((pattern) => matchesFilesPattern(path, pattern));
}

/** Copy one package folder without its nested `node_modules` (each nested package is an entry of its own). */
function copyPackage(source, target, files) {
  rmSync(target, { recursive: true, force: true });
  cpSync(source, target, {
    recursive: true,
    dereference: true,
    filter: (from) => {
      if (from === source) return true;
      const path = relative(source, from).split(sep).join('/');
      if (isJunk(basename(from))) return false;
      return isDirectory(from) ? shipsPackageFile(`${path}/`, undefined) : shipsPackageFile(path, files);
    },
  });
}

function isDirectory(path) {
  return statSync(path).isDirectory();
}

/** Copy `packages` (from `installedClosure`) out of `installRoot` into `targetRoot`, at the same paths. */
export function copyPackages({ installRoot, targetRoot, packages, externals }) {
  // Parents first: copying a package replaces its folder, nested packages included.
  for (const { name, path } of [...packages].sort((a, b) => a.path.length - b.path.length)) {
    const files = path === `node_modules/${name}` ? externals.external.find((entry) => entry.name === name)?.files : undefined;
    copyPackage(join(installRoot, path), join(targetRoot, path), files);
  }
}

/** Copy the application's own files (APP_FILES) from the repository into `targetRoot`. */
export function copyAppFiles(targetRoot, projectRoot = PROJECT_ROOT) {
  for (const { path, keep } of APP_FILES) {
    const source = join(projectRoot, path);
    const target = join(targetRoot, path);
    rmSync(target, { recursive: true, force: true });
    mkdirSync(dirname(target), { recursive: true });
    cpSync(source, target, {
      recursive: true,
      dereference: true,
      filter: (from) => from === source || (!isJunk(basename(from)) && (!keep || isDirectory(from) || keep(basename(from)))),
    });
  }
}

/**
 * The npm CLI's run-time dependencies (packages/quilltap/package.json) as the
 * root package installs them: the SQLite driver is there under its alias. The
 * Docker images carry the CLI and give it no `node_modules` of its own.
 */
export function cliDependencies(projectRoot = PROJECT_ROOT) {
  const root = readManifest(projectRoot).dependencies;
  const aliasOf = (name) => Object.keys(root).find((alias) => root[alias].startsWith(`npm:${name}@`));
  return Object.keys(readManifest(join(projectRoot, 'packages', 'quilltap')).dependencies).map((name) =>
    name in root ? name : (aliasOf(name) ?? name),
  );
}
