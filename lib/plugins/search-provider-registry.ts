/**
 * Search Provider Registry
 *
 * Singleton registry for managing web search provider plugins.
 * Provides centralized access to search provider plugins and metadata.
 *
 * Search providers power the built-in `search_web` tool by providing
 * pluggable backends (e.g., Serper, Bing, DuckDuckGo).
 *
 * Extends AbstractProviderRegistry for shared registration, lookup,
 * initialisation, validation, stats, errors, and state export logic.
 *
 * @module plugins/search-provider-registry
 */

import type {
  SearchProviderPlugin,
  SearchProviderMetadata,
  SearchProviderConfigRequirements,
} from '@quilltap/plugin-sdk';
import { AbstractProviderRegistry, type ProviderRegistryBaseState } from './abstract-provider-registry';

// ============================================================================
// TYPES
// ============================================================================

export interface SearchProviderRegistryState extends ProviderRegistryBaseState<SearchProviderPlugin> {
  /**
   * The plugin that owns each registered search provider, by `providerName`:
   * its manifest name, so the host can read the manifest's
   * `searchProviderConfig`. Filled by the loader.
   */
  owners: Map<string, string>;
}

// ============================================================================
// GLOBAL STATE PERSISTENCE
// ============================================================================

// Extend globalThis type for our search provider registry state
// This ensures state persists across Next.js hot module reloads in development
declare global {
  var __quilltapSearchProviderRegistryState: SearchProviderRegistryState | undefined;
}

// ============================================================================
// REGISTRY SINGLETON
// ============================================================================

class SearchProviderRegistry extends AbstractProviderRegistry<SearchProviderPlugin> {
  protected readonly registryName = 'search-provider-registry';
  protected readonly globalStateKey = '__quilltapSearchProviderRegistryState';
  protected readonly typeName = 'search provider';

  protected createEmptyState(): SearchProviderRegistryState {
    return {
      initialized: false,
      providers: new Map(),
      errors: new Map(),
      owners: new Map(),
      lastInitTime: null,
    };
  }

  /**
   * Initialise the registry with the enabled search provider plugins.
   *
   * @param providers The search provider plugins
   * @param owners Each plugin's manifest name, keyed by the plugin object (the
   *   loader's map)
   */
  override async initialize(
    providers: SearchProviderPlugin[],
    owners?: ReadonlyMap<object, string>
  ): Promise<void> {
    await super.initialize(providers);
    const recorded = new Map<string, string>();
    for (const provider of providers) {
      const owner = owners?.get(provider);
      if (owner && this.state.providers.get(provider.metadata.providerName) === provider) {
        recorded.set(provider.metadata.providerName, owner);
      }
    }
    this.searchState.owners = recorded;
    this.registryLogger.debug('Search provider owners recorded', {
      providers: this.state.providers.size,
      owned: recorded.size,
    });
  }

  /**
   * The manifest name of the plugin that registered a search provider, or
   * null when the registry was filled without one.
   *
   * @param providerName The provider's `metadata.providerName`
   */
  getOwningPluginName(providerName: string): string | null {
    // `?.`: a state object made by an older copy of this module (a dev
    // server's hot reload keeps it on globalThis) has no owners map.
    return this.searchState.owners?.get(providerName) ?? null;
  }

  /** The state with this registry's own field (the base class types only the shared ones). */
  private get searchState(): SearchProviderRegistryState {
    return this.state as SearchProviderRegistryState;
  }

  /**
   * Check if any search provider is registered and available
   *
   * Used by the search_web tool to determine if web search
   * functionality is available.
   *
   * @returns true if at least one search provider is registered
   */
  isSearchConfigured(): boolean {
    return this.isConfigured();
  }
}

// ============================================================================
// SINGLETON INSTANCE
// ============================================================================

/**
 * Global search provider registry instance
 */
export const searchProviderRegistry = new SearchProviderRegistry();

// ============================================================================
// CONVENIENCE FUNCTIONS
// ============================================================================

/**
 * Register a search provider plugin
 *
 * @param plugin The search provider plugin to register
 */
export function registerSearchProvider(plugin: SearchProviderPlugin): void {
  searchProviderRegistry.registerProvider(plugin);
}

/**
 * Get a search provider plugin by name
 *
 * @param name The provider name
 * @returns The search provider plugin or null
 */
export function getSearchProvider(name: string): SearchProviderPlugin | null {
  return searchProviderRegistry.getProvider(name);
}

/**
 * Get all registered search provider plugins
 *
 * @returns Array of all registered search providers
 */
export function getAllSearchProviders(): SearchProviderPlugin[] {
  return searchProviderRegistry.getAllProviders();
}

/**
 * Check if a search provider is registered
 *
 * @param name The provider name
 * @returns true if provider exists
 */
export function hasSearchProvider(name: string): boolean {
  return searchProviderRegistry.hasProvider(name);
}

/**
 * Get list of search provider names
 *
 * @returns Array of provider names
 */
export function getSearchProviderNames(): string[] {
  return searchProviderRegistry.getProviderNames();
}

/**
 * Get search provider metadata
 *
 * @param name The provider name
 * @returns Search provider metadata or null
 */
export function getSearchProviderMetadata(name: string): SearchProviderMetadata | null {
  return searchProviderRegistry.getProviderMetadata(name);
}

/**
 * Get all search provider metadata
 *
 * @returns Array of metadata for all search providers
 */
export function getAllSearchProviderMetadata(): SearchProviderMetadata[] {
  return searchProviderRegistry.getAllProviderMetadata();
}

/**
 * Get configuration requirements for a search provider
 *
 * @param name The provider name
 * @returns Config requirements or null
 */
export function getSearchProviderConfigRequirements(name: string): SearchProviderConfigRequirements | null {
  return searchProviderRegistry.getConfigRequirements(name);
}

/**
 * Get the default (first registered) search provider
 *
 * @returns The first registered search provider plugin, or null if none
 */
export function getDefaultSearchProvider(): SearchProviderPlugin | null {
  return searchProviderRegistry.getDefaultProvider();
}

/**
 * Check if any search provider is configured and available
 *
 * @returns true if at least one search provider is registered
 */
export function isSearchConfigured(): boolean {
  return searchProviderRegistry.isSearchConfigured();
}

/**
 * Initialize the search provider registry
 *
 * @param providers Array of search provider plugins to register
 * @param owners Each plugin's manifest name, keyed by the plugin object
 */
export async function initializeSearchProviderRegistry(
  providers: SearchProviderPlugin[],
  owners?: ReadonlyMap<object, string>
): Promise<void> {
  return searchProviderRegistry.initialize(providers, owners);
}

/**
 * Get search provider registry statistics
 *
 * @returns Statistics about registered search providers
 */
export function getSearchProviderRegistryStats() {
  return searchProviderRegistry.getStats();
}

/**
 * Get search provider registry errors
 *
 * @returns Array of registration errors
 */
export function getSearchProviderRegistryErrors() {
  return searchProviderRegistry.getErrors();
}

/**
 * Check if search provider registry is initialized
 *
 * @returns true if initialized
 */
export function isSearchProviderRegistryInitialized(): boolean {
  return searchProviderRegistry.isInitialized();
}
