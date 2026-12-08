/**
 * Quilltap Plugin System
 *
 * Main exports for the plugin system.
 */

// Export manifest schema and types (contract 1, from @quilltap/plugin-sdk)
export type {
  PluginManifest,
  PluginManifestInput,
  PluginAuthor,
  APIRoute,
  Permissions,
  ConfigSchema,
  PluginCapability,
} from '@/lib/schemas/plugin-manifest';

export {
  PluginManifestSchema,
  validateManifest,
  safeValidateManifest,
  PluginCapabilityEnum,
} from '@/lib/schemas/plugin-manifest';

// Export manifest loader utilities
export type {
  LoadedPlugin,
  LoadedPluginCapability,
  ManifestReadResult,
  PluginLoadError,
  PluginScanResult,
} from './manifest-loader';

export {
  loadPluginManifest,
  loadPluginManifestSafe,
  scanPlugins,
  loadPlugin,
  readManifestData,
  validatePluginSecurity,
  MANIFEST_FILENAME,
} from './manifest-loader';

// Export plugin registry
export type {
  PluginRegistryState,
} from './registry';

export {
  pluginRegistry,
  getAllPlugins,
  getEnabledPlugins,
  getPlugin,
  getPluginsByCapability,
  getEnabledPluginsByCapability,
  hasPlugin,
  getPluginStats,
} from './registry';

// Export route loader utilities
export type {
  PluginRouteInfo,
  PluginRouteRegistry,
} from './route-loader';

export {
  pluginRouteRegistry,
  getPluginRoutes,
  findPluginRoute,
  registerPluginRoutes,
  unregisterPluginRoutes,
  refreshPluginRoutes,
  getPluginRouteRegistry,
} from './route-loader';

// Export provider plugin interfaces (the contract, from @quilltap/plugin-sdk)
export type {
  ProviderPlugin,
  ProviderMetadata,
  AttachmentSupport,
  ProviderConfigRequirements,
  ModelInfo,
  ProviderPluginExport,
} from '@quilltap/plugin-sdk';

export type { ProviderCapabilities } from './provider-registry';

// Export provider registry
export {
  providerRegistry,
  registerProvider,
  getProvider,
  getAllProviders,
  hasProvider,
  createLLMProvider,
  createImageProvider,
  getProviderMetadata,
  getAllProviderMetadata,
  getProviderNames,
  getAttachmentSupport,
  getConfigRequirements,
  getProvidersByCapability,
  supportsCapability,
  getProvidersWithAttachmentSupport,
  initializeProviderRegistry,
} from './provider-registry';

// Export provider validation utilities
export type {
  ProviderConfigValidation,
  ProviderConnectionTestResult,
} from './provider-validation';

export {
  validateProviderConfig,
  requiresBaseUrl,
  requiresApiKey,
  acceptsApiKey,
  acceptsSamplingParameters,
  getDefaultBaseUrl,
  testProviderConnection,
  getEmbeddingProviders,
  getEmbeddingModels,
  getAllEmbeddingModels,
} from './provider-validation';
