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
 * Modules the host lends to plugins. A plugin that requires one of these and
 * cannot resolve it from its own folder gets the app's copy. `zod` is lent
 * with every `zod/…` subpath. Anything else (for example
 * `@quilltap/plugin-utils`) a plugin must bundle.
 */
export const HOST_LENT_MODULES = [
  'react',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  'react-dom',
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

export interface LoadModuleOptions {
  /**
   * Drop the main file from Node's require cache first, so the file on disk
   * is read afresh (an upgrade, a rebuilt development plugin).
   */
  fresh: boolean;
  /** The app root whose `node_modules` holds the lent copies. Default: `process.cwd()`. */
  appRoot?: string;
  /** Receives a line for each lent module. */
  log?: LoadModuleLog;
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
 * patched: a request for a lent module that the plugin cannot resolve itself
 * resolves to the app's copy instead of failing with MODULE_NOT_FOUND. Normal
 * resolution runs first, so a plugin that ships its own copy keeps it. The
 * resolver is restored when the require returns or throws.
 *
 * @param modulePath - Absolute path to the plugin's main file
 * @returns The module's exports
 * @throws Whatever the require throws (a missing file, a syntax error, a
 *   module that throws while loading)
 */
export function loadPluginModuleFile(modulePath: string, options: LoadModuleOptions): unknown {
  const appNodeModules = join(/*turbopackIgnore: true*/ options.appRoot ?? process.cwd(), 'node_modules');
  const appModulePaths = NodeModule._nodeModulePaths(appNodeModules);
  const originalResolveFilename = NodeModule._resolveFilename;

  NodeModule._resolveFilename = function lendingResolveFilename(
    this: unknown,
    request: string,
    parent: NodeModuleParent | null,
    isMain: boolean,
    resolveOptions?: object,
  ) {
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
          const lent = originalResolveFilename.call(
            this,
            request,
            { filename: join(appNodeModules, 'react', 'index.js'), paths: appModulePaths },
            isMain,
            resolveOptions,
          );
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
