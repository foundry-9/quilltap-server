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

import { checkExportShape, type ProviderPlugin } from '@quilltap/plugin-sdk';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { withTimeout } from '@/lib/promise-timeout';
import { processSingleton } from '@/lib/utils/process-singleton';
import { getRepositories } from '@/lib/repositories/factory';
import { initializeThemeRegistry, themeRegistry } from '@/lib/themes/theme-registry';
import { fileStorageManager } from '@/lib/file-storage/manager';
import {
  loadPluginModuleFile,
  readPluginExport,
  resolvePluginMain,
} from '@/lib/cli-core/plugins/load-module';
import type { PluginCapability } from '@/lib/schemas/plugin-manifest';
import { scanPlugins, type LoadedPlugin, type PluginLoadError } from './manifest-loader';
import { pluginRegistry } from './registry';
import { applyStoredPluginEnablement, settleDeferredPluginEnablement } from './enablement';
import { registerPluginRoutes, getPluginRouteRegistry, pluginRouteRegistry } from './route-loader';
import { initializeProviderRegistry, providerRegistry } from './provider-registry';
import { initializeToolRegistry, toolRegistry } from './tool-registry';
import { initializeSearchProviderRegistry, searchProviderRegistry } from './search-provider-registry';
import { initializeModerationProviderRegistry, moderationProviderRegistry } from './moderation-provider-registry';
import { initializeSystemPromptRegistry, systemPromptRegistry } from './system-prompt-registry';
import { provideHostServicesToPlugins, withdrawHostServicesFromPlugins } from './host-services';

const CONTEXT = 'plugin-loader';

/** How long a plugin's `dispose()` may take before the load goes on without it. */
const DISPOSE_TIMEOUT_MS = 5_000;

// ============================================================================
// TYPES
// ============================================================================

export interface PluginInitializationResult {
  success: boolean;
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

/** A plugin's failure to load, by plugin name. */
export interface PluginLoadFailure {
  plugin: string;
  error: string;
}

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
  /** The last load finished and every registry is filled. */
  initialized: boolean;
  /** The last load started; later loads queue behind it. */
  loading: Promise<PluginInitializationResult> | null;
  /** Loaded modules by plugin path and version (development plugins are never kept). */
  modules: Map<string, unknown>;
  /**
   * Loaded API route handler files by plugin path, version and file. A
   * development plugin's are kept only until the next load.
   */
  routeHandlers: Map<string, RouteHandlerEntry>;
  /** Each capability export now held by a registry, with its plugin's name. */
  active: Map<object, string>;
  /**
   * Why each plugin the last registry fill could not take failed (its module
   * did not load, or lacked the export a capability needs), by plugin name.
   */
  loadFailures: Map<string, string[]>;
  /** Told after every reload, by key. */
  listeners: Map<string, PluginReloadListener>;
}

const state = processSingleton<LoaderState>('plugins.loader.state', () => ({
  initialized: false,
  loading: null,
  modules: new Map(),
  routeHandlers: new Map(),
  active: new Map(),
  loadFailures: new Map(),
  listeners: new Map(),
}));

// ============================================================================
// MODULES
// ============================================================================

function moduleCacheKey(plugin: LoadedPlugin): string {
  return `${plugin.pluginPath}@${plugin.packageVersion ?? plugin.manifest.version}`;
}

/**
 * Require a plugin's main file: the one require of a plugin module.
 *
 * Every plugin gets the host's lent modules. A plugin outside the app (npm,
 * dev) is read afresh from disk; a bundled one goes through Node's cache.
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

  const modulePath = resolvePluginMain(plugin.pluginPath, plugin.manifest.main);
  const fresh = plugin.source !== 'included';
  logger.debug('Loading plugin module', {
    context: CONTEXT,
    plugin: plugin.manifest.name,
    source: plugin.source,
    modulePath,
    fresh,
  });
  const pluginModule = loadPluginModuleFile(modulePath, {
    fresh,
    log: (message, meta) => logger.debug(message, { context: CONTEXT, plugin: plugin.manifest.name, ...meta }),
  });
  if (keep) state.modules.set(key, pluginModule);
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
  logger.debug('Loading plugin route handler', {
    context: CONTEXT,
    plugin: plugin.manifest.name,
    source: plugin.source,
    handlerPath,
    fresh,
  });
  const handlerModule = loadPluginModuleFile(handlerPath, {
    fresh,
    log: (message, meta) => logger.debug(message, { context: CONTEXT, plugin: plugin.manifest.name, ...meta }),
  });
  state.routeHandlers.set(key, { pluginKey, linked: plugin.source === 'linked', module: handlerModule });
  return handlerModule;
}

/**
 * Forget kept modules and route handlers whose plugin (at that version) the
 * scan no longer found, and every development plugin's route handlers.
 */
function pruneModuleCache(plugins: LoadedPlugin[]): void {
  const current = new Set(plugins.map(moduleCacheKey));
  for (const key of state.modules.keys()) {
    if (current.has(key)) continue;
    state.modules.delete(key);
    logger.debug('Dropped a loaded plugin module that is no longer installed', { context: CONTEXT, key });
  }
  state.routeHandlers ??= new Map();
  for (const [key, entry] of state.routeHandlers) {
    if (current.has(entry.pluginKey) && !entry.linked) continue;
    state.routeHandlers.delete(key);
    logger.debug('Dropped a loaded plugin route handler', {
      context: CONTEXT,
      key,
      reason: entry.linked ? 'development plugin' : 'no longer installed',
    });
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

/** Each contract-1 provider export's registry view, so a reload hands over the same object. */
const providerViews = new WeakMap<object, ProviderPlugin>();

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
      failures.push({ plugin: name, error: `Failed to load plugin module: ${message}` });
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
      const taken = exportForRow(row, plugin, pluginModule);
      if ('error' in taken) {
        logger.error('Plugin module does not have the shape its capabilities need', {
          context: CONTEXT,
          plugin: name,
          registry: row.registry,
          error: taken.error,
        });
        failures.push({ plugin: name, error: taken.error });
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
    const dispose = (exported as { dispose?: unknown }).dispose;
    if (typeof dispose !== 'function') continue;
    logger.debug('Disposing a plugin export that left its registries', { context: CONTEXT, plugin });
    try {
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

/** Run a load after any load already under way. */
function queueLoad(): Promise<PluginInitializationResult> {
  const previous = state.loading;
  const load = (previous ? previous.then(() => undefined, () => undefined) : Promise.resolve()).then(performLoad);
  state.loading = load;
  return load;
}

async function performLoad(): Promise<PluginInitializationResult> {
  const startTime = Date.now();
  const result: PluginInitializationResult = {
    success: false,
    stats: { total: 0, enabled: 0, disabled: 0, errors: 0 },
    warnings: [],
    errors: [],
  };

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

    const scanResult = await scanPlugins();
    result.errors = scanResult.errors.map((err) => ({
      plugin: err.pluginName,
      error: err.error,
      source: err.source,
      packageName: err.packageName,
    }));

    // A manifest's declared `permissions` are a declaration, not a sandbox:
    // nothing is enforced, so nothing is warned about at load (#582).
    const validatedPlugins: LoadedPlugin[] = [...scanResult.plugins];
    logger.debug('Plugins scanned', { context: CONTEXT, plugins: validatedPlugins.length, refused: result.errors.length });
    pruneModuleCache(validatedPlugins);

    // The operator's saved on/off choices win over each manifest's default.
    await applyStoredPluginEnablement(validatedPlugins);

    await pluginRegistry.initialize({
      plugins: validatedPlugins,
      errors: result.errors.map((e) => ({
        pluginName: e.plugin,
        pluginPath: '',
        error: e.error,
        source: e.source,
        packageName: e.packageName,
      })),
    });

    const stats = pluginRegistry.getStats();
    result.stats = stats;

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

    result.errors.push(...(await syncRegistries()));

    // The theme registry: the default theme and every .qtap-theme bundle.
    await initializeThemeRegistry();

    try {
      await fileStorageManager.initialize();
    } catch (error) {
      const errorMsg = getErrorMessage(error);
      logger.error('Failed to initialize file storage manager', { context: CONTEXT, error: errorMsg });
      result.warnings.push({ plugin: 'file-storage', warnings: [`File storage initialization failed: ${errorMsg}`] });
    }

    // Initialized only once every registry is filled, so a second caller never
    // returns early into a half-built registry.
    result.success = true;
    state.initialized = true;

    logger.info('Plugin system initialized', {
      context: CONTEXT,
      duration: `${Date.now() - startTime}ms`,
      total: stats.total,
      enabled: stats.enabled,
      disabled: stats.disabled,
      errors: result.errors.length,
      warnings: result.warnings.length,
    });
    return result;
  } catch (error) {
    logger.error('Failed to initialize plugin system', { context: CONTEXT, error: getErrorMessage(error) });
    result.success = false;
    result.errors.push({ plugin: 'system', error: getErrorMessage(error) });
    return result;
  }
}

/**
 * Apply saved plugin choices deferred while locked, to the live registry. When
 * any plugin was switched, the plugins are reloaded and the reload's result
 * returned; otherwise null.
 */
async function settleDeferredEnablement(): Promise<PluginInitializationResult | null> {
  const switched = await settleDeferredPluginEnablement(
    (name, enabled) => (enabled ? pluginRegistry.enable(name) : pluginRegistry.disable(name)),
    (name) => pluginRegistry.get(name)?.enabled,
  );
  if (switched === 0) return null;
  logger.debug('Deferred plugin on/off choices switched plugins; reloading', { context: CONTEXT, switched });
  return reloadPlugins();
}

/**
 * Initialize the plugin system. Idempotent: the first call loads; a call
 * during the load joins it; a call after it returns the current state, after
 * applying any saved on/off choices a load made while the instance was locked
 * could not read (the unlock page's theme requests can start the plugin
 * system early).
 *
 * @param forceRescan - The same as {@link reloadPlugins}.
 */
export async function initializePlugins(forceRescan: boolean = false): Promise<PluginInitializationResult> {
  if (forceRescan) return reloadPlugins();

  if (state.initialized) {
    const reloaded = await settleDeferredEnablement();
    if (reloaded) return reloaded;
    return {
      success: true,
      stats: pluginRegistry.getStats(),
      warnings: [],
      errors: pluginRegistry.getErrors(),
    };
  }

  if (state.loading) {
    const result = await state.loading;
    return (await settleDeferredEnablement()) ?? result;
  }

  logger.debug('Loading plugins for the first time', { context: CONTEXT });
  return queueLoad();
}

/**
 * Reload the plugins after they or their on/off switches changed (the
 * switch, install, upgrade, uninstall, a rollback, an unlock that switched a
 * plugin): rescan, re-read the saved choices, re-fill every capability
 * registry (an empty one included), dispose what left. Runs after any load
 * already under way. Then, outside the job child, re-seeds the built-in
 * prompt templates (a system-prompt plugin changes the shipped set), and
 * tells every reload listener (the job child, which reloads its own).
 */
export async function reloadPlugins(): Promise<PluginInitializationResult> {
  logger.info('Reloading plugins', { context: CONTEXT });
  state.initialized = false;
  const result = await queueLoad();

  if (process.env.QUILLTAP_JOB_CHILD !== '1') {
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
    success: result.success,
    errors: result.errors.length,
    listeners: state.listeners.size,
  });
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

/** Whether the last load finished. */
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
 * Errors a capability registry recorded against a loaded plugin after the
 * load (a tool refused because its name is reserved for a built-in tool), by
 * plugin name, for the plugin's card in Settings.
 */
export function getPluginCapabilityErrors(): Map<string, string[]> {
  const errors = new Map<string, string[]>();
  for (const [exported, pluginName] of state.active) {
    const error = toolRegistry.getErrorForPlugin(exported);
    if (error) errors.set(pluginName, [...(errors.get(pluginName) ?? []), error]);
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
  state.modules.clear();
  state.routeHandlers = new Map();
  state.active.clear();
  state.loadFailures = new Map();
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
