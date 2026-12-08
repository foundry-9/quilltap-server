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

import { join, resolve } from 'node:path';

// ============================================================================
// THE NATIVE REQUIRE
// ============================================================================

// A plugin is loaded with Node's own require, never the bundler's.
// - Webpack (dev) provides __non_webpack_require__ for native require access.
// - Turbopack (Next.js 16+ production), esbuild (the CLI) and plain Node: use
//   createRequire from node:module, reached through require('node:module') so
//   webpack sees it as dead code.
interface NodeModuleParent {
  filename?: string;
  paths?: string[];
}
interface NodeModuleInternal {
  _resolveFilename: (request: string, parent: NodeModuleParent | null, isMain: boolean, options?: object) => string;
  _nodeModulePaths: (from: string) => string[];
}

let nativeRequire: NodeRequire;
let NodeModule: NodeModuleInternal;

if (typeof __non_webpack_require__ !== 'undefined') {
  nativeRequire = __non_webpack_require__;
  NodeModule = __non_webpack_require__('module') as unknown as NodeModuleInternal;
} else {
  const nodeModule = require('node:module');
  nativeRequire = nodeModule.createRequire(/*turbopackIgnore: true*/ process.cwd() + '/') as NodeRequire;
  NodeModule = nodeModule as unknown as NodeModuleInternal;
}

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
  return join(/*turbopackIgnore: true*/ appRoot, 'plugins', 'dist');
}

/** The host's copy of the plugin SDK, built by `scripts/build-plugin-sdk-host-copy.mjs`. */
export function hostSdkDir(appRoot: string = process.cwd()): string {
  return join(/*turbopackIgnore: true*/ bundledPluginsDir(appRoot), '_sdk');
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
 * Modules the host lends to plugins. The plugin SDK's three run-time entries
 * and `zod` (with every `zod/…` subpath) are the contract's
 * `HOST_PROVIDED_MODULES`: they always resolve to the host's copy, before the
 * plugin's own resolution. React's entries are lent to contract-0 plugins
 * only as a fallback, when the plugin cannot resolve them itself; they leave
 * the list when contract 0 does (refactor-4-17-plugin-contract.md §5.2).
 * Anything else a plugin must bundle.
 */
export const HOST_LENT_MODULES = [
  '@quilltap/plugin-sdk',
  '@quilltap/plugin-sdk/runtime',
  '@quilltap/plugin-sdk/openai-compatible',
  'zod',
  'react',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  'react-dom',
] as const;

/** Packages lent together with every subpath (`zod/v4`, `zod/mini`, …). */
const LENT_WITH_SUBPATHS: readonly string[] = ['zod'];

/** Lent only when the plugin cannot resolve them itself (contract 0's React). */
const LENT_AS_FALLBACK = new Set<string>(['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom']);

const LENT_EXACT = new Set<string>(HOST_LENT_MODULES);

/** Whether the host lends this module request to plugins. */
export function isHostLentModule(request: string): boolean {
  if (LENT_EXACT.has(request)) return true;
  return LENT_WITH_SUBPATHS.some((name) => request.startsWith(`${name}/`));
}

/** Whether a lent request resolves to the host's copy before the plugin's own resolution. */
function isLentFirst(request: string): boolean {
  return isHostLentModule(request) && !LENT_AS_FALLBACK.has(request);
}

// ============================================================================
// LOADING
// ============================================================================

/** A line the loader may log: a message and its details. */
export type LoadModuleLog = (message: string, meta: Record<string, unknown>) => void;

export interface LoadModuleOptions {
  /**
   * Drop the main file from Node's require cache first, so the file on disk
   * is read afresh (an upgrade, a rebuilt development plugin).
   */
  fresh: boolean;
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
    return nativeRequire.resolve(/*turbopackIgnore: true*/ request, { paths: [fromDir] });
  } catch {
    return null;
  }
}

/** The absolute path of a plugin's main file. */
export function resolvePluginMain(pluginPath: string, main?: string): string {
  return resolve(/*turbopackIgnore: true*/ pluginPath, main || 'index.js');
}

function clearRequireCache(modulePath: string): void {
  // Under tsx the main file is cached under its own path (see the resolver
  // below), which `require.resolve` would not give back.
  delete nativeRequire.cache[modulePath];
  try {
    const resolvedPath = nativeRequire.resolve(/*turbopackIgnore: true*/ modulePath);
    delete nativeRequire.cache[resolvedPath];
  } catch {
    // Not loaded yet, or not resolvable: the require below reports it.
  }
}

/** A TypeScript source file, which a resolver hook may offer for a `.js` request. */
const TYPESCRIPT_SOURCE = /\.[cm]?tsx?$/;

/**
 * Require a plugin's main file with the lent modules available.
 *
 * While the file and what it requires load, `Module._resolveFilename` is
 * patched. A request for the plugin SDK or `zod` resolves to the host's copy
 * first, whatever the plugin ships: the SDK to `plugins/dist/_sdk/`, `zod` to
 * the app's own. A request for React that the plugin cannot resolve itself
 * resolves to the app's copy instead of failing with MODULE_NOT_FOUND. The
 * resolver is restored when the require returns or throws.
 *
 * @param modulePath - Absolute path to the plugin's main file
 * @returns The module's exports
 * @throws Whatever the require throws (a missing file, a syntax error, a
 *   module that throws while loading)
 */
export function loadPluginModuleFile(modulePath: string, options: LoadModuleOptions): unknown {
  const appRoot = options.appRoot ?? process.cwd();
  const appNodeModules = join(/*turbopackIgnore: true*/ appRoot, 'node_modules');
  const appModulePaths = NodeModule._nodeModulePaths(appNodeModules);
  const sdkDir = options.sdkFrom === 'node-modules' ? null : hostSdkDir(appRoot);
  const originalResolveFilename = NodeModule._resolveFilename;

  /**
   * The app's copy of a lent module: the SDK from its host copy (unless it is
   * lent from `node_modules`), a package from the app's node_modules.
   */
  const resolveLent = (
    self: unknown,
    request: string,
    isMain: boolean,
    resolveOptions?: object,
  ): string => {
    const sdkFile = HOST_SDK_FILES[request];
    if (sdkFile && sdkDir !== null) return join(/*turbopackIgnore: true*/ sdkDir, sdkFile);
    return originalResolveFilename.call(
      self,
      request,
      { filename: join(appNodeModules, 'react', 'index.js'), paths: appModulePaths },
      isMain,
      resolveOptions,
    );
  };

  NodeModule._resolveFilename = function lendingResolveFilename(
    this: unknown,
    request: string,
    parent: NodeModuleParent | null,
    isMain: boolean,
    resolveOptions?: object,
  ) {
    if (isLentFirst(request)) {
      try {
        const lent = resolveLent(this, request, isMain, resolveOptions);
        options.log?.('Lent host module to plugin', { request, parent: parent?.filename, resolved: lent });
        return lent;
      } catch {
        // The app has no copy (a stripped install): the plugin's own resolution decides.
      }
    }
    try {
      const resolved = originalResolveFilename.call(this, request, parent, isMain, resolveOptions);
      // The main file is the one the manifest names, exactly. Under tsx (the
      // dev server and its job child) the resolver answers a `.js` request
      // with a sibling `.ts`, and a bundled plugin keeps its sources beside
      // its bundle: without this the host would run `index.ts`, whose SDK
      // imports are not installed anywhere, instead of the built `index.js`.
      if (request === modulePath && resolved !== modulePath && TYPESCRIPT_SOURCE.test(resolved)) {
        options.log?.('Loading the named main file, not its TypeScript sibling', { modulePath, offered: resolved });
        return modulePath;
      }
      return resolved;
    } catch (error) {
      if (isHostLentModule(request)) {
        try {
          const lent = resolveLent(this, request, isMain, resolveOptions);
          options.log?.('Lent host module to plugin', { request, parent: parent?.filename });
          return lent;
        } catch {
          // Not in the app either: report the plugin's own failure.
        }
      }
      throw error;
    }
  };

  if (options.fresh) clearRequireCache(modulePath);

  try {
    return nativeRequire(/*turbopackIgnore: true*/ modulePath);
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
