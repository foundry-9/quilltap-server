/**
 * @quilltap/plugin-utils
 *
 * Utility functions for Quilltap plugin development.
 *
 * This package provides runtime utilities that complement the type definitions
 * in @quilltap/plugin-types. It includes:
 *
 * - **Tool Parsing**: Parse tool calls from any LLM provider's response format
 * - **Tool Conversion**: Convert between OpenAI, Anthropic, and Google tool formats
 * - **Logger Bridge**: Logging that integrates with Quilltap's core or runs standalone
 *
 * This entry imports no third-party package. The one SDK-backed export, the
 * OpenAI-compatible provider base class, is a separate entry point:
 * `@quilltap/plugin-utils/openai-compatible`.
 *
 * @packageDocumentation
 * @module @quilltap/plugin-utils
 */

// ============================================================================
// Tool Utilities
// ============================================================================

export {
  // Parsers
  parseToolCalls,
  parseOpenAIToolCalls,
  parseAnthropicToolCalls,
  parseGoogleToolCalls,
  detectToolCallFormat,
  hasToolCalls,

  // Converters
  convertToAnthropicFormat,
  convertToGoogleFormat,
  convertFromAnthropicFormat,
  convertFromGoogleFormat,
  convertToolTo,
  convertToolsTo,
  applyDescriptionLimit,
  // Backward-compatible aliases
  convertOpenAIToAnthropicFormat,
  convertOpenAIToGoogleFormat,
} from './tools';

export type {
  // Tool types (re-exported from plugin-types)
  OpenAIToolDefinition,
  UniversalTool,
  AnthropicToolDefinition,
  GoogleToolDefinition,
  ToolCall,
  ToolCallRequest,
  ToolResult,
  ToolFormatOptions,

  // Utility types
  ToolCallFormat,
  ToolConvertTarget,
} from './tools';

// ============================================================================
// Logging Utilities
// ============================================================================

export {
  // Plugin logger factory
  createPluginLogger,
  hasCoreLogger,
  getLogLevelFromEnv,

  // Re-exported from plugin-types
  createConsoleLogger,
  createNoopLogger,

  // Internal APIs for Quilltap core
  __injectCoreLoggerFactory,
  __clearCoreLoggerFactory,
} from './logging';

export type {
  // Logger types
  PluginLoggerWithChild,
  PluginLogger,
  LogContext,
  LogLevel,
} from './logging';

// ============================================================================
// Provider Helpers
// ============================================================================
//
// `OpenAICompatibleProvider` is NOT exported here. It imports the OpenAI SDK,
// and anything this entry re-exports is bundled into every plugin that imports
// from the package root. Import it from `@quilltap/plugin-utils/openai-compatible`.

export {
  applyProfileParameters,
  collapseLeadingSystemMessages,
  DEFAULT_REQUEST_TIMEOUT_MS,
  resolveRequestTimeoutMs,
  buildSdkRequestOptions,
  buildSdkClientOptions,
  buildRequestAbortSignal,
  openWithFirstByteTimeout,
  resolveProfileTimeoutMs,
  assertFiniteEmbedding,
} from './providers';

export type {
  ProfileParamNormalizer,
} from './providers';

// ============================================================================
// System Prompt Utilities
// ============================================================================

export {
  // Builder functions
  createSystemPromptPlugin,

  // Validation utilities
  validateSystemPromptPlugin,
} from './system-prompts';

export type {
  // Builder option types
  CreateSystemPromptPluginOptions,
} from './system-prompts';

// ============================================================================
// Built-in Tool Names
// ============================================================================

export {
  BUILTIN_TOOL_NAMES,
  getBuiltinToolNames,
} from './builtin-tools';

// ============================================================================
// Host URL Rewriting
// ============================================================================

export {
  isVMEnvironment,
  resolveHostGateway,
  rewriteLocalhostUrl,
} from './host-rewrite';

// ============================================================================
// Quilltap App Version
// ============================================================================

export {
  // Version injection (for Quilltap core)
  __injectQuilltapVersion,
  __clearQuilltapVersion,

  // Version accessors (for plugins)
  getQuilltapVersion,
  getQuilltapUserAgent,
} from './version';

// ============================================================================
// Character Plugin Data Types (re-exported from plugin-types)
// ============================================================================

export type {
  CharacterPluginDataEntry,
  CharacterPluginDataMap,
} from '@quilltap/plugin-types';

// ============================================================================
// Package Version
// ============================================================================

// Generated from package.json by scripts/generate-version.mjs — never edit the
// literal by hand, or it drifts from the version actually published.
export { PLUGIN_UTILS_VERSION } from './version.generated';
