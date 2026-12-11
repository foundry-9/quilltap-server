/**
 * Provider Registry
 *
 * Singleton registry for managing provider plugins (contract 1's
 * `ProviderPlugin`: a `text`, `image` and `embedding` part, each optional;
 * a contract-0 flat plugin reaches it already adapted by the loader).
 * Provides centralized access to provider plugins, metadata, and factory methods
 * for creating provider instances.
 *
 * This registry integrates with the main plugin system, automatically discovering
 * and registering plugins with the LLM_PROVIDER capability.
 *
 * Extends AbstractProviderRegistry for shared registration, lookup,
 * initialisation, validation, stats, errors, and state export logic.
 *
 * @module plugins/provider-registry
 */

import type {
  ProviderPlugin,
  TextProvider,
  TextProviderPart,
  ImageProvider,
  ProviderMetadata,
  AttachmentSupport,
  ProviderConfigRequirements,
  ImageProviderConstraints,
  ImageGenerationModelInfo,
  ModelInfo,
  MessageFormatSupport,
  CheapModelConfig,
  ToolFormatType,
  EmbeddingProvider,
  LocalEmbeddingProvider,
} from '@quilltap/plugin-sdk';

import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';
import { rewriteLocalhostUrl } from '@/lib/host-rewrite';
import { AbstractProviderRegistry, type ProviderRegistryBaseState } from './abstract-provider-registry';
import { evaluateThinkingTurn } from '@/lib/llm/thinking-turn';
import { clearOutputCeilingCache, withOutputCeiling } from '@/lib/llm/output-ceiling';

// ============================================================================
// TYPES
// ============================================================================

export type ProviderRegistryState = ProviderRegistryBaseState<ProviderPlugin>;

/**
 * What a provider can do, as `/api/v1/providers` and the Almanack report it.
 * Derived by the host: `chat`, `imageGeneration` and `embeddings` from which
 * parts the plugin has; `webSearch`, `toolUse` and `samplingParameters` from
 * its text part.
 */
export interface ProviderCapabilities {
  chat: boolean;
  imageGeneration: boolean;
  embeddings: boolean;
  webSearch: boolean;
  toolUse?: boolean;
  samplingParameters?: boolean;
}

/** The capabilities of a provider plugin (see {@link ProviderCapabilities}). */
export function deriveProviderCapabilities(plugin: ProviderPlugin): ProviderCapabilities {
  const capabilities: ProviderCapabilities = {
    chat: !!plugin.text,
    imageGeneration: !!plugin.image,
    embeddings: !!plugin.embedding,
    webSearch: plugin.text?.capabilities.webSearch ?? false,
  };
  if (plugin.text?.capabilities.toolUse !== undefined) capabilities.toolUse = plugin.text.capabilities.toolUse;
  if (plugin.text?.capabilities.samplingParameters !== undefined) {
    capabilities.samplingParameters = plugin.text.capabilities.samplingParameters;
  }
  return capabilities;
}

// ============================================================================
// GLOBAL STATE PERSISTENCE
// ============================================================================

// Extend globalThis type for our provider registry state
// This ensures state persists across Next.js hot module reloads in development
declare global {
  var __quilltapProviderRegistryState: ProviderRegistryState | undefined;
}

// ============================================================================
// DEFAULT CAPABILITIES
// ============================================================================

const DEFAULT_CAPABILITIES = {
  chat: 'chat',
  imageGeneration: 'imageGeneration',
  embeddings: 'embeddings',
  webSearch: 'webSearch',
  toolUse: 'toolUse',
} as const;

// ============================================================================
// REGISTRY SINGLETON
// ============================================================================

/**
 * The address a plugin is handed for a profile's base URL: rewritten for
 * Docker (`rewriteLocalhostUrl`) when there is one. Every call the host makes
 * into a provider plugin with a base URL goes through this — the registry's
 * own factories and catalog read, and `lib/llm/model-management.ts`.
 */
export function resolveProviderBaseUrl(baseUrl?: string): string | undefined {
  return baseUrl ? rewriteLocalhostUrl(baseUrl) : baseUrl;
}

class ProviderRegistry extends AbstractProviderRegistry<ProviderPlugin> {
  protected readonly registryName = 'provider-registry';
  protected readonly globalStateKey = '__quilltapProviderRegistryState';
  protected readonly typeName = 'provider';

  protected createEmptyState(): ProviderRegistryState {
    return {
      initialized: false,
      providers: new Map(),
      errors: new Map(),
      lastInitTime: null,
    };
  }

  // =========================================================================
  // LEGACY NAMES
  // =========================================================================

  /**
   * The name a provider is registered under: `name` itself when a plugin is
   * registered under it, else the current name of the plugin that lists it
   * among its `metadata.legacyNames` (compared ignoring case:
   * `GOOGLE_IMAGEN` → `GOOGLE`). A name no plugin knows comes back
   * unchanged. Stored rows are never rewritten; the provider catalogue
   * (`lib/plugins/provider-catalogue.ts`) resolves through here at lookup.
   * `getProvider` itself stays exact.
   */
  resolveProviderName(name: string): string {
    if (!name || this.getProvider(name)) return name;
    const folded = name.toUpperCase();
    for (const plugin of this.getAllProviders()) {
      if (plugin.metadata.legacyNames?.some((legacy) => legacy.toUpperCase() === folded)) {
        this.registryLogger.debug('Resolved a legacy provider name', {
          legacyName: name,
          provider: plugin.metadata.providerName,
        });
        return plugin.metadata.providerName;
      }
    }
    return name;
  }

  // =========================================================================
  // LLM-SPECIFIC HELPERS
  // =========================================================================

  private requireProvider(name: string): ProviderPlugin {
    const plugin = this.getProvider(name);
    if (!plugin) {
      const error = `Provider '${name}' not found in registry`;
      this.registryLogger.error(error);
      throw new Error(error);
    }
    return plugin;
  }

  private resolveBaseUrl(baseUrl?: string): string | undefined {
    return resolveProviderBaseUrl(baseUrl);
  }

  // =========================================================================
  // FACTORY METHODS (LLM-specific)
  // =========================================================================

  /**
   * Create an LLMProvider instance from a registered plugin
   */
  createLLMProvider(name: string, baseUrl?: string): TextProvider {
    const plugin = this.requireProvider(name);

    if (!plugin.text) {
      const error = `Provider '${name}' does not support chat`;
      this.registryLogger.warn(error);
      throw new Error(error);
    }

    try {
      const resolvedUrl = this.resolveBaseUrl(baseUrl);
      // Every request this provider sends is clamped to the output ceiling
      // the provider has told us about (lib/llm/output-ceiling.ts).
      return withOutputCeiling(name, resolvedUrl, plugin.text.createProvider(resolvedUrl));
    } catch (error) {
      this.registryLogger.error('Failed to create LLM provider', {
        provider: name,
        error: getErrorMessage(error),
      });
      throw error;
    }
  }

  /**
   * Create an ImageGenProvider instance from a registered plugin
   */
  createImageProvider(name: string, baseUrl?: string): ImageProvider {
    const plugin = this.requireProvider(name);

    if (!plugin.image) {
      const error = `Provider '${name}' does not support image generation`;
      this.registryLogger.warn(error);
      throw new Error(error);
    }

    try {
      const resolvedUrl = this.resolveBaseUrl(baseUrl);
      return plugin.image.createProvider(resolvedUrl);
    } catch (error) {
      this.registryLogger.error('Failed to create image provider', {
        provider: name,
        error: getErrorMessage(error),
      });
      throw error;
    }
  }

  /**
   * Create an EmbeddingProvider instance from a registered plugin
   */
  createEmbeddingProvider(name: string, baseUrl?: string): EmbeddingProvider | LocalEmbeddingProvider {
    const plugin = this.requireProvider(name);

    if (!plugin.embedding) {
      const error = `Provider '${name}' does not support embeddings`;
      this.registryLogger.warn(error);
      throw new Error(error);
    }

    try {
      const resolvedUrl = this.resolveBaseUrl(baseUrl);
      return plugin.embedding.createProvider(resolvedUrl);
    } catch (error) {
      this.registryLogger.error('Failed to create embedding provider', {
        provider: name,
        error: getErrorMessage(error),
      });
      throw error;
    }
  }

  // =========================================================================
  // LLM-SPECIFIC QUERY METHODS
  // =========================================================================

  /**
   * Get attachment support information for a provider
   */
  getAttachmentSupport(name: string): AttachmentSupport | null {
    const plugin = this.getProvider(name);
    return plugin?.text?.attachmentSupport || null;
  }

  /**
   * The text part of a provider, or null when it has none (or is unknown).
   */
  getTextPart(name: string): TextProviderPart | null {
    return this.getProvider(name)?.text ?? null;
  }

  /**
   * What a provider can do (see {@link ProviderCapabilities}), or null when
   * it is unknown.
   */
  getCapabilities(name: string): ProviderCapabilities | null {
    const plugin = this.getProvider(name);
    return plugin ? deriveProviderCapabilities(plugin) : null;
  }

  /**
   * Get all providers that support a specific capability
   */
  getProvidersByCapability(capability: keyof typeof DEFAULT_CAPABILITIES): ProviderPlugin[] {
    return this.getAllProviders().filter(
      plugin => deriveProviderCapabilities(plugin)[capability] ?? false
    );
  }

  /**
   * Check if a provider supports a specific capability
   */
  supportsCapability(name: string, capability: keyof typeof DEFAULT_CAPABILITIES): boolean {
    const plugin = this.getProvider(name);
    return plugin ? (deriveProviderCapabilities(plugin)[capability] ?? false) : false;
  }

  /**
   * Get all providers that support attachments
   */
  getProvidersWithAttachmentSupport(): ProviderPlugin[] {
    return this.getAllProviders().filter(
      plugin => plugin.text?.attachmentSupport.supportsAttachments ?? false
    );
  }

  /**
   * Get image provider constraints for a provider
   */
  getImageProviderConstraints(name: string): ImageProviderConstraints | null {
    const plugin = this.getProvider(name);
    if (!plugin) {
      return null;
    }

    if (!plugin.image) {
      return null;
    }

    if (typeof plugin.image.getConstraints === 'function') {
      return plugin.image.getConstraints();
    }

    return null;
  }

  /**
   * Get the statically-declared image generation models for a provider.
   *
   * Synchronous (reads the plugin's in-process declaration; no network), so it
   * is safe to call from the forked background-job child. Returns null when the
   * provider is unknown, lacks image generation, or does not declare models.
   */
  getImageGenerationModels(name: string): ImageGenerationModelInfo[] | null {
    const plugin = this.getProvider(name);
    if (!plugin) {
      return null;
    }

    if (!plugin.image) {
      return null;
    }

    if (typeof plugin.image.getModels === 'function') {
      return plugin.image.getModels();
    }

    return null;
  }

  /**
   * Validate an API key (override — uses requireProvider for strict checking)
   */
  override async validateApiKey(name: string, apiKey: string, baseUrl?: string): Promise<boolean> {
    const plugin = this.requireProvider(name);
    const resolvedUrl = this.resolveBaseUrl(baseUrl);
    return plugin.validateApiKey(apiKey, resolvedUrl);
  }

  /**
   * Fetch available models from a provider, with localhost URL rewriting.
   */
  async getAvailableModels(name: string, apiKey: string, baseUrl?: string): Promise<string[]> {
    const plugin = this.requireProvider(name);

    if (!plugin.text?.getAvailableModels) {
      return [];
    }

    const resolvedUrl = this.resolveBaseUrl(baseUrl);
    return plugin.text.getAvailableModels(apiKey, resolvedUrl);
  }

  // =========================================================================
  // Runtime Configuration Query Methods
  // =========================================================================

  /**
   * Get message format support for a provider
   */
  getMessageFormat(name: string): MessageFormatSupport {
    const plugin = this.getProvider(name);
    return plugin?.text?.messageFormat ?? { supportsNameField: false, supportedRoles: [] };
  }

  /**
   * Get token estimation multiplier for a provider
   */
  getCharsPerToken(name: string): number {
    const plugin = this.getProvider(name);
    return plugin?.text?.charsPerToken ?? 3.5;
  }

  /**
   * Get tool format type for a provider
   */
  getToolFormat(name: string): ToolFormatType {
    const plugin = this.getProvider(name);
    return plugin?.text?.tools?.format ?? 'openai';
  }

  /**
   * Get cheap model configuration for a provider
   */
  getCheapModelConfig(name: string): CheapModelConfig | null {
    const plugin = this.getProvider(name);
    return plugin?.text?.cheapModels ?? null;
  }

  /**
   * The context window the provider's plugin declares for a model it has no
   * other figure for (`defaultContextWindow`), or undefined when it declares
   * none. Read after the per-model tables (`lib/llm/model-context-data.ts`).
   */
  getDeclaredContextWindow(name: string): number | undefined {
    const plugin = this.getProvider(name);
    return plugin?.text?.defaultContextWindow;
  }

  /**
   * Get model pricing from plugin's getModelInfo()
   */
  getModelPricing(providerName: string, modelId: string): { input: number; output: number } | null {
    const plugin = this.getProvider(providerName);
    const models = plugin?.text?.getModelInfo?.() ?? [];
    const model = models.find(m => m.id === modelId);
    return model?.pricing ?? null;
  }

  /**
   * The plugin's static model table (`getModelInfo()`), or `[]` when it has
   * none or the call throws.
   */
  getStaticModelInfo(providerName: string): ModelInfo[] {
    const plugin = this.getProvider(providerName);
    try {
      return plugin?.text?.getModelInfo?.() ?? [];
    } catch (error) {
      this.registryLogger.warn('Provider getModelInfo threw', {
        provider: providerName,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  /**
   * Whether the plugin publishes a live model catalog (`getModelCatalog`).
   */
  hasModelCatalog(providerName: string): boolean {
    return typeof this.getProvider(providerName)?.text?.getModelCatalog === 'function';
  }

  /**
   * The plugin's live, detailed model catalog. Returns `null` when the plugin
   * has no `getModelCatalog`; rethrows the plugin's own failure so the caller
   * can say why. Uncached — `lib/llm/model-catalog.ts` caches it.
   */
  async getModelCatalog(providerName: string, apiKey: string, baseUrl?: string): Promise<ModelInfo[] | null> {
    const plugin = this.getProvider(providerName);
    if (!plugin?.text?.getModelCatalog) return null;
    this.registryLogger.debug('Fetching provider model catalog', { provider: providerName, hasBaseUrl: !!baseUrl });
    return plugin.text.getModelCatalog(apiKey, this.resolveBaseUrl(baseUrl));
  }

  /**
   * Whether a connection profile on this provider will run a thinking turn.
   *
   * Joins the two halves the plugin owns — its declared `thinkingTurnRule`
   * (which `parameters` key switches reasoning on or off) and its model
   * table's `thinksByDefault` flag — and hands both to the shared evaluator in
   * `lib/llm/thinking-turn`, which is also what the profile editor runs in the
   * browser. Never re-derive the answer at a call site (bug 85).
   */
  profileRunsThinkingTurn(
    providerName: string | null | undefined,
    modelName: string | null | undefined,
    parameters: Record<string, unknown> | null | undefined
  ): boolean {
    if (!providerName) return false;
    const plugin = this.getProvider(providerName);
    if (!plugin) return false;

    let model: ModelInfo | undefined;
    if (modelName) {
      try {
        model = plugin.text?.getModelInfo?.().find(m => m.id === modelName);
      } catch {
        model = undefined;
      }
    }

    return evaluateThinkingTurn({
      rule: plugin.text?.thinkingTurnRule ?? null,
      parameters: parameters ?? null,
      model: model ?? null,
    });
  }

  // =========================================================================
  // EXPORT (override for LLM-specific fields)
  // =========================================================================

  protected override mapProviderToExportItem(name: string, plugin: ProviderPlugin): Record<string, unknown> {
    return {
      name,
      displayName: plugin.metadata.displayName,
      description: plugin.metadata.description,
      capabilities: deriveProviderCapabilities(plugin),
      attachmentSupport: plugin.text?.attachmentSupport,
      configRequirements: {
        requiresApiKey: plugin.config.requiresApiKey,
        requiresBaseUrl: plugin.config.requiresBaseUrl,
      },
    };
  }
}

// ============================================================================
// SINGLETON INSTANCE
// ============================================================================

/**
 * Global provider registry instance
 */
export const providerRegistry = new ProviderRegistry();

// ============================================================================
// CONVENIENCE FUNCTIONS
// ============================================================================

/**
 * Register a provider plugin
 */
export function registerProvider(plugin: ProviderPlugin): void {
  providerRegistry.registerProvider(plugin);
}

/**
 * Get a provider plugin by name
 */
export function getProvider(name: string): ProviderPlugin | null {
  return providerRegistry.getProvider(name);
}

/**
 * Get all registered provider plugins
 */
export function getAllProviders(): ProviderPlugin[] {
  return providerRegistry.getAllProviders();
}

/**
 * Check if a provider is registered
 */
export function hasProvider(name: string): boolean {
  return providerRegistry.hasProvider(name);
}

/**
 * Get list of provider names
 */
export function getProviderNames(): string[] {
  return providerRegistry.getProviderNames();
}

/**
 * Create an LLMProvider instance
 */
export function createLLMProvider(name: string, baseUrl?: string): TextProvider {
  return providerRegistry.createLLMProvider(name, baseUrl);
}

/**
 * Create an ImageGenProvider instance
 */
export function createImageProvider(name: string, baseUrl?: string): ImageProvider {
  return providerRegistry.createImageProvider(name, baseUrl);
}

/**
 * Create an EmbeddingProvider instance
 */
export function createEmbeddingProvider(name: string, baseUrl?: string): EmbeddingProvider | LocalEmbeddingProvider {
  return providerRegistry.createEmbeddingProvider(name, baseUrl);
}

/**
 * Get provider metadata
 */
export function getProviderMetadata(name: string): ProviderMetadata | null {
  return providerRegistry.getProviderMetadata(name);
}

/**
 * Get all provider metadata
 */
export function getAllProviderMetadata(): ProviderMetadata[] {
  return providerRegistry.getAllProviderMetadata();
}

/**
 * Get attachment support for a provider
 */
export function getAttachmentSupport(name: string): AttachmentSupport | null {
  return providerRegistry.getAttachmentSupport(name);
}

/**
 * Get configuration requirements for a provider
 */
export function getConfigRequirements(name: string): ProviderConfigRequirements | null {
  return providerRegistry.getConfigRequirements(name);
}

/**
 * Get providers with a specific capability
 */
export function getProvidersByCapability(
  capability: keyof typeof DEFAULT_CAPABILITIES
): ProviderPlugin[] {
  return providerRegistry.getProvidersByCapability(capability);
}

/**
 * Check if provider supports a capability
 */
export function supportsCapability(
  name: string,
  capability: keyof typeof DEFAULT_CAPABILITIES
): boolean {
  return providerRegistry.supportsCapability(name, capability);
}

/**
 * Get providers with attachment support
 */
export function getProvidersWithAttachmentSupport(): ProviderPlugin[] {
  return providerRegistry.getProvidersWithAttachmentSupport();
}

/**
 * Get image provider constraints for a provider
 */
export function getImageProviderConstraints(name: string): ImageProviderConstraints | null {
  return providerRegistry.getImageProviderConstraints(name);
}

/**
 * Get the statically-declared image generation models for a provider.
 */
export function getImageGenerationModels(name: string): ImageGenerationModelInfo[] | null {
  return providerRegistry.getImageGenerationModels(name);
}

/**
 * Initialize the provider registry
 */
export async function initializeProviderRegistry(providers: ProviderPlugin[]): Promise<void> {
  await providerRegistry.initialize(providers);
  // A (re)loaded plugin may report different limits or catalogs: forget what
  // the old ones said (#444). Dynamic import: the catalog module reads this one.
  clearOutputCeilingCache();
  const { clearModelCatalogCache } = await import('@/lib/llm/model-catalog');
  clearModelCatalogCache();
  logger.debug('[Provider Registry] Cleared learned output ceilings and model catalogs after (re)initialization');
}

/**
 * Get registry statistics
 */
export function getProviderRegistryStats() {
  return providerRegistry.getStats();
}

/**
 * Get registry errors
 */
export function getProviderRegistryErrors() {
  return providerRegistry.getErrors();
}

/**
 * Check if registry is initialized
 */
export function isProviderRegistryInitialized(): boolean {
  return providerRegistry.isInitialized();
}

// ============================================================================
// RUNTIME CONFIGURATION CONVENIENCE FUNCTIONS
// ============================================================================

/**
 * Get message format support for a provider
 */
export function getMessageFormat(name: string): MessageFormatSupport {
  return providerRegistry.getMessageFormat(name);
}

/**
 * Get token estimation multiplier for a provider
 */
export function getCharsPerToken(name: string): number {
  return providerRegistry.getCharsPerToken(name);
}

/**
 * Get tool format type for a provider
 */
export function getToolFormat(name: string): ToolFormatType {
  return providerRegistry.getToolFormat(name);
}

/**
 * Get cheap model configuration for a provider
 */
export function getCheapModelConfig(name: string): CheapModelConfig | null {
  return providerRegistry.getCheapModelConfig(name);
}

/**
 * The context window a provider's plugin declares (`defaultContextWindow`), or undefined.
 */
export function getDeclaredContextWindow(name: string): number | undefined {
  return providerRegistry.getDeclaredContextWindow(name);
}

/**
 * Get model pricing from plugin's getModelInfo()
 */
export function getModelPricing(providerName: string, modelId: string): { input: number; output: number } | null {
  return providerRegistry.getModelPricing(providerName, modelId);
}

/**
 * A provider plugin's static model table (`getModelInfo()`), `[]` if none.
 */
export function getStaticModelInfo(providerName: string): ModelInfo[] {
  return providerRegistry.getStaticModelInfo(providerName);
}

/**
 * Whether a provider plugin publishes a live model catalog.
 */
export function hasModelCatalog(providerName: string): boolean {
  return providerRegistry.hasModelCatalog(providerName);
}

/**
 * A provider plugin's live model catalog, or `null` when it has none.
 */
export function getProviderModelCatalog(providerName: string, apiKey: string, baseUrl?: string): Promise<ModelInfo[] | null> {
  return providerRegistry.getModelCatalog(providerName, apiKey, baseUrl);
}

/**
 * Whether a connection profile will run a thinking turn (bug 85).
 */
export function profileRunsThinkingTurn(
  providerName: string | null | undefined,
  modelName: string | null | undefined,
  parameters: Record<string, unknown> | null | undefined
): boolean {
  return providerRegistry.profileRunsThinkingTurn(providerName, modelName, parameters);
}
