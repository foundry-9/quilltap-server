# Changelog

All notable changes to @quilltap/plugin-utils will be documented in this file.

## [3.1.0] - 2026-12-05

### Added

- `openWithFirstByteTimeout(budgetMs, open, controller?)`: bounds how long a `fetch`-based request may take to start answering, clearing the timer once `open` settles so a streamed body reads unbounded.
- `resolveProfileTimeoutMs(params, defaultMs?)`: a connection profile's `request_timeout_seconds` option in milliseconds, falling back to `DEFAULT_REQUEST_TIMEOUT_MS`.
- `assertFiniteEmbedding(embedding, providerName)`: refuses an embedding answer that is missing, empty or holds a NaN or an Infinity.

These replace copies kept in the llama.cpp, Ollama and OpenRouter plugins. All three are exported from the package root and from `@quilltap/plugin-utils/providers`.

## [3.0.2] - 2026-12-03

### Changed

- `OpenAICompatibleProvider.supportsWebSearch` is typed `boolean` instead of the literal `false`, so a subclass whose endpoint offers web search can override it with `true`. The default is still `false`.

## [3.0.1] - 2026-11-30

No change in behavior and no change to this package's exports.

### Changed

- The host contract is read from `@quilltap/plugin-types` instead of being declared here. `createPluginLogger`, `hasCoreLogger`, `getQuilltapVersion` and `getQuilltapUserAgent` now go through `readHostServices()`; the names of the two `globalThis` keys and the `PluginLoggerWithChild` type are no longer written out in this package. The keys themselves are unchanged, so a plugin built with this version works under an older host and the reverse.
- `PluginLoggerWithChild` is defined in `@quilltap/plugin-types` and re-exported from here, so existing imports keep working.
- `@quilltap/plugin-types` dependency raised to `^2.14.0`, the first version with `readHostServices` and `provideHostServices`. This package now calls them.
- The ambient `declare global { var __quilltap_logger_factory }` declaration is gone from the published types. Nothing in the documented API referred to it.

### Deprecated

- `__injectCoreLoggerFactory`, `__clearCoreLoggerFactory`, `__injectQuilltapVersion` and `__clearQuilltapVersion`. They were the host's side of the contract and still work; the host now uses `provideHostServices` / `withdrawHostServices` from `@quilltap/plugin-types`.

## [3.0.0] - 2026-11-30

### Changed

- **Breaking:** `OpenAICompatibleProvider` and `OpenAICompatibleProviderConfig` are no longer exported from the package root or from `@quilltap/plugin-utils/providers`. Import them from the new entry point `@quilltap/plugin-utils/openai-compatible`. Nothing else about the class changed.

  ```typescript
  // before
  import { OpenAICompatibleProvider } from '@quilltap/plugin-utils';
  // after
  import { OpenAICompatibleProvider } from '@quilltap/plugin-utils/openai-compatible';
  ```

  The class is the only code in the package that imports a third-party SDK (`openai`). Because the root and `/providers` re-exported it, and a bundler keeps an import whose package is not marked side-effect free, any plugin that imported anything from those two entries — the logger, `getQuilltapUserAgent`, a request-budget helper — bundled the whole OpenAI SDK, about 970 KB, whether or not it used it. With the class in its own entry, the same imports bundle to a few kilobytes.

- The root entry, `/tools`, `/logging`, `/providers`, `/system-prompts` and `/host-rewrite` now import nothing but `@quilltap/plugin-types` and Node built-ins. The `openai` peer dependency is needed only by `/openai-compatible`.

## [2.7.10] - 2026-11-30

Dependency update only; no code changes.

### Changed

- `@quilltap/plugin-types` dependency raised to `^2.13.1`.

## [2.7.9] - 2026-11-26

Dependency update only; no code changes.

### Changed

- Dev dependency `openai` raised to `^7.65.0`.

## [2.7.8] - 2026-11-22

Dependency update only; no code changes.

### Changed

- `@quilltap/plugin-types` dependency raised to `^2.13.0`.
- Dev dependency `openai` raised to `^7.62.0`.

## [2.7.7] - 2026-11-19

Dependency update only; no code changes.

### Changed

- `@quilltap/plugin-types` dependency raised to `^2.12.0`.
- Dev dependency `openai` raised to `^7.60.0`.

## [2.7.6] - 2026-11-14

Dependency update only; no code changes.

### Changed

- `@quilltap/plugin-types` dependency raised to `^2.11.0`.
- Dev dependency `openai` raised to `^7.57.0`.

## [2.7.5] - 2026-11-09

Dependency update only; no code changes.

### Changed

- Dev dependency `openai` raised to `^7.54.0`.

## [2.7.4] - 2026-11-03

Dependency update only; no code changes.

### Changed

- `@quilltap/plugin-types` dependency raised to `^2.10.0`.
- Dev dependency `openai` raised to `^7.47.0`.

## [2.7.3] - 2026-10-29

Dependency update only; no code changes.

### Changed

- `@quilltap/plugin-types` dependency raised to `^2.9.1`.
- Dev dependency `openai` raised to `^7.45.1`.

## [2.7.2] - 2026-10-29

Build toolchain update only; no code changes.

### Changed

- Built with TypeScript 6 (`^6.0.3`) and tsup 9 (`^9.0.0`).

## [2.7.1] - 2026-10-13

Version-only republish of 2.7.0 (no code changes): 2.7.0 had not appeared on the registry yet when the plugins needed it.

## [2.7.0] - 2026-10-13

### Fixed

- `OpenAICompatibleProvider` now reports `usage.promptTokens` / `usage.totalTokens` with prompt-cache hits excluded, matching every other Quilltap provider. Endpoints fold cached input into `prompt_tokens` and report it as `prompt_tokens_details.cached_tokens`; that count is now subtracted (floored at 0) and surfaced as `cacheUsage` (`cacheReadInputTokens`, `cachedTokens`). The final stream chunk also carries the endpoint's own `usage` block as `rawProviderUsage`. Endpoints that report no cached tokens are unchanged. Previously, cache hits on any plugin built on the base class counted against Quilltap's autonomous-room token budgets.

### Added

- `protected normalizeUsage(usage)` — the one place both `sendMessage` and `streamMessage` map a Chat Completions `usage` block. Subclasses that keep the base send/stream loops can override it for an endpoint that reports cache hits in a different field.

## [2.6.0] - 2026-08-27

### Removed

- **Breaking (behavioral):** `rewriteLocalhostUrl` / `isVMEnvironment` no longer detect Lima or WSL2, and the gateway resolution no longer falls back to `/proc/net/route` or `/etc/hosts`. Quilltap has dropped its managed Lima (macOS) and WSL2 (Windows) VM modes; the supported sandbox is Docker, plus any virtual machine a user builds and manages themselves. Both of the removed fallbacks existed only to serve Lima: the `/proc/net/route` default gateway is the Docker bridge interface, which does *not* reach services on the host's loopback, and `/etc/hosts` can only report a `host.docker.internal` that strategy 2 already assumes.

### Changed

- `isVMEnvironment()` is now `isDockerEnvironment() || !!process.env.QUILLTAP_HOST_IP`. A hand-rolled VM cannot be auto-detected, so `QUILLTAP_HOST_IP` is what opts one in — it both enables rewriting and supplies the gateway address. Docker behavior is unchanged: `QUILLTAP_HOST_IP` first, else `host.docker.internal`.

## [2.5.0] - 2026-08-26

### Added

- `OpenAICompatibleProvider` gained a `protected buildRequestBody(params, stream)` — the one Chat Completions body build both `sendMessage` and `streamMessage` now call, replacing two byte-identical copies of the message mapping and body literal. Behavior-preserving: the streaming keys (`stream`, `stream_options`) keep their historical position between `stop` and `user`, so the serialized body is unchanged. Subclasses that keep the base send/stream loops get a single override point for reshaping the body.

## [2.4.0] - 2026-08-19

### Added

- `collapseLeadingSystemMessages(messages)` — folds a run of consecutive leading `system` messages into one, joining the contents with a blank line. Arrays with fewer than two leading system messages come back untouched (same reference).
- `OpenAICompatibleProvider` gained `acceptsRepeatedSystemMessages` (default `true`, so every existing subclass is byte-identical on the wire) and applies it through `applySystemMessagePolicy` in both the streaming and non-streaming body builds. A subclass pointing at a local runtime sets it `false`: the model's own chat template is what runs there, and the Qwen family — plus several Llama- and Gemma-derived templates — `raise_exception` on any system message after index 0, rejecting the whole request. Quilltap emits up to three leading system blocks so its cache breakpoints survive, so every non-opening turn against such a model failed outright. (Quilltap bug 82.)

## [2.3.0] - 2026-08-15

### Added

- `applyProfileParameters(body, params, allowlist, normalize?)` — the one mechanism providers use to forward a connection profile's free-form `parameters` blob onto a request body. Allow-listed (never spread, so `model` / `messages` / `stream` / `tools` stay unreachable from a profile); `undefined`, `null` and the empty string omit the key. Exported as a free function rather than a base-class method because only one plugin extends `OpenAICompatibleProvider` — Z.AI, OpenRouter and Ollama implement their providers directly and reach it by composition.
- `OpenAICompatibleProvider` gained `profileParamAllowlist` (empty by default, so every existing subclass is byte-identical on the wire until it opts in) and an overridable `normalizeProfileParam`, applied in both the streaming and non-streaming body builds.
- `OpenAICompatibleProvider` now sends `tools` / `tool_choice` when the caller supplies tools, and parses `tool_calls` back — from `choice.message.tool_calls` on the non-streaming path, and by accumulating index-keyed `delta.tool_calls` fragments while streaming. Previously it could never call a tool.

## [2.2.19] - 2026-08-03

### Fixed

- `PLUGIN_UTILS_VERSION` no longer drifts from the published version. The constant was a hand-written literal and had been stale since 2.2.1 while the package shipped 2.2.18, so any consumer using it for a runtime compatibility check got a wrong answer. It is now generated into `src/version.generated.ts` from the `version` field in package.json by `scripts/generate-version.mjs`, which runs from `prebuild` and `pretypecheck` — bumping package.json is the only step. Both the runtime value and the literal type in `dist/index.d.ts` follow automatically.

## [2.2.0] - 2026-04-09

### Removed

- **Breaking:** Removed roleplay template utilities from main exports — `createRoleplayTemplatePlugin`, `createSingleTemplatePlugin`, `validateTemplateConfig`, `validateRoleplayTemplatePlugin` are no longer exported
- Removed `./roleplay-templates` export path from package.json
- Roleplay templates are now native first-class entities in Quilltap v4.2.0, no plugin needed
- Updated `@quilltap/plugin-types` dependency to `^2.2.0`

## [1.4.0] - 2026-02-25

### Added

- **Host URL Rewriting Utilities**
  - `isVMEnvironment()` - Check if running in a VM/container environment (Docker, Lima, WSL2)
  - `resolveHostGateway()` - Resolve the host gateway address with multi-strategy fallback
  - `rewriteLocalhostUrl()` - Transparently rewrite localhost URLs to point at the host gateway
  - Self-contained environment detection (no dependency on Quilltap core `lib/paths`)
  - Uses `createPluginLogger` for consistent logging within the plugin ecosystem
  - New export path: `@quilltap/plugin-utils/host-rewrite`

## [1.3.0] - 2026-01-30

### Added

- **Built-in Tool Names for Collision Detection**
  - Added `BUILTIN_TOOL_NAMES` constant with names of Quilltap's built-in tools
  - Added `getBuiltinToolNames()` function for dynamic access to the set
  - Enables plugins (like MCP connectors) to avoid shadowing built-in functionality
  - Built-in tools: `generate_image`, `search_memories`, `search_web`, `project_info`, `file_management`, `request_full_context`

## [1.2.5] - 2026-01-25

### Fixed

- **Environment Variable Typo**
  - Fixed spelling of environment variable from QUIL-T-T-AP to QUIL-L-T-AP (correct: `QUILLTAP_LOG_LEVEL`)
- **Unused Variable Cleanup**
  - Removed unused `finalFinishReason` variable in OpenAI-compatible provider streaming
  - Removed unused `enableLogging` functionality in roleplay template builder (option retained in API for future use)

## [1.2.4] - 2026-01-21

### Fixed

- **Graceful Handling of Incomplete Tool Call Arguments During Streaming**
  - `parseOpenAIToolCalls()` now checks if JSON arguments look complete before parsing
  - Skips tool calls with incomplete JSON (common during streaming) instead of throwing errors
  - Eliminates noisy "Unterminated string in JSON" errors during streaming tool calls
  - Tool calls are correctly parsed when the final complete response is received

## [1.2.2] - 2026-01-09

### Fixed

- **Tool Call Parsing for Streaming Responses**
  - `parseOpenAIToolCalls()` now checks `choices[0].delta.toolCalls` for streaming responses (OpenRouter SDK uses this structure)
  - Added support for camelCase `toolCalls` in addition to snake_case `tool_calls` (SDK format varies)
  - `detectToolCallFormat()` updated to detect tool calls in delta for streaming responses
  - Fixes tool calls not being detected when using OpenRouter with streaming enabled

## [1.2.0] - 2025-12-31

### Added

- **Roleplay Template Plugin Utilities**
  - `createRoleplayTemplatePlugin()` - Create roleplay template plugins with full control
  - `createSingleTemplatePlugin()` - Simplified helper for single-template plugins
  - `validateTemplateConfig()` - Validate individual template configurations
  - `validateRoleplayTemplatePlugin()` - Validate complete roleplay template plugins
  - `CreateRoleplayTemplatePluginOptions` - Options interface for full control
  - `CreateSingleTemplatePluginOptions` - Simplified options for single templates

- **New Export Path**
  - `@quilltap/plugin-utils/roleplay-templates` - Direct import path for roleplay template utilities

## [1.1.0] - 2025-12-30

### Added

- **OpenAI-Compatible Provider Base Class**
  - `OpenAICompatibleProvider` - Reusable base class for OpenAI-compatible LLM providers
  - `OpenAICompatibleProviderConfig` - Configuration interface for customizing providers
  - Supports streaming and non-streaming chat completions
  - Configurable API key requirements (`requireApiKey` option)
  - Customizable provider name for logging (`providerName` option)
  - Customizable attachment error messages (`attachmentErrorMessage` option)
  - Includes API key validation and model listing
  - Uses the plugin logger bridge for consistent logging
  - Peer dependency on `openai` package (optional, only needed if using this provider)

- **New Export Path**
  - `@quilltap/plugin-utils/providers` - Direct import path for provider base classes

## [1.0.0] - 2025-12-30

### Added

- Initial release of @quilltap/plugin-utils
- **Tool Parsing Utilities**
  - `parseToolCalls()` - Parse tool calls with auto-detection or explicit format
  - `parseOpenAIToolCalls()` - Parse OpenAI/Grok format tool calls
  - `parseAnthropicToolCalls()` - Parse Anthropic format tool calls
  - `parseGoogleToolCalls()` - Parse Google Gemini format tool calls
  - `detectToolCallFormat()` - Detect the format of a response
  - `hasToolCalls()` - Quick check if a response contains tool calls

- **Tool Conversion Utilities**
  - `convertToAnthropicFormat()` - Convert universal tool to Anthropic format
  - `convertToGoogleFormat()` - Convert universal tool to Google format
  - `convertFromAnthropicFormat()` - Convert Anthropic tool to universal format
  - `convertFromGoogleFormat()` - Convert Google tool to universal format
  - `convertToolTo()` - Convert a tool to any supported format
  - `convertToolsTo()` - Convert multiple tools to any format
  - `applyDescriptionLimit()` - Truncate tool description if too long

- **Logger Bridge**
  - `createPluginLogger()` - Create a logger that bridges to Quilltap core
  - `hasCoreLogger()` - Check if running inside Quilltap
  - `getLogLevelFromEnv()` - Get log level from environment variables
  - Support for child loggers with context inheritance
  - Automatic fallback to console logging when running standalone
