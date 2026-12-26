/**
 * Plugin module loading, with the modules the host lends.
 *
 * The one place that requires a plugin's main file and the one place that
 * patches Node's module resolution (`Module._resolveFilename`) to do it. The
 * host's plugin loader (`lib/plugins/loader.ts`) calls it; it lives under
 * `lib/cli-core/` so the CLI's plugin kit can bundle the same code
 * (refactor-4-17-plugin-contract.md §5.5, §5.10).
 *
 * Pure: Node built-ins only, no logger, no app modules. A caller that wants a
 * line logged passes `log`; when it is left out nothing is logged.
 *
 * @module cli-core/plugins/load-module
 */

import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import NodeModuleObject from 'node:module';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { types } from 'node:util';

import { nodeRequire } from '../../utils/node-require';
import { parseJsonOr } from '../../utils/safe-json';

// ============================================================================
// THE NATIVE REQUIRE
// ============================================================================

// A plugin is loaded with Node's own require (`nodeRequire`), never a
// bundler's: a plugin is a CommonJS file on disk, outside every bundle.
// `Module._resolveFilename` is reached through `node:module`'s default export,
// the CommonJS `Module` itself; an ES module namespace could not be patched.
interface NodeModuleParent {
  filename?: string;
  paths?: string[];
}
interface NodeModuleInternal {
  _resolveFilename: (request: string, parent: NodeModuleParent | null, isMain: boolean, options?: object) => string;
  _nodeModulePaths: (from: string) => string[];
  /** The file each request was found at, trusted by Node without another look at the disk. */
  _pathCache?: Record<string, string>;
}

const nativeRequire: NodeRequire = nodeRequire;
const NodeModule = NodeModuleObject as unknown as NodeModuleInternal;

// ============================================================================
// LENT MODULES
// ============================================================================

/**
 * The folder of bundled plugins under an app root (`<app>/plugins/dist`). The
 * plugin scanner reads bundled plugins from here (`PLUGINS_DIST_DIR` in
 * `lib/plugins/manifest-loader.ts`) and the host's copy of the plugin SDK
 * sits beside them, so both are found wherever the app is laid out.
 */
export function bundledPluginsDir(appRoot: string = process.cwd()): string {
  return join(appRoot, 'plugins', 'dist');
}

/** The host's copy of the plugin SDK, built by `scripts/build-plugin-sdk-host-copy.mjs`. */
export function hostSdkDir(appRoot: string = process.cwd()): string {
  return join(bundledPluginsDir(appRoot), '_sdk');
}

/**
 * The SDK entries the host lends, by request, and the file in the host's copy
 * that answers each. With `zod`, these are the contract's
 * `HOST_PROVIDED_MODULES` (a test holds the two equal).
 */
const HOST_SDK_FILES: Readonly<Record<string, string>> = {
  '@quilltap/plugin-sdk': 'index.js',
  '@quilltap/plugin-sdk/runtime': 'runtime.js',
  '@quilltap/plugin-sdk/openai-compatible': 'openai-compatible.js',
};

/**
 * Modules the host lends to plugins: the contract's `HOST_PROVIDED_MODULES`,
 * the plugin SDK's three run-time entries and `zod` (with every `zod/…`
 * subpath). They always resolve to the host's copy, before the plugin's own
 * resolution (a test holds this list equal to the contract's). React is not
 * lent: contract 1 has no React surface (refactor-4-17-plugin-contract.md
 * §5.2). Anything else a plugin must bundle.
 */
export const HOST_LENT_MODULES = [
  '@quilltap/plugin-sdk',
  '@quilltap/plugin-sdk/runtime',
  '@quilltap/plugin-sdk/openai-compatible',
  'zod',
] as const;

/** Packages lent together with every subpath (`zod/v4`, `zod/mini`, …). */
const LENT_WITH_SUBPATHS: readonly string[] = ['zod'];

const LENT_EXACT = new Set<string>(HOST_LENT_MODULES);

/** Whether the host lends this module request to plugins. */
export function isHostLentModule(request: string): boolean {
  if (LENT_EXACT.has(request)) return true;
  return LENT_WITH_SUBPATHS.some((name) => request.startsWith(`${name}/`));
}

// ============================================================================
// LOADING
// ============================================================================

/** A line the loader may log: a message and its details. */
export type LoadModuleLog = (message: string, meta: Record<string, unknown>) => void;

/**
 * How the host itself loaded the packages it lends, and so which of a dual
 * package's two builds a plugin must be given to share the host's copy. `zod`
 * ships an ES module build (`import`) and a CommonJS build (`require`), and
 * Node keeps one instance of each: the server under Vite's runner and in its
 * ES-module bundle imports the first, tsx, Jest and the CLI require the
 * second. A plugin is CommonJS, so lent by ordinary resolution it would get
 * the CommonJS build whatever the host uses; `'esm'` resolves the lent
 * package with the `import` condition instead, and Node's `require` of that
 * ES module returns the instance the host imported.
 */
export type LentModuleFormat = 'esm' | 'commonjs';

/** The conditions a lent package resolves with when the host loaded it as an ES module. */
const ESM_CONDITIONS: ReadonlySet<string> = new Set(['node', 'import']);

export interface LoadModuleOptions {
  /**
   * Drop the main file from Node's require cache first, so the file on disk
   * is read afresh (an upgrade, a rebuilt development plugin). With
   * {@link pluginDir}, drop the plugin's other files too.
   */
  fresh: boolean;
  /**
   * The plugin's folder. With `fresh`, every module cached from inside it is
   * dropped, not only the main file, so the files the main file requires are
   * read afresh as well. Modules lent to the plugin stay, and so do native
   * addons (`.node`), which cannot always be loaded twice. ES modules (with
   * the files they loaded) and `package.json` files Node keeps whatever is dropped here
   * ({@link checkHeldFiles} finds the ones that changed). Leave it out to
   * load one more file of a plugin that is already running: dropping the
   * folder then would give that file its own copies of the inner modules the
   * running plugin holds.
   */
  pluginDir?: string;
  /**
   * The app root: its `node_modules` holds the lent packages and its
   * `plugins/dist/_sdk/` the lent SDK. Default: `process.cwd()`.
   */
  appRoot?: string;
  /**
   * Where the plugin SDK is lent from. `host-copy` (the default, the host's
   * way): the app's `plugins/dist/_sdk/`. `node-modules`: the SDK package in
   * the app root's `node_modules`, resolved like `zod`. `quilltap plugins
   * validate` uses the second for a plugin outside a Quilltap checkout, so it
   * checks the plugin against the SDK its author built with
   * (refactor-4-17-plugin-contract.md §8).
   */
  sdkFrom?: 'host-copy' | 'node-modules';
  /**
   * How the host loaded its own lent packages ({@link LentModuleFormat}).
   * Default `'commonjs'`, the CLI's way.
   */
  hostFormat?: LentModuleFormat;
  /** Receives a line for each lent module. */
  log?: LoadModuleLog;
}

/**
 * Where `request` resolves from `fromDir` by Node's own resolution (its
 * `require` conditions), or null when it does not resolve. The plugin kit
 * finds a plugin's own copy of the SDK with it.
 */
export function resolveModuleFrom(request: string, fromDir: string): string | null {
  try {
    return nativeRequire.resolve(request, { paths: [fromDir] });
  } catch {
    return null;
  }
}

/** The absolute path of a plugin's main file. */
export function resolvePluginMain(pluginPath: string, main?: string): string {
  return resolve(pluginPath, main || 'index.js');
}

function clearRequireCache(modulePath: string): void {
  // Under tsx the main file is cached under its own path (see the resolver
  // below), which `require.resolve` would not give back.
  delete nativeRequire.cache[modulePath];
  try {
    const resolvedPath = nativeRequire.resolve(modulePath);
    delete nativeRequire.cache[resolvedPath];
  } catch {
    // Not loaded yet, or not resolvable: the require below reports it.
  }
}

/** The lent packages' names, without subpaths (`@quilltap/plugin-sdk`, `zod`). */
const LENT_PACKAGES: ReadonlySet<string> = new Set(
  HOST_LENT_MODULES.map((request) => request.split('/').slice(0, request.startsWith('@') ? 2 : 1).join('/')),
);

/** The real path, or the path itself when it does not exist (a file an upgrade removed). */
function realPathOf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * The real path of a module file about to be required. A path with no file of
 * its own (Node will add the extension, or report it missing) gets its
 * folder's real path.
 */
function realModulePath(modulePath: string): string {
  const real = realPathOf(modulePath);
  return real === modulePath ? join(realPathOf(dirname(modulePath)), basename(modulePath)) : real;
}

/** Which files are a plugin's own, given its folder. */
interface PluginFolder {
  /** The folder's real path, with a trailing separator. */
  realPrefix: string;
  /** The file is inside the folder, not only linked from it. */
  isInside(file: string): boolean;
  /** The file belongs to a package lent to the plugin from its own folder. */
  isLent(file: string): boolean;
}

/**
 * Node caches a file under its real path, and a linked plugin's folder is a
 * symlink, so both forms of the folder are matched. A module reached through
 * a link that leads out of the folder is not the plugin's own.
 */
function pluginFolder(pluginDir: string): PluginFolder {
  const linkPrefix = resolve(pluginDir) + sep;
  const realPrefix = realPathOf(resolve(pluginDir)) + sep;
  const lentPrefixes = [...LENT_PACKAGES].map((name) => join(realPrefix, 'node_modules', name) + sep);
  const isInside = (file: string): boolean => {
    if (!file.startsWith(linkPrefix) && !file.startsWith(realPrefix)) return false;
    const real = realPathOf(file);
    // A file that is gone keeps the path it was cached under, link and all.
    return real.startsWith(realPrefix) || real === file;
  };
  const isLent = (file: string): boolean => lentPrefixes.some((prefix) => realPathOf(file).startsWith(prefix));
  return { realPrefix, isInside, isLent };
}

/**
 * Drop every module cached from inside a plugin's folder, except what was
 * lent to it and native addons. Returns how many were dropped.
 */
function clearPluginFolder(pluginDir: string): number {
  const { isInside, isLent } = pluginFolder(pluginDir);

  // Where Node found each request, or an inner module that moved
  // (`lib/a.js` to `lib/a/index.js`) would be looked for at its old place.
  const pathCache = NodeModule._pathCache ?? {};
  for (const [request, file] of Object.entries(pathCache)) {
    if (isInside(file)) delete pathCache[request];
  }

  let dropped = 0;
  for (const file of Object.keys(nativeRequire.cache)) {
    if (file.endsWith('.node') || !isInside(file) || isLent(file)) continue;
    delete nativeRequire.cache[file];
    dropped += 1;
  }
  return dropped;
}

// ============================================================================
// FILES NODE CANNOT READ AGAIN
// ============================================================================

/**
 * What Node holds of each file it cannot read again in this process, by real
 * path: a fingerprint of the first version loaded. The caller keeps one for
 * the life of the process and hands it to {@link checkHeldFiles}.
 */
export type HeldFiles = Map<string, string>;

/** The `package.json` fields Node resolves and loads modules by. */
const RESOLUTION_FIELDS = ['main', 'exports', 'imports', 'type'] as const;

/** A relative path to a script, quoted, as an `import`, `import()` or `require` names it. */
const RELATIVE_SCRIPT = /(['"`])(\.{1,2}\/[^'"`\n]+\.[cm]?js)\1/g;

/** Any relative path given to `import`, `import()`, `require` or `from`: JSON, or no extension, too. */
const RELATIVE_LOAD = /\b(?:from|import|require)\s*\(?\s*(['"`])(\.{1,2}(?:\/[^'"`\n]*)?)\1/g;

/** What Node's `require` adds, in turn, to a path that names no file. */
const REQUIRE_SUFFIXES = ['', '.js', '.json', '.node', '/index.js', '/index.json'] as const;

function readPackageJson(file: string): Record<string, unknown> | null {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const parsed = parseJsonOr<unknown>(raw, null);
  return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
}

/**
 * A fingerprint of a held file as it is on disk, or null when it cannot be
 * read. Of a `package.json` only the fields Node goes by count, so a new
 * version number alone is no change. The plugin's own `main` does not count
 * either: its main file is required by path.
 */
function heldFingerprint(file: string, realPrefix: string): string | null {
  if (basename(file) === 'package.json') {
    const manifest = readPackageJson(file);
    if (!manifest) return null;
    const isOwn = dirname(file) + sep === realPrefix;
    return JSON.stringify(RESOLUTION_FIELDS.map((field) => (isOwn && field === 'main' ? null : (manifest[field] ?? null))));
  }
  try {
    return createHash('sha256').update(readFileSync(file)).digest('hex');
  } catch {
    return null;
  }
}

/** The `package.json` files from a module's folder up to the plugin's own. */
function packageJsonsAbove(file: string, realPrefix: string): string[] {
  const found: string[] = [];
  for (let dir = dirname(file); (dir + sep).startsWith(realPrefix); dir = dirname(dir)) {
    const manifest = join(dir, 'package.json');
    if (readPackageJson(manifest)) found.push(manifest);
  }
  return found;
}

/**
 * Whether Node loads this script as an ES module. A `.js` file in the require
 * cache shows it by what it exports (a CommonJS build may tag its exports
 * `Module`, so the tag does not settle it). Of one that is not there, the
 * nearest `package.json` says.
 */
function isEsModule(file: string, realPrefix: string): boolean {
  const extension = extname(file);
  if (extension !== '.js') return extension === '.mjs';
  const cached = nativeRequire.cache[file];
  if (cached) return types.isModuleNamespaceObject(cached.exports);
  const [nearest] = packageJsonsAbove(file, realPrefix);
  return nearest !== undefined && readPackageJson(nearest)?.type === 'module';
}

/** The file a relative path in `fromFile` leads to, by real path, or null when there is none. */
function relativeTarget(fromFile: string, relative: string): string | null {
  const named = resolve(dirname(fromFile), relative);
  for (const suffix of REQUIRE_SUFFIXES) {
    if (statSync(named + suffix, { throwIfNoEntry: false })?.isFile()) return realPathOf(named + suffix);
  }
  return null;
}

/**
 * The files of a plugin that Node reads once and keeps: the ES modules it
 * uses with every file they load, native addons, and the `package.json` of
 * each package it uses. An ES module is never run again, so a CommonJS or
 * JSON file it loaded stays old in it, whatever leaves the require cache, and
 * so does what that CommonJS file required in turn.
 *
 * Node does not say which ES modules it has loaded, so they are found from
 * the modules in the require cache by the relative paths the sources name. A
 * failed load leaves `entry` and what led to the failure out of that cache, so
 * then every script named from `entry` on is followed. A script no loaded file
 * names, such as a build configuration, is not counted.
 */
function filesNodeKeeps(
  entry: string,
  folder: PluginFolder,
  loadFailed: boolean,
): { esModuleFiles: Set<string>; others: Set<string> } {
  const isOwn = (file: string): boolean => folder.isInside(file) && !folder.isLent(file);
  const esModuleFiles = new Set<string>();
  const others = new Set<string>();
  const seen = new Set<string>();
  const queue = [entry, ...Object.keys(nativeRequire.cache)]
    .filter(isOwn)
    .map((file) => ({ file: realPathOf(file), fromEsModule: false }));

  for (let next = queue.pop(); next; next = queue.pop()) {
    const { file, fromEsModule } = next;
    // A file seen in the require cache is looked at again if an ES module leads to it.
    if (seen.has(file) && (!fromEsModule || esModuleFiles.has(file))) continue;
    seen.add(file);
    for (const manifest of packageJsonsAbove(file, folder.realPrefix)) others.add(manifest);
    if (basename(file) === 'package.json') continue;
    if (file.endsWith('.node')) {
      others.add(file);
      continue;
    }
    const isKept = fromEsModule || isEsModule(file, folder.realPrefix);
    if (isKept) esModuleFiles.add(file);
    if (!/\.[cm]?js$/.test(file)) continue;
    let source: string;
    try {
      source = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const named = [...source.matchAll(RELATIVE_SCRIPT), ...(isKept ? source.matchAll(RELATIVE_LOAD) : [])];
    for (const [, , relative] of named) {
      const target = relativeTarget(file, relative);
      if (target === null || !isOwn(target)) continue;
      // After a load that worked, a CommonJS file in use is in the require cache.
      if (loadFailed || isKept || isEsModule(target, folder.realPrefix)) {
        queue.push({ file: target, fromEsModule: isKept });
      }
    }
  }
  return { esModuleFiles, others };
}

/** Whether a load failed before Node ran the ES modules, in which case it reads them again next time. */
function failedBeforeRunning(error: unknown): boolean {
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
  return name === 'SyntaxError' || (typeof code === 'string' && /^(ERR_|MODULE_NOT_FOUND$)/.test(code));
}

/**
 * The files of a plugin that changed since Node loaded them and that it cannot
 * read again: an ES module or a file one loaded, a `package.json` or a native
 * addon, none of which Node has a public way to drop. The plugin runs on their old version until
 * the process restarts. Call it right after a fresh load of `modulePath`,
 * with the error if the load threw. A file seen for the first time is added
 * to `held`; one already there is never replaced, since Node keeps the first.
 */
export function checkHeldFiles(
  modulePath: string,
  pluginDir: string,
  held: HeldFiles,
  failure?: { error: unknown },
): string[] {
  const folder = pluginFolder(pluginDir);
  const { esModuleFiles, others } = filesNodeKeeps(realModulePath(modulePath), folder, failure !== undefined);
  if (failure) {
    // A package whose main file could not be found is not in the require cache.
    for (const file of held.keys()) {
      if (basename(file) === 'package.json' && file.startsWith(folder.realPrefix)) others.add(file);
    }
  }

  const stale: string[] = [];
  for (const file of [...others, ...esModuleFiles]) {
    const current = heldFingerprint(file, folder.realPrefix);
    if (current === null) continue;
    const loaded = held.get(file);
    if (loaded !== undefined) {
      if (loaded !== current) stale.push(file);
    } else if (!failure || !esModuleFiles.has(file) || !failedBeforeRunning(failure.error)) {
      held.set(file, current);
    }
  }
  return stale.sort();
}

type ResolveFilename = NodeModuleInternal['_resolveFilename'];

/**
 * The app's copy of a lent module: the SDK from its host copy (unless it is
 * lent from `node_modules`), a package from the app's node_modules, in the
 * build `hostFormat` names.
 */
function lentResolver(
  options: Pick<LoadModuleOptions, 'appRoot' | 'sdkFrom' | 'hostFormat'>,
  resolveFilename: ResolveFilename,
): (self: unknown, request: string, isMain: boolean, resolveOptions?: object) => string {
  const appRoot = options.appRoot ?? process.cwd();
  const appNodeModules = join(appRoot, 'node_modules');
  const appModulePaths = NodeModule._nodeModulePaths(appNodeModules);
  const sdkDir = options.sdkFrom === 'node-modules' ? null : hostSdkDir(appRoot);
  return (self, request, isMain, resolveOptions) => {
    const sdkFile = HOST_SDK_FILES[request];
    if (sdkFile && sdkDir !== null) return join(sdkDir, sdkFile);
    // `conditions` is an internal option of `Module._resolveFilename` (Node
    // 24 honours it). A Node that ignores it hands back the `require` build:
    // a second copy of the package, with no error. The host checks for that
    // (`checkLentModuleIdentity` in lib/plugins/loader.ts).
    return resolveFilename.call(
      self,
      request,
      { filename: join(appNodeModules, 'index.js'), paths: appModulePaths },
      isMain,
      options.hostFormat === 'esm' ? { ...resolveOptions, conditions: ESM_CONDITIONS } : resolveOptions,
    );
  };
}

/**
 * The file a lent module request resolves to for a plugin, as
 * {@link loadPluginModuleFile} would lend it, without loading anything.
 *
 * @throws When the app has no copy of the module
 */
export function resolveLentModule(
  request: string,
  options: Pick<LoadModuleOptions, 'appRoot' | 'sdkFrom' | 'hostFormat'> = {},
): string {
  return lentResolver(options, NodeModule._resolveFilename)(NodeModule, request, false);
}

/** What {@link checkLentModuleIdentity} found for one lent package. */
export interface LentModuleIdentity {
  request: string;
  /** The file a plugin is lent. */
  lentPath: string;
  /**
   * The file the host's own copy is: the package's `import` entry for an
   * ES-module host, its ordinary resolution for a CommonJS one.
   */
  hostPath: string;
  /** A plugin gets the very exports the host holds. */
  identical: boolean;
}

/** The `import` entry a package's `exports` map gives its root, as an absolute path, or null. */
function packageImportEntry(request: string, appRoot: string): string | null {
  try {
    const manifestPath = nativeRequire.resolve(`${request}/package.json`, { paths: [appRoot] });
    const manifest = nativeRequire(manifestPath) as { exports?: unknown };
    let entry: unknown = manifest.exports;
    if (entry && typeof entry === 'object' && '.' in entry) entry = (entry as Record<string, unknown>)['.'];
    if (entry && typeof entry === 'object' && 'import' in entry) entry = (entry as Record<string, unknown>).import;
    if (entry && typeof entry === 'object' && 'default' in entry) entry = (entry as Record<string, unknown>).default;
    return typeof entry === 'string' ? join(dirname(manifestPath), entry) : null;
  } catch {
    return null;
  }
}

/**
 * Whether a plugin would be lent the very copy of `request` the host holds
 * (`hostModule`). Resolves the lend as {@link loadPluginModuleFile} would,
 * loads that file with Node's require and compares every export of the
 * host's copy. For an ES-module host the lend relies on the internal
 * `conditions` option of Node's resolver; a Node that ignored it would lend
 * the CommonJS build, a second copy, with no error, and this says so.
 *
 * @throws When the app has no copy of the module
 */
export function checkLentModuleIdentity(
  request: string,
  hostModule: object,
  options: Pick<LoadModuleOptions, 'appRoot' | 'hostFormat'> = {},
): LentModuleIdentity {
  const appRoot = options.appRoot ?? process.cwd();
  const lentPath = resolveLentModule(request, { appRoot, hostFormat: options.hostFormat });
  const hostPath = options.hostFormat === 'esm'
    ? (packageImportEntry(request, appRoot) ?? lentPath)
    : nativeRequire.resolve(request, { paths: [appRoot] });
  const lent = nativeRequire(lentPath) as Record<string, unknown>;
  const host = hostModule as Record<string, unknown>;
  const keys = Object.keys(host);
  const identical = lent === host || (keys.length > 0 && keys.every((key) => lent[key] === host[key]));
  return { request, lentPath, hostPath, identical };
}

/** A TypeScript source file, which a resolver hook may offer for a `.js` request. */
const TYPESCRIPT_SOURCE = /\.[cm]?tsx?$/;

/**
 * Require a plugin's main file with the lent modules available.
 *
 * While the file and what it requires load, `Module._resolveFilename` is
 * patched. A request for the plugin SDK or `zod` resolves to the host's copy
 * first, whatever the plugin ships: the SDK to `plugins/dist/_sdk/`, `zod` to
 * the app's own, in the build the host loaded (`hostFormat`). Every other
 * request resolves as Node would resolve it for
 * the plugin. The resolver is restored when the require returns or throws.
 *
 * The file is required by its real path. Node remembers where a link led when
 * it was first followed, for the life of the process, so a development link
 * pointed at another folder would go on loading the first one (#1074).
 *
 * @param modulePath - Absolute path to the plugin's main file
 * @returns The module's exports
 * @throws Whatever the require throws (a missing file, a syntax error, a
 *   module that throws while loading)
 */
export function loadPluginModuleFile(modulePath: string, options: LoadModuleOptions): unknown {
  const file = realModulePath(modulePath);
  const originalResolveFilename = NodeModule._resolveFilename;
  const resolveLent = lentResolver(options, originalResolveFilename);

  NodeModule._resolveFilename = function lendingResolveFilename(
    this: unknown,
    request: string,
    parent: NodeModuleParent | null,
    isMain: boolean,
    resolveOptions?: object,
  ) {
    if (isHostLentModule(request)) {
      try {
        const lent = resolveLent(this, request, isMain, resolveOptions);
        options.log?.('Lent host module to plugin', { request, parent: parent?.filename, resolved: lent });
        return lent;
      } catch {
        // The app has no copy (a stripped install): the plugin's own resolution decides.
      }
    }
    const resolved = originalResolveFilename.call(this, request, parent, isMain, resolveOptions);
    // The main file is the one the manifest names, exactly. Under tsx (the
    // dev server and its job child) the resolver answers a `.js` request
    // with a sibling `.ts`, and a bundled plugin keeps its sources beside
    // its bundle: without this the host would run `index.ts`, whose SDK
    // imports are not installed anywhere, instead of the built `index.js`.
    if (request === file && resolved !== file && TYPESCRIPT_SOURCE.test(resolved)) {
      options.log?.('Loading the named main file, not its TypeScript sibling', { modulePath: file, offered: resolved });
      return file;
    }
    return resolved;
  };

  if (options.fresh) {
    if (options.pluginDir !== undefined) {
      const dropped = clearPluginFolder(options.pluginDir);
      options.log?.('Dropped the cached modules of the plugin folder', { pluginDir: options.pluginDir, dropped });
    }
    clearRequireCache(file);
  }
  if (file !== modulePath) options.log?.('Loading the plugin file by its real path', { modulePath, file });

  try {
    return nativeRequire(file);
  } finally {
    NodeModule._resolveFilename = originalResolveFilename;
  }
}

/**
 * A named export of a loaded plugin module: `module[name]`, or
 * `module.default[name]` for an ESM-transpiled bundle.
 */
export function readPluginExport(pluginModule: unknown, exportName: string): unknown {
  const mod = pluginModule as Record<string, unknown> | null | undefined;
  return mod?.[exportName] ?? (mod?.default as Record<string, unknown> | undefined)?.[exportName];
}
