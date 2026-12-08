/**
 * @quilltap/plugin-sdk — the plugin contract.
 *
 * Everything a plugin and the Quilltap host agree on: the plugin interfaces,
 * the provider, LLM-message and tool types, the manifest schema, the contract
 * version and its stamps, the modules the host lends, which export each
 * capability is read from, the error codes and the host services. The host
 * imports this entry and no other. It holds no React, no Tailwind and no Node
 * built-ins.
 *
 * Runtime helpers are in `@quilltap/plugin-sdk/runtime`, the OpenAI-compatible
 * base class in `@quilltap/plugin-sdk/openai-compatible`, and the test host in
 * `@quilltap/plugin-sdk/testing`.
 *
 * @packageDocumentation
 * @module @quilltap/plugin-sdk
 */

// ============================================================================
// Provider shapes: text, image, embedding
// ============================================================================

export type {
  LLMMessage,
  JSONSchemaDefinition,
  ResponseFormat,
  LLMParams,
  LLMResponse,
  StreamChunk,
  TextProvider,
} from './contract/providers/text';

export type {
  ImageOrientation,
  ImageGenParams,
  ImageLoraSpec,
  GeneratedImage,
  ImageGenResponse,
  ImageProvider,
} from './contract/providers/image';

export type {
  EmbeddingResult,
  EmbeddingOptions,
  EmbeddingProvider,
  LocalEmbeddingProviderState,
  LocalEmbeddingProvider,
} from './contract/providers/embedding';

export { isLocalEmbeddingProvider } from './contract/providers/embedding';

export type {
  FileAttachment,
  TokenUsage,
  CacheUsage,
  AttachmentResults,
  ModelWarningLevel,
  ModelWarning,
  ModelMetadata,
} from './contract/providers/common';

// ============================================================================
// Tool definitions and calls
// ============================================================================

export type {
  OpenAIToolDefinition,
  UniversalTool,
  AnthropicToolDefinition,
  GoogleToolDefinition,
  ToolCall,
  ToolCallRequest,
  ToolResult,
  ToolFormatOptions,
} from './contract/llm/tools';

// ============================================================================
// Plugin interfaces
// ============================================================================

export type {
  ProviderPlugin,
  ProviderPluginExport,
  TextProviderPart,
  TextProviderCapabilities,
  TextProviderToolHooks,
  ImageProviderPart,
  EmbeddingProviderPart,
  ProviderMetadata,
  ProviderConfigRequirements,
  AttachmentSupport,
  ModelInfo,
  ThinkingTurnRule,
  EmbeddingModelInfo,
  ImageGenerationModelInfo,
  ImageStyleInfo,
  ImageLoraSupport,
  ImageProviderConstraints,
  OrientationStrategy,
  OrientationMapping,
  ImageOrientationSupport,
  PluginIconData,
  MessageFormatSupport,
  CheapModelConfig,
  ToolFormatType,
} from './contract/plugins/provider';

export type {
  ProviderOptionFieldType,
  ProviderOptionEnumValue,
  ProviderOptionDirective,
  ProviderOptionShowIf,
  ProviderOptionField,
  ProviderOptionGroup,
  ProviderOptionsSchema,
  ProviderOptionsSchemaContext,
} from './contract/plugins/provider-options';

export type {
  ManagedModelStatus,
  ManagedModel,
  ModelServerState,
  ProviderModelManager,
} from './contract/plugins/model-management';

export type {
  ToolMetadata,
  ToolHierarchyInfo,
  ToolEffect,
  ToolCallEffect,
  ToolExecutionContext,
  ToolExecutionResult,
  ToolPlugin,
  ToolPluginExport,
} from './contract/plugins/tool';

export type {
  SearchProviderMetadata,
  SearchProviderConfigRequirements,
  SearchResult,
  SearchOutput,
  SearchProviderPlugin,
  SearchProviderPluginExport,
} from './contract/plugins/search-provider';

export type {
  ModerationProviderMetadata,
  ModerationProviderConfigRequirements,
  ModerationCategoryResult,
  ModerationResult,
  ModerationProviderPlugin,
  ModerationProviderPluginExport,
} from './contract/plugins/moderation-provider';

export type {
  SystemPromptData,
  SystemPromptMetadata,
  SystemPromptPlugin,
  SystemPromptPluginExport,
} from './contract/plugins/system-prompt';

export type {
  CharacterPluginDataEntry,
  CharacterPluginDataMap,
} from './contract/character-plugin-data';

// ============================================================================
// The manifest
// ============================================================================

export {
  PluginCapabilityEnum,
  PluginAuthorSchema,
  APIRouteSchema,
  PermissionsSchema,
  ConfigSchemaSchema,
  ProviderConfigSchema,
  ToolConfigSchema,
  SearchProviderConfigSchema,
  ModerationProviderConfigSchema,
  SystemPromptConfigSchema,
  PluginManifestSchema,
  validateManifest,
  safeValidateManifest,
} from './contract/manifest';

export type {
  PluginCapability,
  PluginAuthor,
  APIRoute,
  Permissions,
  ConfigSchema,
  ProviderConfig,
  ToolConfig,
  SearchProviderConfig,
  ModerationProviderConfig,
  SystemPromptConfig,
  PluginManifest,
  PluginManifestInput,
} from './contract/manifest';

// ============================================================================
// The contract version and the stamps
// ============================================================================

export {
  CONTRACT_VERSION,
  SDK_VERSION,
  stampManifest,
  stampPackageJson,
  assessContract,
} from './contract/version';

export type {
  ContractStamp,
  ContractStampSource,
  ContractRefusalCode,
  ContractAssessment,
} from './contract/version';

// ============================================================================
// What the host lends, and which export each capability reads
// ============================================================================

export { HOST_PROVIDED_MODULES, isHostProvidedModule } from './contract/host-provided';
export type { HostProvidedModule } from './contract/host-provided';

export { CAPABILITY_EXPORTS, checkExportShape, readModuleExport } from './contract/capabilities';
export type { ExportShapeCheck } from './contract/capabilities';

// ============================================================================
// Error codes
// ============================================================================

export { PLUGIN_ERROR_CODES } from './contract/errors';
export type { PluginErrorCode } from './contract/errors';

// ============================================================================
// Logging types and host services
// ============================================================================

export type { LogLevel, LogContext, PluginLogger } from './contract/logger';

export type {
  PluginLoggerWithChild,
  PluginLoggerFactory,
  ReservedToolNameCheck,
  HostFetch,
  HostFetchOptions,
  HostFetchResponse,
  HostFetchErrorCode,
  QuilltapHostServices,
} from './contract/host-services';

export {
  provideHostServices,
  withdrawHostServices,
  readHostServices,
} from './contract/host-services';
