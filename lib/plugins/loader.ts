/**
 * The plugin loader: the one place a plugin module is required and the one
 * place the capability registries are filled.
 *
 * Start-up, install, upgrade, uninstall and the on/off switch all end in the
 * same load: scan the three plugin folders, overlay the saved on/off choices,
 * fill the plugin registry, then fill every capability registry from the
 * enabled plugins through one table ({@link CAPABILITY_ROWS}). A registry is
 * always initialised, an empty list included, so a plugin switched off or
 * removed leaves it. A capability export that leaves every registry has its
 * optional `dispose()` called.
 *
 * - {@link initializePlugins} is the idempotent start-up entry: the first call
 *   loads, later calls join or return that load.
 * - While the saved on/off choices cannot be read (the instance is locked, or
 *   this process's start-up has not run its database migrations) a load fills
 *   the theme registry only, which the unlock page needs, and evaluates no
 *   plugin module. A full load whose read of the choices fails does the same.
 *   The first {@link initializePlugins} once the choices can be read does the
 *   full load with them in hand, so a plugin saved as off is never
 *   evaluated.
 * - {@link reloadPlugins} loads again (after the plugins or their switches
 *   changed), re-seeds the built-in prompt templates and tells whoever listens
 *   ({@link setPluginReloadListener}; the job child, through
 *   `lib/startup/plugin-initialization.ts`, which this domain module may not
 *   import).
 * - {@link loadPluginModule} is the one require of a plugin's main file, and
 *   {@link loadPluginRouteHandler} of its API route handler files, both
 *   through `lib/cli-core/plugins/load-module.ts`, which lends the host's
 *   modules.
 *
 * Its state lives in a `processSingleton`, so every bundle copy of this module
 * shares one load (refactor-4-17-plugin-contract.md §5.5).
 *
 * @module plugins/loader
 */

import path from 'node:path';
import { checkExportShape, type ProviderPlugin } from '@quilltap/plugin-sdk';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { withTimeout } from '@/lib/promise-timeout';
import { processSingleton } from '@/lib/utils/process-singleton';
import { getRepositories } from '@/lib/repositories/factory';
import { initializeThemeRegistry, themeRegistry } from '@/lib/themes/theme-registry';
import { fileStorageManager } from '@/lib/file-storage/manager';
import * as hostZod from 'zod';
import {
  loadPluginModuleFile,
  checkHeldFiles,
  checkLentModuleIdentity,
  readPluginExport,
  resolvePluginMain,
  type HeldFiles,
  type LentModuleFormat,
} from '@/lib/cli-core/plugins/load-module';
import type { PluginCapability } from '@/lib/schemas/plugin-manifest';
import {
  pluginPathIsGone,
  scanPlugins,
  type LoadedPlugin,
  type PluginLoadError,
  type PluginSource,
} from './manifest-loader';
import { localProviderNamesFromPlugins, pluginRegistry } from './registry';
import { listLocalProviders } from './provider-locality';
import { applyStoredPluginEnablement, canReadStoredPluginEnablement } from './enablement';
import { registerPluginRoutes, getPluginRouteRegistry, pluginRouteRegistry } from './route-loader';
import { initializeProviderRegistry, providerRegistry } from './provider-registry';
import { initializeToolRegistry, toolRegistry } from './tool-registry';
import { initializeSearchProviderRegistry, searchProviderRegistry } from './search-provider-registry';
import { initializeModerationProviderRegistry, moderationProviderRegistry } from './moderation-provider-registry';
import { initializeSystemPromptRegistry, systemPromptRegistry } from './system-prompt-registry';
import { provideHostServicesToPlugins, withdrawHostServicesFromPlugins } from './host-services';
import { isJobChild } from '@/lib/process/runtime';

const CONTEXT = 'plugin-loader';

/**
 * How this process's host code loaded `zod`, which is how the plugin loader
 * must lend it so a plugin shares the host's copy (`LentModuleFormat`): an ES
 * module namespace under Vite's module runner and in the server's ES-module
 * bundle, a CommonJS exports object under tsx (the development job child),
 * Jest and the CLI.
 */
export function hostLentModuleFormat(zodModule: object = hostZod): LentModuleFormat {
  return Object.prototype.toString.call(zodModule) === '[object Module]' ? 'esm' : 'commonjs';
}

/** The lent packages the host itself imports, with the host's copy of each. */
const HOST_HELD_LENT_PACKAGES: ReadonlyArray<readonly [string, object]> = [['zod', hostZod]];

/** Lent packages already checked in this process. */
const checkedLentPackages = processSingleton('plugins.loader.checked-lent-packages', () => new Set<string>());

/**
 * Once per lent package per process, before the first plugin load: warn when
 * an ES-module host would lend a plugin a different copy than its own
 * (`checkLentModuleIdentity` in `lib/cli-core/plugins/load-module.ts`): the
 * lend relies on an internal option of Node's resolver, which a Node other
 * than the one the tests run on might ignore. Never throws: a plugin lent the
 * CommonJS build still works unless it hands values to the host that the host
 * checks by identity (`instanceof` on a schema).
 */
export function warnIfLentModulesDiffer(packages: ReadonlyArray<readonly [string, object]> = HOST_HELD_LENT_PACKAGES): void {
  for (const [request, hostModule] of packages) {
    if (checkedLentPackages.has(request)) continue;
    checkedLentPackages.add(request);
    if (hostLentModuleFormat(hostModule) !== 'esm') continue;
    try {
      const identity = checkLentModuleIdentity(request, hostModule, { hostFormat: 'esm' });
      if (identity.identical) {
        logger.debug('Plugins are lent the host\'s own copy', { context: CONTEXT, ...identity });
        continue;
      }
      logger.warn('Plugins are lent a different copy of a package than the host holds; this Node may ignore the resolver\'s conditions option', {
        context: CONTEXT,
        module: request,
        lentPath: identity.lentPath,
        hostPath: identity.hostPath,
        nodeVersion: process.version,
      });
    } catch (error) {
      logger.warn('Could not check the copy of a package lent to plugins', {
        context: CONTEXT,
        module: request,
        nodeVersion: process.version,
        error: getErrorMessage(error),
      });
    }
  }
}

/**
 * After a full load could not read the saved on/off choices, how long the next
 * full attempt waits. Calls inside the interval get the theme-only state.
 */
export const PLUGIN_CHOICES_RETRY_MS = 5_000;

/** Told of a plugin when files of it changed that Node cannot read again (`checkHeldFiles`). */
export const PLUGIN_RESTART_NOTICE =
  "Some of this plugin's files changed but cannot be reloaded while Quilltap is running. Restart Quilltap to use the new version.";

/** How long a plugin's `dispose()` may take before the load goes on without it. */
const DISPOSE_TIMEOUT_MS = 5_000;

// ============================================================================
// TYPES
// ============================================================================

interface LoadBase {
  stats: {
    total: number;
    enabled: number;
    disabled: number;
    errors: number;
  };
  warnings: Array<{
    plugin: string;
    warnings: string[];
  }>;
  errors: Array<{
    plugin: string;
    error: string;
    /** Where a plugin the scan refused was found. */
    source?: PluginLoadError['source'];
    /** A refused plugin's package name. */
    packageName?: string;
  }>;
}

export type PluginInitializationResult = LoadBase &
  (
    | { kind: 'loaded'; unreadFolders: PluginSource[] }
    | { kind: 'themesOnly' }
    | { kind: 'failed' }
  );

/** A plugin's failure to load, by plugin name. */
export interface PluginLoadFailure {
  plugin: string;
  error: string;
}

/**
 * What a load does: `full` scans the plugins, reads the saved on/off choices
 * and loads the enabled plugins' modules; `themes` (while the choices cannot
 * be read) fills the theme registry and touches no plugin.
 */
type LoadKind = 'full' | 'themes';

/** Called after every {@link reloadPlugins}. */
export type PluginReloadListener = () => void | Promise<void>;

/**
 * One capability registry: which manifest capabilities feed it, which export
 * of the plugin module it takes, and how it is filled.
 */
interface CapabilityRow {
  /** The registry's name, for logs. */
  registry: string;
  /** A plugin declaring any of these is offered to the registry (once). */
  capabilities: readonly PluginCapability[];
  /** The module export the registry takes. */
  exportName: 'plugin' | 'moderationPlugin';
  /**
   * Fill the registry with the exports of the enabled plugins; called even
   * when empty. `owners` names each export's plugin (its manifest name), for
   * a registry that must find what is stored under that name.
   */
  initialize(exports: unknown[], owners: ReadonlyMap<object, string>): Promise<void>;
}

// ============================================================================
// THE CAPABILITY TABLE
// ============================================================================

/**
 * The capability registries, in load order. `API_ROUTES` has no export: its
 * routes come from the manifest and are registered by `registerPluginRoutes`
 * before these rows run. Which export a capability is read from, and the
 * shape it must have, are the contract's (`CAPABILITY_EXPORTS`,
 * `checkExportShape`); the registry each feeds is the host's.
 */
const CAPABILITY_ROWS: readonly CapabilityRow[] = [
  {
    registry: 'provider',
    capabilities: ['LLM_PROVIDER', 'EMBEDDING_PROVIDER', 'IMAGE_PROVIDER'],
    exportName: 'plugin',
    initialize: (exports) => initializeProviderRegistry(exports as Parameters<typeof initializeProviderRegistry>[0]),
  },
  {
    registry: 'tool',
    capabilities: ['TOOL_PROVIDER'],
    exportName: 'plugin',
    initialize: (exports, owners) => initializeToolRegistry(exports as Parameters<typeof initializeToolRegistry>[0], owners),
  },
  {
    registry: 'search provider',
    capabilities: ['SEARCH_PROVIDER'],
    exportName: 'plugin',
    initialize: (exports, owners) =>
      initializeSearchProviderRegistry(exports as Parameters<typeof initializeSearchProviderRegistry>[0], owners),
  },
  {
    registry: 'moderation provider',
    capabilities: ['MODERATION_PROVIDER'],
    exportName: 'moderationPlugin',
    initialize: (exports) =>
      initializeModerationProviderRegistry(exports as Parameters<typeof initializeModerationProviderRegistry>[0]),
  },
  {
    registry: 'system prompt',
    capabilities: ['SYSTEM_PROMPT'],
    exportName: 'plugin',
    initialize: (exports) =>
      initializeSystemPromptRegistry(exports as Parameters<typeof initializeSystemPromptRegistry>[0]),
  },
];

// ============================================================================
// STATE
// ============================================================================

/** A route handler file the loader has required, and whose plugin it belongs to. */
interface RouteHandlerEntry {
  /** The plugin's module key (path and version). */
  pluginKey: string;
  /** A development plugin's: dropped at every load, since it is rebuilt under one version. */
  linked: boolean;
  module: unknown;
}

interface LoaderState {
  /** The last full load finished and every registry is filled. A theme-only load never sets it. */
  initialized: boolean;
  /** The last load started; later loads queue behind it. */
  loading: Promise<PluginInitializationResult> | null;
  /** What the last load started does (or was when it ended); null before any load. */
  loadingKind: LoadKind | 'failed' | null;
  /** Loaded modules by plugin path and version (development plugins are never kept). */
  modules: Map<string, unknown>;
  /**
   * Loaded API route handler files by plugin path, version and file. A
   * development plugin's are kept only until the next load.
   */
  routeHandlers: Map<string, RouteHandlerEntry>;
  /**
   * The plugins (by module key) whose folder has been dropped from Node's
   * require cache for the version now installed. A route handler of one of
   * them shares the inner modules its main module loaded; the first load of
   * any other drops the folder. A development plugin's entry is kept only
   * until the next load.
   */
  clearedFolders?: Set<string>;
  /** Each capability export now held by a registry, with its plugin's name. */
  active: Map<object, string>;
  /**
   * Why each plugin the last registry fill could not take failed (its module
   * did not load, or lacked the export a capability needs), by plugin name.
   */
  loadFailures: Map<string, string[]>;
  /**
   * What Node holds, for the life of the process, of the plugin files it
   * cannot read again (ES modules, `package.json` files, native addons).
   */
  heldFiles?: HeldFiles;
  /** The plugins (by module key) whose last load found held files changed on disk. */
  restartNeeded?: Set<string>;
  /**
   * The plugins (by module key) the load now running kept from the load
   * before because their folder, entry or manifest could not be read. Their
   * files are not read again: the module and route handlers already loaded
   * are used as they are.
   */
  carried?: Set<string>;
  /** The module last loaded for each development plugin, by module key: what a carried one runs. */
  linkedModules?: Map<string, unknown>;
  /** Told after every reload, by key. */
  listeners: Map<string, PluginReloadListener>;
  /** Counts queued loads; each load knows its number. */
  loadSeq?: number;
  /**
   * The number of the earliest load a reload's tail (the prompt re-seed and
   * the listeners) is owed to, or null. The first full load with that number
   * or a later one runs it; a load queued before the reload does not.
   */
  reloadTailOwedFrom?: number | null;
  /** When a full load last failed to read the saved choices (`Date.now()`), or null. */
  choicesReadFailedAt?: number | null;
  /** When a load last ended as `'failed'` (`Date.now()`), or null. */
  loadFailedAt?: number | null;
  /** Whether the load that last ended as `failed` was a theme-only one (it tried no plugin). */
  failedLoadWasThemeOnly?: boolean;
  /** Unreadable folders reported by the last completed full load. */
  unreadFolders?: PluginSource[];
}

const state = processSingleton<LoaderState>('plugins.loader.state', () => ({
  initialized: false,
  loading: null,
  loadingKind: null,
  modules: new Map(),
  routeHandlers: new Map(),
  clearedFolders: new Set(),
  active: new Map(),
  loadFailures: new Map(),
  heldFiles: new Map(),
  restartNeeded: new Set(),
  listeners: new Map(),
  loadFailedAt: null,
  unreadFolders: [],
}));

// ============================================================================
// MODULES
// ============================================================================

function moduleCacheKey(plugin: LoadedPlugin): string {
  return `${plugin.pluginPath}@${plugin.packageVersion ?? plugin.manifest.version}`;
}

/** The plugins whose folder this version's load has dropped from the require cache. */
function clearedFolders(): Set<string> {
  // `??=`: a state object made by an older copy of this module (a
  // dev server's hot reload keeps the process singleton) has no set yet.
  return (state.clearedFolders ??= new Set());
}

/** The plugins this load kept because they could not be read (see `LoaderState.carried`). */
function carried(): Set<string> {
  // `??=`: as for `clearedFolders`.
  return (state.carried ??= new Set());
}

function linkedModules(): Map<string, unknown> {
  // `??=`: as for `clearedFolders`.
  return (state.linkedModules ??= new Map());
}

/** The plugins that need a restart to run what is on disk. */
function restartNeeded(): Set<string> {
  // `??=`: as for `clearedFolders`.
  return (state.restartNeeded ??= new Set());
}

/**
 * Require a file of a plugin outside the app afresh, then note whether Node
 * kept an old version of any of the plugin's files (#1074): such a plugin's
 * card says that a restart is needed, and so does the error of a load that
 * failed. The note is made anew at each load, so it goes when the files are
 * put back as they were.
 */
function loadFresh(plugin: LoadedPlugin, modulePath: string, load: () => unknown): unknown {
  const note = (failure?: { error: unknown }): void => {
    const key = moduleCacheKey(plugin);
    try {
      const stale = checkHeldFiles(modulePath, plugin.pluginPath, (state.heldFiles ??= new Map()), failure);
      logger.debug('Checked the plugin files Node cannot read again', {
        context: CONTEXT,
        plugin: plugin.manifest.name,
        stale: stale.length,
      });
      if (stale.length === 0) {
        restartNeeded().delete(key);
        return;
      }
      restartNeeded().add(key);
      logger.warn('Plugin files changed that cannot be reloaded; restart Quilltap to use the new version', {
        context: CONTEXT,
        plugin: plugin.manifest.name,
        files: stale,
      });
    } catch (error) {
      logger.warn('Could not check the plugin files Node cannot read again', {
        context: CONTEXT,
        plugin: plugin.manifest.name,
        error: getErrorMessage(error),
      });
    }
  };

  let loaded: unknown;
  try {
    loaded = load();
  } catch (error) {
    note({ error });
    throw error;
  }
  note();
  return loaded;
}

/** A plugin's load error, with the restart notice when old files may be the cause. */
function withRestartNotice(plugin: LoadedPlugin, error: string): string {
  if (!restartNeeded().has(moduleCacheKey(plugin))) return error;
  return `${error}${/[.!?]$/.test(error) ? '' : '.'} ${PLUGIN_RESTART_NOTICE}`;
}

/**
 * Require a plugin's main file: the one require of a plugin module.
 *
 * Every plugin gets the host's lent modules. A plugin outside the app (npm,
 * dev) is read afresh from disk, with every file of its folder that the main
 * file requires (#951); a bundled one goes through Node's cache.
 * Modules are kept by plugin path and version, so a reload after a switch
 * re-uses the loaded module and an upgrade loads the new one. A development
 * plugin is never kept: its author rebuilds it under the same version.
 *
 * @throws Whatever the require throws
 */
export function loadPluginModule(plugin: LoadedPlugin): unknown {
  const key = moduleCacheKey(plugin);
  const keep = plugin.source !== 'linked';
  if (keep && state.modules.has(key)) {
    logger.debug('Re-using loaded plugin module', { context: CONTEXT, plugin: plugin.manifest.name, key });
    return state.modules.get(key);
  }
  // A development plugin kept because it could not be read (#1458) cannot be
  // read afresh either: it runs the module it already had.
  if (!keep && carried().has(key) && linkedModules().has(key)) {
    logger.debug('Re-using the loaded module of a development plugin that could not be read', {
      context: CONTEXT,
      plugin: plugin.manifest.name,
      key,
    });
    return linkedModules().get(key);
  }

  const modulePath = resolvePluginMain(plugin.pluginPath, plugin.manifest.main);
  const fresh = plugin.source !== 'included';
  logger.debug('Loading plugin module', {
    context: CONTEXT,
    plugin: plugin.manifest.name,
    source: plugin.source,
    modulePath,
    fresh,
  });
  warnIfLentModulesDiffer();
  if (fresh) {
    clearedFolders().add(key);
    // A handler loaded before this (the main file failed at an earlier load)
    // holds the inner modules about to be dropped: it loads again, to share
    // the new ones.
    for (const [handlerKey, entry] of state.routeHandlers ?? []) {
      if (entry.pluginKey === key) state.routeHandlers.delete(handlerKey);
    }
  }
  const load = (): unknown => loadPluginModuleFile(modulePath, {
    fresh,
    ...(fresh ? { pluginDir: plugin.pluginPath } : {}),
    hostFormat: hostLentModuleFormat(),
    log: (message, meta) => logger.debug(message, { context: CONTEXT, plugin: plugin.manifest.name, ...meta }),
  });
  const pluginModule = fresh ? loadFresh(plugin, modulePath, load) : load();
  if (keep) state.modules.set(key, pluginModule);
  else linkedModules().set(key, pluginModule);
  return pluginModule;
}

/**
 * Require one of a plugin's API route handler files (the manifest's
 * `apiRoutes[].handler`), through the same require as its main module
 * (#581): the handler is lent the host's modules, a plugin outside the app
 * is read afresh from disk, and the file is kept by plugin path, version and
 * file, so an upgrade is served its new handler. A development plugin's
 * handler is kept until the next load, which drops it, as a reload reads its
 * main module afresh.
 *
 * The handler shares the inner modules the plugin's main module has loaded.
 * Only when nothing of this version was loaded before (a plugin with routes
 * and no other capability) are the folder's cached modules dropped first.
 *
 * @throws Whatever the require throws
 */
export function loadPluginRouteHandler(plugin: LoadedPlugin, handlerPath: string): unknown {
  // `??=`: a state object made by an older copy of this module (a
  // dev server's hot reload keeps the process singleton) has no map yet.
  state.routeHandlers ??= new Map();
  const pluginKey = moduleCacheKey(plugin);
  const key = `${pluginKey}#${handlerPath}`;
  const kept = state.routeHandlers.get(key);
  if (kept) {
    logger.debug('Re-using loaded plugin route handler', { context: CONTEXT, plugin: plugin.manifest.name, handlerPath });
    return kept.module;
  }

  const fresh = plugin.source !== 'included';
  const clearFolder = fresh && !clearedFolders().has(pluginKey);
  logger.debug('Loading plugin route handler', {
    context: CONTEXT,
    plugin: plugin.manifest.name,
    source: plugin.source,
    handlerPath,
    fresh,
    clearFolder,
  });
  warnIfLentModulesDiffer();
  if (clearFolder) clearedFolders().add(pluginKey);
  const load = (): unknown => loadPluginModuleFile(handlerPath, {
    fresh,
    ...(clearFolder ? { pluginDir: plugin.pluginPath } : {}),
    hostFormat: hostLentModuleFormat(),
    log: (message, meta) => logger.debug(message, { context: CONTEXT, plugin: plugin.manifest.name, ...meta }),
  });
  const handlerModule = fresh ? loadFresh(plugin, handlerPath, load) : load();
  state.routeHandlers.set(key, { pluginKey, linked: plugin.source === 'linked', module: handlerModule });
  return handlerModule;
}

/**
 * Forget kept modules and route handlers whose plugin (at that version) the
 * scan no longer found, and every development plugin's route handlers. The
 * same plugins' folders count as not yet dropped from the require cache.
 */
function pruneModuleCache(plugins: LoadedPlugin[]): void {
  const current = new Set(plugins.map(moduleCacheKey));
  for (const key of state.modules.keys()) {
    if (current.has(key)) continue;
    state.modules.delete(key);
    logger.debug('Dropped a loaded plugin module that is no longer installed', { context: CONTEXT, key });
  }
  for (const key of linkedModules().keys()) {
    if (!current.has(key)) linkedModules().delete(key);
  }
  state.routeHandlers ??= new Map();
  for (const [key, entry] of state.routeHandlers) {
    // A carried development plugin keeps its handlers: they cannot be read again.
    if (current.has(entry.pluginKey) && (!entry.linked || carried().has(entry.pluginKey))) continue;
    state.routeHandlers.delete(key);
    logger.debug('Dropped a loaded plugin route handler', {
      context: CONTEXT,
      key,
      reason: entry.linked ? 'development plugin' : 'no longer installed',
    });
  }
  const unchanged = new Set(plugins.filter((plugin) => plugin.source !== 'linked').map(moduleCacheKey));
  for (const key of clearedFolders()) {
    if (!unchanged.has(key)) clearedFolders().delete(key);
  }
  for (const key of restartNeeded()) {
    if (!unchanged.has(key)) restartNeeded().delete(key);
  }
}

/** The enabled plugins declaring any of these capabilities, each once, in capability order. */
function enabledPluginsFor(capabilities: readonly PluginCapability[]): LoadedPlugin[] {
  const seen = new Set<string>();
  const plugins: LoadedPlugin[] = [];
  for (const capability of capabilities) {
    for (const plugin of pluginRegistry.getEnabledByCapability(capability)) {
      if (seen.has(plugin.manifest.name)) continue;
      seen.add(plugin.manifest.name);
      plugins.push(plugin);
    }
  }
  return plugins;
}

// ============================================================================
// WHAT EACH ROW TAKES FROM A MODULE
// ============================================================================

/** The provider parts and the capability each needs. */
const PROVIDER_PARTS = [
  ['text', 'LLM_PROVIDER'],
  ['image', 'IMAGE_PROVIDER'],
  ['embedding', 'EMBEDDING_PROVIDER'],
] as const;

/**
 * Each contract-1 provider export's registry view, so a reload hands over the
 * same object. One map per process, like the loader's state: a reload through
 * another bundle copy must find the view `state.active` holds, or it would
 * count that view as departed and dispose it.
 */
const providerViews = processSingleton('plugins.loader.providerViews', () => new WeakMap<object, ProviderPlugin>());

/**
 * A contract-1 provider export as the provider registry gets it: only the
 * parts the manifest declares. A part present without its capability is left
 * out with a warning (`checkExportShape` has already refused a capability
 * without its part).
 */
function providerView(plugin: LoadedPlugin, exported: ProviderPlugin): ProviderPlugin {
  const known = providerViews.get(exported);
  if (known) return known;
  const undeclared = PROVIDER_PARTS.filter(([part, capability]) => exported[part] && !plugin.capabilities.includes(capability));
  if (undeclared.length === 0) {
    providerViews.set(exported, exported);
    return exported;
  }
  logger.warn('Plugin provides a part its manifest does not declare; the part is ignored', {
    context: CONTEXT,
    plugin: plugin.manifest.name,
    parts: undeclared.map(([part, capability]) => `${part} (${capability})`),
  });
  const view: ProviderPlugin = { ...exported };
  for (const [part] of undeclared) delete view[part];
  providerViews.set(exported, view);
  return view;
}

/**
 * The export one registry row takes from a plugin's module, in the form the
 * registry holds, or an error.
 *
 * The module must have the shape every capability the plugin declares in this
 * row needs (`checkExportShape`); a module that does not is a load error.
 */
function exportForRow(
  row: CapabilityRow,
  plugin: LoadedPlugin,
  pluginModule: unknown,
): { exported: unknown } | { error: string } {
  for (const capability of row.capabilities) {
    if (!plugin.capabilities.includes(capability)) continue;
    const check = checkExportShape(capability, pluginModule);
    if (!check.ok) return { error: check.error };
  }
  const exported = readPluginExport(pluginModule, row.exportName);
  return { exported: row.registry === 'provider' ? providerView(plugin, exported as ProviderPlugin) : exported };
}

// ============================================================================
// REGISTRIES
// ============================================================================

/**
 * Fill every capability registry from the enabled plugins in the plugin
 * registry. Each enabled plugin's module is required once, however many rows
 * it feeds; a module that fails to load is reported and the others load. Every
 * registry is initialised, an empty list included. An export that was in a
 * registry and is in none now has its `dispose()` called.
 *
 * @returns The plugins whose module failed to load
 */
export async function syncRegistries(): Promise<PluginLoadFailure[]> {
  const failures: PluginLoadFailure[] = [];
  const modules = new Map<string, unknown | null>();

  const moduleOf = (plugin: LoadedPlugin): unknown | null => {
    const name = plugin.manifest.name;
    if (modules.has(name)) return modules.get(name) ?? null;
    let pluginModule: unknown | null = null;
    try {
      pluginModule = loadPluginModule(plugin);
    } catch (error) {
      const message = getErrorMessage(error);
      logger.error('Failed to load plugin module', { context: CONTEXT, plugin: name, error: message });
      failures.push({ plugin: name, error: withRestartNotice(plugin, `Failed to load plugin module: ${publicErrorMessage(error)}`) });
    }
    modules.set(name, pluginModule);
    return pluginModule;
  };

  // API_ROUTES: the routes come from each enabled plugin's manifest.
  registerPluginRoutes();
  const routeRegistry = getPluginRouteRegistry();
  logger.debug('Plugin API routes registered', {
    context: CONTEXT,
    totalRoutes: routeRegistry.totalRoutes,
    uniquePaths: routeRegistry.uniquePaths,
  });

  const nowActive = new Map<object, string>();
  const refused = new Set<string>();
  for (const row of CAPABILITY_ROWS) {
    const exports: unknown[] = [];
    const owners = new Map<object, string>();
    for (const plugin of enabledPluginsFor(row.capabilities)) {
      const name = plugin.manifest.name;
      if (refused.has(name)) continue;
      const pluginModule = moduleOf(plugin);
      if (pluginModule === null) continue;
      let taken: ReturnType<typeof exportForRow>;
      try {
        taken = exportForRow(row, plugin, pluginModule);
      } catch (error) {
        const message = getErrorMessage(error);
        logger.error('Failed to read plugin module export', {
          context: CONTEXT,
          plugin: name,
          registry: row.registry,
          error: message,
        });
        failures.push({
          plugin: name,
          error: withRestartNotice(plugin, `Could not read plugin export: ${publicErrorMessage(error)}`),
        });
        refused.add(name);
        continue;
      }
      if ('error' in taken) {
        logger.error('Plugin module does not have the shape its capabilities need', {
          context: CONTEXT,
          plugin: name,
          registry: row.registry,
          error: taken.error,
        });
        failures.push({ plugin: name, error: withRestartNotice(plugin, taken.error) });
        refused.add(name);
        continue;
      }
      const exported = taken.exported;
      exports.push(exported);
      if (exported && typeof exported === 'object') {
        nowActive.set(exported, plugin.manifest.name);
        owners.set(exported, plugin.manifest.name);
      }
    }
    await row.initialize(exports, owners);
    logger.info('Capability registry initialized', { context: CONTEXT, registry: row.registry, plugins: exports.length });
  }

  await disposeDeparted(nowActive);
  state.loadFailures = new Map();
  for (const failure of failures) {
    state.loadFailures.set(failure.plugin, [...(state.loadFailures.get(failure.plugin) ?? []), failure.error]);
  }
  logger.debug('Registry fill finished', { context: CONTEXT, failedPlugins: [...state.loadFailures.keys()] });
  return failures;
}

/**
 * Call `dispose()` on every capability export that was in a registry and is
 * in none now (switched off, uninstalled, replaced by an upgrade). A failure
 * or a slow dispose is logged and does not hold the load.
 */
async function disposeDeparted(nowActive: Map<object, string>): Promise<void> {
  const departed = [...state.active].filter(([exported]) => !nowActive.has(exported));
  state.active = nowActive;
  for (const [exported, plugin] of departed) {
    try {
      // Read inside the try: a getter that throws is this plugin's failure.
      const dispose = (exported as { dispose?: unknown }).dispose;
      if (typeof dispose !== 'function') continue;
      logger.debug('Disposing a plugin export that left its registries', { context: CONTEXT, plugin });
      await withTimeout(
        Promise.resolve((dispose as () => unknown).call(exported)),
        DISPOSE_TIMEOUT_MS,
        `dispose() did not finish within ${DISPOSE_TIMEOUT_MS} ms`,
      );
    } catch (error) {
      logger.warn('Plugin dispose failed', { context: CONTEXT, plugin, error: getErrorMessage(error) });
    }
  }
}

// ============================================================================
// THE LOAD
// ============================================================================

/**
 * The kind of load the instance can have now: theme-only while the saved
 * on/off choices cannot be read (the instance is locked, or this process's
 * start-up has not run its database migrations).
 */
function loadKindNow(): LoadKind {
  return canReadStoredPluginEnablement() ? 'full' : 'themes';
}

/** Run a load of this kind after any load already under way. */
function queueLoad(kind: LoadKind): Promise<PluginInitializationResult> {
  const previous = state.loading;
  const seq = (state.loadSeq ?? 0) + 1;
  state.loadSeq = seq;
  const load: Promise<PluginInitializationResult> = (
    previous ? previous.then(() => undefined, () => undefined) : Promise.resolve()
  ).then(() => runLoad(load, kind, seq));
  state.loading = load;
  state.loadingKind = kind;
  logger.debug('Plugin load queued', { context: CONTEXT, kind, behindAnother: previous !== null });
  return load;
}

/**
 * Run one queued load. A full load queued just before the choices became
 * unreadable (a lock) runs as a theme-only load, and is recorded as one, so
 * the next caller once they can be read loads the plugins.
 */
function runLoad(
  load: Promise<PluginInitializationResult>,
  queuedAs: LoadKind,
  seq: number,
): Promise<PluginInitializationResult> {
  const kind: LoadKind = queuedAs === 'full' ? loadKindNow() : queuedAs;
  if (kind !== queuedAs) {
    logger.debug('The saved choices became unreadable after a full load was queued; loading themes only', { context: CONTEXT });
    if (state.loading === load) state.loadingKind = kind;
  }
  const recordOutcome = (result: PluginInitializationResult): PluginInitializationResult => {
    if (result.kind === 'failed') {
      state.loadFailedAt = Date.now();
      state.failedLoadWasThemeOnly = kind !== 'full';
      if (state.loading === load) state.loadingKind = 'failed';
    } else if (result.kind === 'themesOnly') {
      if (state.loading === load) state.loadingKind = 'themes';
    } else {
      state.loadFailedAt = null;
      if (state.loading === load) state.loadingKind = 'full';
    }
    // A reload that did not load is owed a full load, whatever an earlier load
    // queued before it left behind: two reloads can overlap, the first marks
    // the loader initialized, and the second must not be answered from it.
    if (result.kind !== 'loaded') state.initialized = false;
    return result;
  };
  if (kind !== 'full') return performThemeOnlyLoad().then(recordOutcome);
  return performLoad(load).then(async (result) => {
    recordOutcome(result);
    if (state.initialized) await runOwedReloadTail(result, seq);
    return result;
  });
}

/**
 * Run a reload's tail after a full load: outside the job child, re-seed the
 * built-in prompt templates (a system-prompt plugin changes the shipped set),
 * then tell every reload listener (the job child, which reloads its own).
 * Runs only when a tail is owed to this load (a reload queued at or before
 * it), and once: the debt is cleared before anything awaits. It runs inside the load, so every caller that awaits the
 * load sees it done. A listener must not wait on a plugin reload itself.
 */
async function runOwedReloadTail(result: PluginInitializationResult, seq: number): Promise<void> {
  const owedFrom = state.reloadTailOwedFrom ?? null;
  if (owedFrom === null || seq < owedFrom) return;
  state.reloadTailOwedFrom = null;

  if (!isJobChild()) {
    await reseedBuiltInPrompts();
  }

  for (const [key, listener] of state.listeners) {
    try {
      await listener();
    } catch (error) {
      logger.warn('A plugin reload listener failed', { context: CONTEXT, listener: key, error: getErrorMessage(error) });
    }
  }

  logger.debug('Plugins reloaded', {
    context: CONTEXT,
    kind: result.kind,
    errors: result.errors.length,
    listeners: state.listeners.size,
  });
}

function pluginFolderLabel(source: PluginSource): string {
  switch (source) {
    case 'included':
      return 'bundled';
    case 'npm':
      return 'installed';
    case 'linked':
      return 'development';
  }
}

/**
 * The load while the saved choices cannot be read: the theme registry (the
 * default theme and every installed theme bundle, which are data), for the
 * unlock page and the start-up screens. No plugin is scanned, no module is evaluated, no capability or route
 * is registered, and the loader is not marked initialized.
 */
async function performThemeOnlyLoad(): Promise<PluginInitializationResult> {
  try {
    await initializeThemeRegistry();
    logger.info('Themes loaded; plugins load once the saved on/off choices can be read', { context: CONTEXT });
    return {
      kind: 'themesOnly',
      stats: pluginRegistry.getStats(),
      warnings: [],
      errors: [],
    };
  } catch (error) {
    logger.error('Failed to load themes in a theme-only load', { context: CONTEXT, error: getErrorMessage(error) });
    return {
      kind: 'failed',
      stats: pluginRegistry.getStats(),
      warnings: [],
      errors: [{ plugin: 'system', error: publicErrorMessage(error) }],
    };
  }
}

async function performLoad(load: Promise<PluginInitializationResult>): Promise<PluginInitializationResult> {
  const startTime = Date.now();
  let stats = { total: 0, enabled: 0, disabled: 0, errors: 0 };
  const warnings: LoadBase['warnings'] = [];
  let errors: LoadBase['errors'] = [];

  try {
    // Provide the host's services before loading any plugin: the logger that
    // routes plugin logs into Quilltap's own log, and the app version plugins
    // use to identify themselves in API calls. A plugin creates its logger at
    // module load, so this has to come first.
    provideHostServicesToPlugins();

    // Put back any plugin whose install or upgrade was interrupted mid-swap,
    // and clear leftover staging folders, before the scan reads the folders.
    try {
      const { recoverInterruptedPluginInstalls } = await import('@/lib/plugins/installer');
      await recoverInterruptedPluginInstalls();
    } catch (recoveryError) {
      logger.warn('Could not recover interrupted plugin installs, continuing', {
        context: CONTEXT,
        error: getErrorMessage(recoveryError),
      });
    }

    // Same for themes, once per process, on the first full load (never before unlock).
    try {
      const { recoverInterruptedThemeInstalls } = await import('@/lib/themes/bundle-loader');
      await recoverInterruptedThemeInstalls();
    } catch (recoveryError) {
      logger.warn('Could not recover interrupted theme installs, continuing', {
        context: CONTEXT,
        error: getErrorMessage(recoveryError),
      });
    }

    const scanResult = await scanPlugins();
    const previousPlugins = pluginRegistry.getAll();
    const previousErrors = pluginRegistry.exportState().errors;

    // A manifest's declared `permissions` are a declaration, not a sandbox:
    // nothing is enforced, so nothing is warned about at load (#582).
    const validatedPlugins: LoadedPlugin[] = [];
    const scanErrors: LoadBase['errors'] = [];
    const unreadFolders: PluginSource[] = [];
    carried().clear();
    /** Keep a plugin of the load before: it is loaded as it was, and its files are not read again. */
    const carryOver = (prev: LoadedPlugin): void => {
      // Shallow copy with the manifest's default, so applyStoredPluginEnablement
      // re-applies saved choices without changing what the registry holds.
      const kept = { ...prev, enabled: prev.manifest.enabledByDefault ?? false };
      validatedPlugins.push(kept);
      carried().add(moduleCacheKey(kept));
    };

    for (const folder of scanResult.folders) {
      if (folder.status !== 'unreadable') {
        const folderPlugins = scanResult.plugins.filter((p) => p.source === folder.source);
        validatedPlugins.push(...folderPlugins);
        const seenNames = new Set(folderPlugins.map((p) => p.manifest.name));
        for (const err of scanResult.errors) {
          if (err.source === folder.source) {
            scanErrors.push({
              plugin: err.pluginName,
              error: err.error,
              source: err.source,
              packageName: err.packageName,
            });
            if (err.unreadable) {
              // The entry that could not be read is the plugin's own folder, or
              // (an npm install) the folder its package sits inside; a scoped
              // package's folder name is not its package name.
              const prev = previousPlugins.find(
                (p) =>
                  p.source === folder.source &&
                  !seenNames.has(p.manifest.name) &&
                  (p.pluginPath === err.pluginPath ||
                    (!!err.pluginPath && p.pluginPath.startsWith(`${err.pluginPath}${path.sep}`)) ||
                    p.manifest.name === err.pluginName ||
                    (!!err.packageName && p.manifest.name === err.packageName)),
              );
              if (prev) {
                seenNames.add(prev.manifest.name);
                carryOver(prev);
                logger.debug('Carried plugin over whose entry could not be read', {
                  context: CONTEXT,
                  plugin: prev.manifest.name,
                  pluginPath: prev.pluginPath,
                  source: folder.source,
                });
              }
            }
          }
        }
        continue;
      }

      unreadFolders.push(folder.source);
      const label = pluginFolderLabel(folder.source);
      const reason = publicErrorMessage(folder.error ?? 'Unknown error');
      warnings.push({
        plugin: 'system',
        warnings: [
          `Could not read the ${label} plugins folder (${reason}); plugins already loaded from it were kept as they were.`,
        ],
      });

      let carriedCount = 0;
      for (const prev of previousPlugins) {
        if (prev.source !== folder.source) continue;
        if (await pluginPathIsGone(prev.pluginPath)) {
          logger.debug('Dropping carried plugin whose path is gone', {
            context: CONTEXT,
            plugin: prev.manifest.name,
            pluginPath: prev.pluginPath,
            source: folder.source,
          });
          continue;
        }
        carryOver(prev);
        carriedCount++;
      }

      for (const prevErr of previousErrors) {
        if (prevErr.source !== folder.source) continue;
        scanErrors.push({
          plugin: prevErr.name,
          error: prevErr.error,
          source: prevErr.source,
          packageName: prevErr.packageName,
        });
      }

      logger.debug('Carried plugins over from unreadable folder', {
        context: CONTEXT,
        source: folder.source,
        carried: carriedCount,
      });
    }

    // Include any scan errors whose source was omitted (e.g. from test stubs).
    for (const err of scanResult.errors) {
      if (err.source === undefined) {
        scanErrors.push({
          plugin: err.pluginName,
          error: err.error,
          source: err.source,
          packageName: err.packageName,
        });
      }
    }

    errors = scanErrors;
    logger.debug('Plugins scanned', {
      context: CONTEXT,
      plugins: validatedPlugins.length,
      refused: errors.length,
      unreadFolders,
    });
    pruneModuleCache(validatedPlugins);

    // A plugin kept from the load before had no manifest read this time, so
    // the scan's list is missing it: the names from before are kept with it.
    // Hand the names over now, before reading saved on/off choices can fail:
    // locality is a fact of the manifests.
    const localProviderNames =
      unreadFolders.length > 0 || carried().size > 0
        ? Array.from(
            new Set([
              ...(scanResult.localProviderNames ?? localProviderNamesFromPlugins(validatedPlugins)),
              ...listLocalProviders(),
            ]),
          )
        : scanResult.localProviderNames;
    pluginRegistry.noteLocalProviders(
      localProviderNames ?? localProviderNamesFromPlugins(validatedPlugins),
    );

    // The operator's saved on/off choices win over each manifest's default.
    // A load that cannot read them loads no plugin module: it becomes a
    // theme-only load, the registries stay as they were, and the next call
    // tries again.
    try {
      await applyStoredPluginEnablement(validatedPlugins);
      state.choicesReadFailedAt = null;
    } catch (error) {
      logger.warn('The saved plugin on/off choices could not be read; loading themes only', {
        context: CONTEXT,
        error: getErrorMessage(error),
      });
      if (state.loading === load) state.loadingKind = 'themes';
      state.choicesReadFailedAt = Date.now();
      const themesOnly = await performThemeOnlyLoad();
      return {
        kind: 'themesOnly',
        stats: themesOnly.stats,
        warnings: themesOnly.warnings,
        errors: [
          ...themesOnly.errors,
          {
            plugin: 'system',
            error: `The saved plugin on/off choices could not be read, so no plugin was loaded: ${publicErrorMessage(error)}`,
          },
        ],
      };
    }

    await pluginRegistry.initialize({
      plugins: validatedPlugins,
      errors: errors.map((e) => ({
        pluginName: e.plugin,
        pluginPath: '',
        error: e.error,
        source: e.source,
        packageName: e.packageName,
      })),
      localProviderNames,
    });

    stats = pluginRegistry.getStats();

    const enabledPlugins = pluginRegistry.getEnabled();
    if (enabledPlugins.length > 0) {
      logger.info('Enabled plugins:', {
        context: CONTEXT,
        plugins: enabledPlugins.map((p) => ({
          name: p.manifest.name,
          version: p.manifest.version,
          capabilities: p.capabilities,
        })),
      });
    }

    errors.push(...(await syncRegistries()));

    // The theme registry: the default theme and every .qtap-theme bundle.
    await initializeThemeRegistry();

    try {
      await fileStorageManager.initialize();
    } catch (error) {
      const errorMsg = getErrorMessage(error);
      logger.error('Failed to initialize file storage manager', { context: CONTEXT, error: errorMsg });
      warnings.push({ plugin: 'file-storage', warnings: [`File storage initialization failed: ${publicErrorMessage(error)}`] });
    }

    // Initialized only once every registry is filled, so a second caller never
    // returns early into a half-built registry.
    state.initialized = true;
    state.unreadFolders = [...unreadFolders];

    logger.info('Plugin system initialized', {
      context: CONTEXT,
      duration: `${Date.now() - startTime}ms`,
      total: stats.total,
      enabled: stats.enabled,
      disabled: stats.disabled,
      errors: errors.length,
      warnings: warnings.length,
      unreadFolders,
    });
    return {
      kind: 'loaded',
      unreadFolders,
      stats,
      warnings,
      errors,
    };
  } catch (error) {
    logger.error('Failed to initialize plugin system', { context: CONTEXT, error: getErrorMessage(error) });
    errors.push({ plugin: 'system', error: publicErrorMessage(error) });
    return {
      kind: 'failed',
      stats,
      warnings,
      errors,
    };
  }
}

/** The loaded state, for a caller after a full load. */
function currentResult(): PluginInitializationResult {
  return {
    kind: 'loaded',
    unreadFolders: [...(state.unreadFolders ??= [])],
    stats: pluginRegistry.getStats(),
    warnings: [],
    errors: pluginRegistry.getErrors(),
  };
}

/**
 * Initialize the plugin system. Idempotent: the first call loads; a call
 * during the load joins it; a call after it returns the current state.
 *
 * While the saved choices cannot be read (the instance is locked, or this
 * process's start-up has not run its database migrations) the load is
 * theme-only (see {@link performThemeOnlyLoad}) and later calls while that
 * lasts return it. The first call once they can be read (start-up's own, or
 * any route's that comes first) does the full load, behind the theme-only one
 * if it is still running. A full load whose read fails is theme-only too, and
 * a load that ends as `failed` is tried again once `PLUGIN_CHOICES_RETRY_MS`
 * has passed.
 *
 * @param forceRescan - The same as {@link reloadPlugins}.
 */
export async function initializePlugins(forceRescan: boolean = false): Promise<PluginInitializationResult> {
  if (forceRescan) return reloadPlugins();

  if (state.initialized) return currentResult();

  // A load with no kind was started by an older copy of this module (a dev
  // server's hot reload keeps the process singleton), which loaded in full.
  if (state.loading && state.loadingKind !== 'themes' && state.loadingKind !== 'failed') {
    return state.loading;
  }

  if (state.loading) {
    if (state.loadingKind === 'failed') {
      const failedAt = (state.loadFailedAt ??= null);
      // A theme-only load that failed says nothing about the plugins: once the
      // saved choices can be read, the full load does not wait.
      const fullLoadNowPossible = state.failedLoadWasThemeOnly === true && loadKindNow() === 'full';
      if (!fullLoadNowPossible && failedAt !== null && Date.now() - failedAt < PLUGIN_CHOICES_RETRY_MS) {
        logger.debug('The last plugin load failed recently; not retrying yet', {
          context: CONTEXT,
          retryInMs: PLUGIN_CHOICES_RETRY_MS - (Date.now() - failedAt),
        });
        return state.loading;
      }
      const failedLoad = state.loading;
      await failedLoad.catch(() => undefined);
      if (state.initialized) return currentResult();
      if (state.loading !== failedLoad && state.loading !== null) return state.loading;
      const kind = loadKindNow();
      logger.debug('Retrying plugin load after previous failure', { context: CONTEXT, kind });
      return queueLoad(kind);
    }

    if (loadKindNow() === 'themes') return state.loading;
    // The last full load could not read the choices: wait out the retry
    // interval before scanning and reading again.
    const failedAt = state.choicesReadFailedAt ?? null;
    if (failedAt !== null && Date.now() - failedAt < PLUGIN_CHOICES_RETRY_MS) {
      logger.debug('The saved choices could not be read recently; not retrying yet', {
        context: CONTEXT,
        retryInMs: PLUGIN_CHOICES_RETRY_MS - (Date.now() - failedAt),
      });
      return state.loading;
    }
    // Readable since the theme-only load: wait for it, then load in full
    // unless another caller already queued (or finished) the full load.
    await state.loading.catch(() => undefined);
    if (state.initialized) return currentResult();
    if (state.loadingKind === 'full') return state.loading;
    logger.debug('Saved choices readable: loading plugins after the theme-only load', { context: CONTEXT });
    return queueLoad('full');
  }

  const kind = loadKindNow();
  logger.debug('Loading plugins for the first time', { context: CONTEXT, kind });
  return queueLoad(kind);
}

/**
 * Reload the plugins after they or their on/off switches changed (the
 * switch, install, upgrade, uninstall, a rollback, an import that switched a
 * plugin off): rescan, re-read the saved choices, re-fill every capability
 * registry (an empty one included), dispose what left. Runs after any load
 * already under way. Then, outside the job child, re-seeds the built-in
 * prompt templates (a system-prompt plugin changes the shipped set), and
 * tells every reload listener (the job child, which reloads its own).
 *
 * While the saved choices cannot be read, or when the read fails, the reload
 * is theme-only: the capability registries are left as they are, the loader
 * is no longer initialized, and the next {@link initializePlugins} that can
 * read them loads the plugins.
 *
 * A reload that ends as `failed` leaves the loader not initialized too, also
 * when an earlier reload queued before it loaded. It may have stopped part
 * way, with some registries already refilled. The next
 * {@link initializePlugins} once `PLUGIN_CHOICES_RETRY_MS` has passed loads
 * again; there is no timer.
 */
export async function reloadPlugins(): Promise<PluginInitializationResult> {
  const kind = loadKindNow();
  logger.info('Reloading plugins', { context: CONTEXT, kind });
  state.initialized = false;
  const load = queueLoad(kind);
  // The tail (re-seed, listeners) runs at the end of this load if it is full,
  // else of the first full load after it, whichever call that comes through.
  // Set before anything awaits, so the load cannot finish first.
  state.reloadTailOwedFrom ??= state.loadSeq ?? 0;
  const result = await load;

  if (result.kind === 'themesOnly') {
    logger.debug('Theme-only reload; prompts and listeners wait for the next full load', { context: CONTEXT });
  } else if (result.kind === 'failed') {
    logger.warn('Plugin reload failed; prompts and listeners wait for the next full load', {
      context: CONTEXT,
      errors: result.errors,
    });
  }
  return result;
}

/**
 * Be told after every {@link reloadPlugins}. One listener per key: a second
 * call with the same key (a module evaluated again in another bundle)
 * replaces the first.
 */
export function setPluginReloadListener(key: string, listener: PluginReloadListener): void {
  state.listeners.set(key, listener);
  logger.debug('Plugin reload listener set', { context: CONTEXT, listener: key });
}

/**
 * Re-reconcile the built-in prompt templates after the plugins were
 * reloaded. A failure is logged and does not fail the reload.
 */
export async function reseedBuiltInPrompts(): Promise<void> {
  try {
    logger.debug('Re-seeding built-in prompt templates after plugin reload', { context: CONTEXT });
    await getRepositories().promptTemplates.seedSamplePrompts();
  } catch (error) {
    logger.warn('Failed to re-seed built-in prompt templates', { context: CONTEXT, error: getErrorMessage(error) });
  }
}

// ============================================================================
// STATE ACCESS
// ============================================================================

/**
 * Whether the last full load finished: the plugins are loaded with the saved
 * on/off choices. A theme-only load does not count, so a caller that loads
 * when this is false gets the full load once the choices can be read.
 */
export function isPluginSystemInitialized(): boolean {
  return state.initialized;
}

/** The loader's state, for the system plugins endpoint. */
export function getPluginSystemState() {
  return {
    initialized: state.initialized,
    inProgress: state.loading !== null && !state.initialized,
    registry: pluginRegistry.exportState(),
  };
}

/**
 * What is wrong with a loaded plugin, by plugin name, for its card in
 * Settings: an error a capability registry recorded after the load (a tool
 * refused because its name is reserved for a built-in tool, a list of tools that
 * did not come in time), and the notice that the plugin runs on old files until
 * a restart. A plugin that failed to
 * load has that notice in its load error instead.
 */
export function getPluginCapabilityErrors(): Map<string, string[]> {
  const errors = new Map<string, string[]>();
  for (const [exported, pluginName] of state.active) {
    const found = toolRegistry.getErrorsForPlugin(exported);
    if (found.length > 0) errors.set(pluginName, [...(errors.get(pluginName) ?? []), ...found]);
  }
  for (const plugin of pluginRegistry.getEnabled()) {
    const name = plugin.manifest.name;
    if (!restartNeeded().has(moduleCacheKey(plugin)) || state.loadFailures?.has(name)) continue;
    errors.set(name, [...(errors.get(name) ?? []), PLUGIN_RESTART_NOTICE]);
  }
  if (errors.size > 0) {
    logger.debug('Plugin capability errors read for the plugin list', { context: CONTEXT, plugins: [...errors.keys()] });
  }
  return errors;
}

/**
 * Why each enabled plugin that the last load could not take did not load (its
 * module failed to load, or lacked an export its capabilities need), by plugin
 * name. A plugin in this map is registered and switched on but provides
 * nothing; the plugin list reports it (`quilltap plugins ls`).
 */
export function getPluginLoadFailures(): Map<string, string[]> {
  // `?? []`: a state object made by an older copy of this module (a dev
  // server's hot reload keeps the process singleton) has no map yet.
  const failures = new Map([...(state.loadFailures ?? [])].map(([name, errors]) => [name, [...errors]]));
  if (failures.size > 0) {
    logger.debug('Plugin load failures read for the plugin list', { context: CONTEXT, plugins: [...failures.keys()] });
  }
  return failures;
}

/**
 * Reset the plugin system (for tests): forget the load and the kept modules,
 * empty every registry and withdraw the host services. Reload listeners stay.
 */
export function resetPluginSystem(): void {
  state.initialized = false;
  state.loading = null;
  state.loadingKind = null;
  state.reloadTailOwedFrom = null;
  state.choicesReadFailedAt = null;
  state.loadFailedAt = null;
  state.unreadFolders = [];
  state.modules.clear();
  state.routeHandlers = new Map();
  state.clearedFolders = new Set();
  state.active.clear();
  state.loadFailures = new Map();
  state.heldFiles = new Map();
  state.restartNeeded = new Set();
  pluginRegistry.reset();
  pluginRouteRegistry.routes.clear();
  pluginRouteRegistry.initialized = false;
  pluginRouteRegistry.skipValidation = false;
  themeRegistry.reset();
  providerRegistry.reset();
  toolRegistry.reset();
  searchProviderRegistry.reset();
  moderationProviderRegistry.reset();
  systemPromptRegistry.reset();
  withdrawHostServicesFromPlugins();
  logger.debug('Plugin system reset', { context: CONTEXT });
}
