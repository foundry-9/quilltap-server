/**
 * @quilltap/plugin-sdk/runtime — the helpers a plugin calls at run time.
 *
 * Logging into the host's log, the application version, the reserved
 * tool-name check, the host's guarded fetch (`hostFetch`), request budgets, the call-budget table and the transport
 * helpers, the provider plugin kit (`defineProvider`, `normalizeCacheUsage`, the OpenAI-style embedding client,
 * `downloadImage`, `toModerationRejection`, `decodeBase64Text`), the Server-Sent Events reader, the web-search provider skeleton, tool-call parsers and
 * converters, the text-tool parsers, the system-prompt plugin builder, the
 * localhost rewrite for containers, and the errors the host classifies by
 * code.
 *
 * The host lends this entry to every plugin it loads: mark it external when
 * bundling (it is one of the contract's `HOST_PROVIDED_MODULES`). It imports
 * the contract by its package name only, and no third-party package.
 *
 * @packageDocumentation
 * @module @quilltap/plugin-sdk/runtime
 */

export { SDK_RUNTIME_MARKER } from './marker';

// ============================================================================
// Logging and the application version
// ============================================================================

export { createPluginLogger, hasCoreLogger, getLogLevelFromEnv } from './logging/plugin-logger';
export { createConsoleLogger, createNoopLogger } from './logging/console';
export { getQuilltapVersion, getQuilltapUserAgent } from './version';
export { isReservedToolName } from './reserved-names';
export { hostFetch } from './host-fetch';

// ============================================================================
// Request budgets, transport and provider helpers
// ============================================================================

export {
  DEFAULT_REQUEST_TIMEOUT_MS,
  resolveRequestTimeoutMs,
  buildSdkRequestOptions,
  buildSdkClientOptions,
  buildRequestAbortSignal,
} from './providers/request-budget';

export {
  CALL_BUDGETS_MS,
  callBudgetMs,
  callSignal,
  sdkCallOptions,
  type CallKind,
} from './providers/call-budget';

export {
  openWithFirstByteTimeout,
  resolveProfileTimeoutMs,
  assertFiniteEmbedding,
} from './providers/transport';

export { applyProfileParameters, type ProfileParamNormalizer } from './providers/profile-parameters';
export {
  normalizeCacheUsage,
  type CacheUsageCounts,
  type NormalizedCacheUsage,
} from './providers/cache-usage';
export {
  createOpenAIStyleEmbeddingProvider,
  type EmbeddingModelListing,
  type OpenAIStyleEmbeddingConfig,
} from './providers/embedding-client';
export {
  downloadImage,
  type DownloadImageOptions,
  type DownloadedImage,
} from './providers/download-image';
export { toModerationRejection, type ModerationRejectionRule } from './providers/moderation-rejection';
export { decodeBase64Text } from './providers/base64-text';
export {
  readServerSentEvents,
  SSE_INCOMPLETE_EVENT,
  type ServerSentEvent,
} from './providers/server-sent-events';
export {
  defineProvider,
  type ProviderSpec,
  type ProviderTextSpec,
  type ProviderToolsSpec,
  type TextToolMarkers,
} from './providers/define-provider';
export { collapseLeadingSystemMessages } from './providers/system-messages';

// ============================================================================
// Tool calls
// ============================================================================

export {
  parseToolCalls,
  parseOpenAIToolCalls,
  parseAnthropicToolCalls,
  parseGoogleToolCalls,
  detectToolCallFormat,
  hasToolCalls,
  type ToolCallFormat,
} from './tools/parsers';

export {
  convertToAnthropicFormat,
  convertToGoogleFormat,
  convertFromAnthropicFormat,
  convertFromGoogleFormat,
  convertToolTo,
  convertToolsTo,
  applyDescriptionLimit,
  type ToolConvertTarget,
} from './tools/converters';

export {
  parseAllXMLFormats,
  parseAllXMLAsToolCalls,
  hasAnyXMLToolMarkers,
  stripAllXMLToolMarkers,
  parseFunctionCallsFormat,
  parseToolCallFormat,
  parseFunctionCallFormat,
  parseToolUseFormat,
  parseInvokeFormat,
  hasFunctionCallsMarkers,
  hasToolCallMarkers,
  hasFunctionCallMarkers,
  hasToolUseMarkers,
  hasInvokeMarkers,
  stripFunctionCallsMarkers,
  stripToolCallMarkers,
  stripFunctionCallMarkers,
  stripToolUseMarkers,
  stripInvokeMarkers,
  normalizeToolName,
  convertToToolCallRequest as convertTextToolToRequest,
  type ParsedTextTool,
} from './tools/text-parsers';

// ============================================================================
// System prompt plugins
// ============================================================================

export {
  createSystemPromptPlugin,
  validateSystemPromptPlugin,
  type CreateSystemPromptPluginOptions,
} from './system-prompts/builder';

// ============================================================================
// Web search providers
// ============================================================================

export {
  defineSearchProvider,
  formatSearchResults,
  type SearchProviderSpec,
  type SearchRequest,
} from './search/define-search-provider';

// ============================================================================
// Host URL rewriting
// ============================================================================

export { isVMEnvironment, resolveHostGateway, rewriteLocalhostUrl } from './host-rewrite';

// ============================================================================
// Errors the host classifies by code
// ============================================================================

export {
  ModerationRejectionError,
  pluginError,
  errorCodeForStatus,
  retryAfterMsFrom,
  type PluginCodedError,
  type PluginErrorOptions,
  type RetryAfterHeaders,
} from './errors';
