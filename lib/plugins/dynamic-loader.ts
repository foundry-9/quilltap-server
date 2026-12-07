/**
 * Dynamic Plugin Loader
 *
 * Shared utilities for dynamically loading external plugin modules at runtime.
 * Handles the modules the host lends (React, zod) so a plugin outside the app
 * (npm-installed, or in the dev folder) can use the host app's copies.
 *
 * HOST_LENT_MODULES is the one list of lent modules; the startup loader copy
 * in lib/startup/plugin-initialization.ts reads it through isHostLentModule.
 *
 * Used by both provider-registry.ts and search-provider-registry.ts.
 *
 * @module plugins/dynamic-loader
 */

import { logger } from '@/lib/logger';
import { join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import type { PluginManifest } from '@/lib/schemas/plugin-manifest';
import type { PluginSource } from './manifest-loader';

// ============================================================================
// DYNAMIC REQUIRE BOOTSTRAP
// ============================================================================

// Dynamic plugin loading requires native Node.js require, not the bundler's.
// - Webpack (dev): provides __non_webpack_require__ for native require access
// - Turbopack (Next.js 16+ production) / plain Node.js: use createRequire from node:module
//   accessed via require('node:module') so webpack sees it as dead code
interface NodeModuleParent {
  filename?: string;
  paths?: string[];
}
interface NodeModuleInternal {
  _resolveFilename: (request: string, parent: NodeModuleParent | null, isMain: boolean, options?: object) => string;
  _nodeModulePaths: (from: string) => string[];
}

let dynamicRequire: NodeRequire;
let Module: NodeModuleInternal;

if (typeof __non_webpack_require__ !== 'undefined') {
  dynamicRequire = __non_webpack_require__;
  Module = __non_webpack_require__('module') as unknown as NodeModuleInternal;
} else {
  const nodeModule = require('node:module');
  dynamicRequire = nodeModule.createRequire(/*turbopackIgnore: true*/ process.cwd() + '/') as NodeRequire;
  Module = nodeModule as unknown as NodeModuleInternal;
}

// Get the app's node_modules path for peer dependency resolution
const appNodeModules = join(/*turbopackIgnore: true*/ process.cwd(), 'node_modules');

// ============================================================================
// LENT MODULES
// ============================================================================

/**
 * Modules the host lends to plugins outside the app. A plugin that requires
 * one of these and cannot resolve it from its own folder gets the app's copy.
 * `zod` is lent with every `zod/…` subpath. Anything else (for example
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

/**
 * Whether a plugin from this source is loaded with the lent modules. Every
 * plugin outside the app's own plugins/dist (npm-installed, the dev folder,
 * a hand-placed one) is; a bundled one resolves through the app already.
 */
export function lendsHostModules(source: PluginSource): boolean {
  return source !== 'included';
}

function clearRequireCache(modulePath: string): void {
  try {
    const resolvedPath = dynamicRequire.resolve(/*turbopackIgnore: true*/ modulePath);
    delete dynamicRequire.cache[resolvedPath];
  } catch {
    // Module may not be in cache yet
  }
}

function isExternalPluginPath(pluginPath: string): boolean {
  return !pluginPath.includes(join('plugins', 'dist'));
}

// ============================================================================
// EXTERNAL MODULE LOADING
// ============================================================================

/**
 * Load an external plugin module with the lent modules available.
 *
 * Temporarily patches Module._resolveFilename so that when an external plugin
 * (installed via npm, or in the dev folder) tries to `require('react')`,
 * `require('zod')` etc. and cannot resolve it itself, it gets the host app's
 * copy rather than failing with MODULE_NOT_FOUND.
 *
 * @param modulePath - Absolute path to the plugin's main JS file
 * @returns The loaded module exports
 */
export function loadExternalPluginModule(modulePath: string): unknown {
  const originalResolveFilename = Module._resolveFilename;
  const appModulePaths = Module._nodeModulePaths(appNodeModules);

  Module._resolveFilename = function(
    request: string,
    parent: { filename?: string; paths?: string[] } | null,
    isMain: boolean,
    options?: object
  ) {
    try {
      return originalResolveFilename.call(this, request, parent, isMain, options);
    } catch (error) {
      if (isHostLentModule(request) && parent?.filename && !parent.filename.includes(join('plugins', 'dist'))) {
        try {
          const fakeParent = {
            filename: join(appNodeModules, 'react', 'index.js'),
            paths: appModulePaths,
          };
          const lent = originalResolveFilename.call(this, request, fakeParent, isMain, options);
          logger.debug('Lent host module to plugin', {
            context: 'dynamic-loader',
            request,
            parent: parent.filename,
          });
          return lent;
        } catch {
          // Fall through
        }
      }
      throw error;
    }
  };

  clearRequireCache(modulePath);

  try {
    return dynamicRequire(/*turbopackIgnore: true*/ modulePath);
  } finally {
    Module._resolveFilename = originalResolveFilename;
  }
}

// ============================================================================
// PLUGIN MODULE LOADING
// ============================================================================

/**
 * Load a plugin module from disk, handling both external (npm-installed)
 * and bundled (plugins/dist) plugins.
 *
 * External plugins get peer dependency resolution via loadExternalPluginModule.
 * Bundled plugins are loaded directly with cache clearing.
 *
 * @param pluginPath - Path to the plugin directory
 * @param manifest - The validated plugin manifest
 * @returns The loaded module, or null if the main file was not found
 */
export function loadPluginModule(pluginPath: string, manifest: PluginManifest): unknown | null {
  const mainFile = manifest.main || 'index.js';
  const modulePath = resolve(/*turbopackIgnore: true*/ pluginPath, mainFile);

  if (!existsSync(/*turbopackIgnore: true*/ modulePath)) {
    logger.error('Plugin main file not found', {
      context: 'dynamic-loader',
      plugin: manifest.name,
      expectedPath: modulePath,
    });
    return null;
  }

  // External plugins are any outside plugins/dist (npm-installed or the dev folder)
  const isExternalPlugin = isExternalPluginPath(pluginPath);
  logger.debug('Loading plugin module', {
    context: 'dynamic-loader',
    plugin: manifest.name,
    modulePath,
    lendsHostModules: isExternalPlugin,
  });

  if (isExternalPlugin) {
    return loadExternalPluginModule(modulePath);
  }

  // Bundled plugin: clear require cache and load directly
  clearRequireCache(modulePath);
  return dynamicRequire(/*turbopackIgnore: true*/ modulePath);
}

/**
 * Extract a named export from a loaded plugin module.
 *
 * Checks both `module.plugin` and `module.default.plugin` patterns,
 * which covers both CommonJS and ESM-transpiled plugin exports.
 *
 * @param pluginModule - The loaded module object
 * @param exportName - The export name to look for (default: 'plugin')
 * @returns The extracted export, or undefined if not found
 */
export function extractPluginExport(pluginModule: unknown, exportName: string = 'plugin'): unknown | undefined {
  const mod = pluginModule as Record<string, unknown>;
  return mod?.[exportName] ?? (mod?.default as Record<string, unknown>)?.[exportName];
}
