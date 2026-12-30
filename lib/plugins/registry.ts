/**
 * Plugin Registry
 *
 * Singleton registry for managing loaded plugins.
 * Provides centralized access to plugin information and capabilities.
 *
 * Extends AbstractRegistry for HMR-safe global state persistence.
 */

import { logger } from '@/lib/logger';
import { AbstractRegistry } from './base-registry';
import type { BaseRegistryState } from './base-registry';
import type { LoadedPlugin, PluginScanResult, PluginSource } from './manifest-loader';
import type { PluginCapability } from '@/lib/schemas/plugin-manifest';
import { listLocalProviders, setLocalProviders } from './provider-locality';

/**
 * Extract `providerConfig.providerName` from every plugin whose manifest
 * declares `runsLocally: true` (fallback when a scan result omits
 * `localProviderNames`).
 */
export function localProviderNamesFromPlugins(plugins: readonly LoadedPlugin[]): string[] {
  return plugins
    .map((plugin) => plugin.manifest.providerConfig)
    .filter((config) => config?.runsLocally === true && !!config.providerName)
    .map((config) => config!.providerName);
}

// ============================================================================
// TYPES
// ============================================================================

/** A plugin the scan refused: why, and where it was found. */
export interface PluginRegistryError {
  error: string;
  source?: PluginSource;
  packageName?: string;
}

export interface PluginRegistryState extends BaseRegistryState {
  plugins: Map<string, LoadedPlugin>;
  errors: Map<string, PluginRegistryError>;
  capabilities: Map<PluginCapability, string[]>;
  lastScanTime: Date | null;
}

// ============================================================================
// GLOBAL STATE PERSISTENCE
// ============================================================================

// Extend globalThis type for our plugin registry state
// This ensures state persists across dev-server module reloads
declare global {
  var __quilltapPluginRegistryState: PluginRegistryState | undefined;
}

// ============================================================================
// REGISTRY SINGLETON
// ============================================================================

class PluginRegistry extends AbstractRegistry<PluginRegistryState> {
  protected readonly registryName = 'plugin-registry';
  protected readonly globalStateKey = '__quilltapPluginRegistryState';

  protected createEmptyState(): PluginRegistryState {
    return {
      initialized: false,
      lastInitTime: null,
      plugins: new Map(),
      errors: new Map(),
      capabilities: new Map(),
      lastScanTime: null,
    };
  }

  /**
   * Initialize the registry with scanned plugins
   */
  async initialize(scanResult: Omit<PluginScanResult, 'folders'>): Promise<void> {
    // Clear existing state
    this.state.plugins.clear();
    this.state.errors.clear();
    this.state.capabilities.clear();

    // Register plugins
    for (const plugin of scanResult.plugins) {
      this.registerPlugin(plugin);
    }

    // Store errors
    for (const error of scanResult.errors) {
      this.state.errors.set(error.pluginName, {
        error: error.error,
        source: error.source,
        packageName: error.packageName,
      });
    }

    // Which providers run locally is read from the manifests the scan read,
    // whatever became of each plugin (on, off, left out by the site
    // configuration, refused by its stamp, or failing to load later). The
    // on/off switch never changes it; the next scan does.
    this.noteLocalProviders(
      scanResult.localProviderNames ?? localProviderNamesFromPlugins(scanResult.plugins),
    );

    this.state.initialized = true;
    this.state.lastScanTime = new Date();
    this.state.lastInitTime = this.state.lastScanTime;
  }

  /**
   * Record which providers run locally from the manifests a scan just read.
   * Called by the loader right after scanning, before later steps (such as
   * reading saved on/off choices) can fail: locality is a fact of the
   * manifests, so it does not wait for the load to succeed.
   */
  noteLocalProviders(names: readonly string[]): void {
    setLocalProviders(names);
    logger.debug('Local providers read from the scanned plugin manifests', {
      context: this.registryName,
      providers: listLocalProviders(),
    });
  }

  /**
   * Forget every plugin, and with them every provider their manifests
   * declared local.
   */
  override reset(): void {
    super.reset();
    setLocalProviders([]);
  }

  /**
   * Register a single plugin
   */
  private registerPlugin(plugin: LoadedPlugin): void {
    const pluginName = plugin.manifest.name;

    // Store plugin
    this.state.plugins.set(pluginName, plugin);

    // Index by capabilities
    for (const capability of plugin.capabilities) {
      if (!this.state.capabilities.has(capability)) {
        this.state.capabilities.set(capability, []);
      }
      this.state.capabilities.get(capability)!.push(pluginName);
    }
  }

  /**
   * Get all registered plugins
   */
  getAll(): LoadedPlugin[] {
    return Array.from(this.state.plugins.values());
  }

  /**
   * Get enabled plugins only
   */
  getEnabled(): LoadedPlugin[] {
    return this.getAll().filter(p => p.enabled);
  }

  /**
   * Get a specific plugin by name
   */
  get(name: string): LoadedPlugin | null {
    return this.state.plugins.get(name) || null;
  }

  /**
   * Get plugins by capability
   */
  getByCapability(capability: PluginCapability): LoadedPlugin[] {
    const names = this.state.capabilities.get(capability) || [];
    return names
      .map(name => this.state.plugins.get(name))
      .filter((p): p is LoadedPlugin => p !== undefined);
  }

  /**
   * Get enabled plugins by capability
   */
  getEnabledByCapability(capability: PluginCapability): LoadedPlugin[] {
    return this.getByCapability(capability).filter(p => p.enabled);
  }

  /**
   * Check if a plugin is registered
   */
  has(name: string): boolean {
    return this.state.plugins.has(name);
  }

  /**
   * Enable a plugin
   */
  enable(name: string): boolean {
    const plugin = this.state.plugins.get(name);
    if (!plugin) {
      logger.warn('Cannot enable plugin: not found', { name });
      return false;
    }

    plugin.enabled = true;
    logger.info('Plugin enabled', { name });
    return true;
  }

  /**
   * Disable a plugin
   */
  disable(name: string): boolean {
    const plugin = this.state.plugins.get(name);
    if (!plugin) {
      logger.warn('Cannot disable plugin: not found', { name });
      return false;
    }

    plugin.enabled = false;
    logger.info('Plugin disabled', { name });
    return true;
  }

  /**
   * Get all available capabilities
   */
  getCapabilities(): PluginCapability[] {
    return Array.from(this.state.capabilities.keys());
  }

  /**
   * Get registry statistics
   */
  getStats() {
    const all = this.getAll();
    const enabled = this.getEnabled();

    return {
      total: all.length,
      enabled: enabled.length,
      disabled: all.length - enabled.length,
      errors: this.state.errors.size,
      capabilities: this.state.capabilities.size,
      initialized: this.state.initialized,
      lastScan: this.state.lastScanTime?.toISOString() || null,
    };
  }

  /**
   * Get all errors
   */
  getErrors(): Array<{ plugin: string; error: string }> {
    return Array.from(this.state.errors.entries()).map(([plugin, entry]) => ({
      plugin,
      error: entry.error,
    }));
  }

  /**
   * Export registry state (for debugging/admin UI)
   */
  exportState() {
    return {
      initialized: this.state.initialized,
      lastScanTime: this.state.lastScanTime?.toISOString() || null,
      plugins: Array.from(this.state.plugins.entries()).map(([name, plugin]) => {
        return {
          name,
          title: plugin.manifest.title,
          version: plugin.packageVersion ?? plugin.manifest.version,
          enabled: plugin.enabled,
          capabilities: plugin.capabilities,
          path: plugin.pluginPath,
          source: plugin.source,
          packageName: plugin.packageName,
          // The contract stamp the plugin was built for (`quilltap plugins ls`).
          contract: plugin.manifest.contract ?? null,
          sdkVersion: plugin.manifest.sdkVersion ?? null,
          hasConfigSchema: Array.isArray(plugin.manifest.configSchema) && plugin.manifest.configSchema.length > 0,
        };
      }),
      // A plugin the scan refused has no card of its own; the Plugins tab
      // draws one from this entry (its name, where it was found, the reason).
      errors: Array.from(this.state.errors.entries()).map(([name, entry]) => ({
        name,
        error: entry.error,
        source: entry.source,
        packageName: entry.packageName,
      })),
      capabilities: Array.from(this.state.capabilities.entries()).map(([cap, plugins]) => ({
        capability: cap,
        plugins,
      })),
      stats: this.getStats(),
    };
  }
}

// ============================================================================
// SINGLETON INSTANCE
// ============================================================================

/**
 * Global plugin registry instance
 */
export const pluginRegistry = new PluginRegistry();

// ============================================================================
// CONVENIENCE FUNCTIONS
// ============================================================================

/**
 * Get all plugins
 */
export function getAllPlugins(): LoadedPlugin[] {
  return pluginRegistry.getAll();
}

/**
 * Get enabled plugins
 */
export function getEnabledPlugins(): LoadedPlugin[] {
  return pluginRegistry.getEnabled();
}

/**
 * Get a specific plugin
 */
export function getPlugin(name: string): LoadedPlugin | null {
  return pluginRegistry.get(name);
}

/**
 * Get plugins by capability
 */
export function getPluginsByCapability(capability: PluginCapability): LoadedPlugin[] {
  return pluginRegistry.getByCapability(capability);
}

/**
 * Get enabled plugins by capability
 */
export function getEnabledPluginsByCapability(capability: PluginCapability): LoadedPlugin[] {
  return pluginRegistry.getEnabledByCapability(capability);
}

/**
 * Check if a plugin exists
 */
export function hasPlugin(name: string): boolean {
  return pluginRegistry.has(name);
}

/**
 * Get registry statistics
 */
export function getPluginStats() {
  return pluginRegistry.getStats();
}
