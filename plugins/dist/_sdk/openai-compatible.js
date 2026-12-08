// GENERATED FILE — DO NOT EDIT BY HAND.
// The host's copy of @quilltap/plugin-sdk/openai-compatible, lent to every plugin Quilltap loads,
// bundled from packages/plugin-sdk/src/openai-compatible.ts by scripts/build-plugin-sdk-host-copy.mjs.
// Regenerate with `npm run build:plugin-sdk-host-copy`.
"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// packages/plugin-sdk/src/openai-compatible.ts
var openai_compatible_exports = {};
__export(openai_compatible_exports, {
  OpenAICompatibleProvider: () => OpenAICompatibleProvider
});
module.exports = __toCommonJS(openai_compatible_exports);
var import_openai = __toESM(require("openai"));
var import_runtime = require("@quilltap/plugin-sdk/runtime");
var DEFAULT_MAX_RETRIES = 2;
var OpenAICompatibleProvider = class {
  /**
   * Creates a new OpenAI-compatible provider instance.
   *
   * @param config - Configuration object or base URL string (for backward compatibility)
   */
  constructor(config) {
    /** File attachments are not supported by default */
    this.supportsFileAttachments = false;
    /** No MIME types are supported for attachments */
    this.supportedMimeTypes = [];
    /** Web search is not supported; a subclass whose endpoint offers it may override */
    this.supportsWebSearch = false;
    /**
     * Whether the endpoint tolerates more than one leading `system` message.
     *
     * True for every hosted service — and so the default, which keeps the
     * outbound bytes of OpenRouter, Z.AI and every other subclass exactly as they
     * were. A subclass that points at a local runtime applying the *model's* chat
     * template sets this false: several template families reject a system message
     * anywhere but index 0, and Quilltap's context builder deliberately emits up
     * to three of them so its cache breakpoints survive. See Bug 82 and
     * {@link collapseLeadingSystemMessages}.
     */
    this.acceptsRepeatedSystemMessages = true;
    /**
     * Profile-parameter keys this provider forwards from
     * `LLMParams.profileParameters` onto the request body.
     *
     * **Empty by default**, so a subclass that declares nothing sends exactly the
     * bytes it sent before this mechanism existed. Subclasses opt in by
     * overriding with their own allow-list; `model`, `messages`, `stream`,
     * `stream_options` and `tools` must never appear in one.
     */
    this.profileParamAllowlist = [];
    if (typeof config === "string") {
      this.baseUrl = config;
      this.providerName = "OpenAICompatible";
      this.requireApiKey = false;
      this.attachmentErrorMessage = "OpenAI-compatible provider file attachment support varies by implementation (not yet implemented)";
      this.requestTimeoutMs = import_runtime.DEFAULT_REQUEST_TIMEOUT_MS;
      this.maxRetries = DEFAULT_MAX_RETRIES;
    } else {
      this.baseUrl = config.baseUrl;
      this.providerName = config.providerName ?? "OpenAICompatible";
      this.requireApiKey = config.requireApiKey ?? false;
      this.attachmentErrorMessage = config.attachmentErrorMessage ?? "OpenAI-compatible provider file attachment support varies by implementation (not yet implemented)";
      this.requestTimeoutMs = config.requestTimeoutMs ?? import_runtime.DEFAULT_REQUEST_TIMEOUT_MS;
      this.maxRetries = config.maxRetries ?? DEFAULT_MAX_RETRIES;
    }
    this.logger = (0, import_runtime.createPluginLogger)(`${this.providerName}Provider`);
  }
  /**
   * Apply {@link acceptsRepeatedSystemMessages} to a mapped wire-message array.
   * Called by both body builds so the streaming and non-streaming shapes cannot
   * drift apart.
   */
  applySystemMessagePolicy(messages) {
    return this.acceptsRepeatedSystemMessages ? messages : (0, import_runtime.collapseLeadingSystemMessages)(messages);
  }
  /**
   * Collects attachment failures for messages with attachments.
   * Since attachments are not supported, all attachments are marked as failed.
   *
   * @param params - LLM parameters containing messages
   * @returns Object with empty sent array and failed attachments
   */
  collectAttachmentFailures(params) {
    const failed = [];
    for (const msg of params.messages) {
      if (msg.attachments) {
        for (const attachment of msg.attachments) {
          failed.push({
            id: attachment.id,
            error: this.attachmentErrorMessage
          });
        }
      }
    }
    return { sent: [], failed };
  }
  /**
   * Validates that an API key is provided when required.
   * @throws Error if API key is required but not provided
   */
  validateApiKeyRequirement(apiKey) {
    if (this.requireApiKey && !apiKey) {
      throw new Error(`${this.providerName} provider requires an API key`);
    }
  }
  /**
   * Gets the effective API key to use for requests.
   * Returns 'not-needed' for providers that don't require keys.
   */
  getEffectiveApiKey(apiKey) {
    return this.requireApiKey ? apiKey : apiKey || "not-needed";
  }
  /**
   * Creates an OpenAI client configured with the provider's base URL,
   * API key, and Quilltap User-Agent header.
   *
   * @param apiKey - API key for authentication
   * @returns Configured OpenAI client instance
   */
  createClient(apiKey) {
    return new import_openai.default({
      apiKey: this.getEffectiveApiKey(apiKey),
      baseURL: this.baseUrl,
      defaultHeaders: { "User-Agent": (0, import_runtime.getQuilltapUserAgent)() },
      timeout: this.requestTimeoutMs,
      maxRetries: this.maxRetries
    });
  }
  /**
   * Builds the per-request options for a single call.
   *
   * When the caller supplied `params.requestTimeoutMs` it is a hard ceiling:
   * the request uses that budget and does not retry, so the total time spent is
   * what the caller asked for rather than a multiple of it. Otherwise the
   * client-level defaults apply.
   *
   * Subclasses that build their own request bodies should pass the result as
   * the second argument to `client.chat.completions.create(...)`.
   *
   * @param params - LLM parameters for the request
   * @returns Request options for the OpenAI SDK, or undefined to use defaults
   */
  buildRequestOptions(params) {
    return (0, import_runtime.buildSdkRequestOptions)(params);
  }
  /**
   * Per-key hook for allow-listed profile parameters. The default forwards the
   * stored value verbatim.
   *
   * Override to reshape a value (the editor stores flat strings where some APIs
   * want objects), to gate a key on the model, or — by writing into `body` and
   * returning `undefined` — to send it under a different key entirely.
   */
  normalizeProfileParam(_key, value, _params, _body) {
    return value;
  }
  /**
   * Apply {@link profileParamAllowlist} to a request body under construction.
   * Called by both body builds so the streaming and non-streaming shapes cannot
   * drift apart.
   */
  applyProfileParams(body, params) {
    (0, import_runtime.applyProfileParameters)(
      body,
      params,
      this.profileParamAllowlist,
      (key, value, callParams, target) => this.normalizeProfileParam(key, value, callParams, target)
    );
  }
  /**
   * Normalize an OpenAI-shaped `tool_calls` array into Quilltap's `ToolCall`
   * shape, tolerating servers that hand back already-parsed argument objects
   * where the OpenAI wire format specifies a JSON string.
   */
  normalizeToolCalls(toolCalls) {
    if (!toolCalls || toolCalls.length === 0) return [];
    const out = [];
    for (const raw of toolCalls) {
      const tc = raw;
      if (!tc?.function?.name) continue;
      const args = tc.function.arguments;
      out.push({
        id: tc.id ?? "",
        type: "function",
        function: {
          name: tc.function.name,
          arguments: typeof args === "string" ? args : JSON.stringify(args ?? {})
        }
      });
    }
    return out;
  }
  /**
   * Build the Chat Completions request body — the ONE build both
   * {@link sendMessage} and {@link streamMessage} call, so the streaming and
   * non-streaming shapes cannot drift apart. Maps Quilltap messages to the
   * OpenAI wire format (tool results and assistant tool calls included),
   * applies {@link applySystemMessagePolicy}, assembles the body literal, and
   * finishes with {@link applyProfileParams}.
   *
   * Subclasses that keep the base class's send/stream loops can override this
   * to reshape the body in one place.
   *
   * @param params - LLM parameters for the request
   * @param stream - Whether the body is for a streaming request; adds
   *   `stream: true` and `stream_options: { include_usage: true }`
   */
  buildRequestBody(params, stream) {
    const mappedMessages = params.messages.filter((m) => {
      if (m.role === "tool" && !m.toolCallId) return false;
      return true;
    }).map((m) => {
      if (m.role === "tool" && m.toolCallId) {
        return {
          role: "tool",
          tool_call_id: m.toolCallId,
          content: m.content
        };
      }
      if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
        return {
          role: "assistant",
          content: m.content || null,
          tool_calls: m.toolCalls.map((tc) => ({
            id: tc.id,
            type: tc.type,
            function: tc.function
          }))
        };
      }
      return {
        role: m.role,
        content: m.content
      };
    });
    const messages = this.applySystemMessagePolicy(mappedMessages);
    const body = {
      model: params.model,
      messages,
      temperature: params.temperature ?? 0.7,
      max_tokens: params.maxTokens ?? 4096,
      top_p: params.topP ?? 1,
      stop: params.stop,
      // Spread here — not appended after the literal — so the streaming keys
      // keep their historical position between `stop` and `user` and the
      // serialized body stays byte-identical.
      ...stream ? { stream: true, stream_options: { include_usage: true } } : {},
      ...params.cacheKey ? { user: params.cacheKey } : {},
      // Tools arrive only once the runtime gate (the profile's "Allow tool
      // use") has passed, so no separate guard is needed here.
      ...params.tools && params.tools.length > 0 ? { tools: params.tools, tool_choice: params.toolChoice ?? "auto" } : {}
    };
    this.applyProfileParams(body, params);
    return body;
  }
  /**
   * Normalizes a Chat Completions `usage` block into Quilltap's shape.
   *
   * OpenAI-compatible endpoints fold prompt-cache hits into `prompt_tokens`
   * (reported separately as `prompt_tokens_details.cached_tokens`). Quilltap's
   * convention is that `promptTokens` / `totalTokens` EXCLUDE cache reads, so
   * cached input never counts against token budgets; `cacheUsage` still
   * carries the cache reads for display. Endpoints that report no
   * `cached_tokens` are unaffected.
   */
  normalizeUsage(usage) {
    const cachedTokens = usage?.prompt_tokens_details?.cached_tokens ?? 0;
    if (cachedTokens > 0) {
      this.logger.debug(`${this.providerName} usage: excluding prompt-cache hits from prompt/total`, {
        context: `${this.providerName}Provider.normalizeUsage`,
        promptTokens: usage?.prompt_tokens ?? 0,
        cachedTokens
      });
    }
    return {
      usage: {
        promptTokens: Math.max(0, (usage?.prompt_tokens ?? 0) - cachedTokens),
        completionTokens: usage?.completion_tokens ?? 0,
        totalTokens: Math.max(0, (usage?.total_tokens ?? 0) - cachedTokens)
      },
      ...cachedTokens > 0 ? { cacheUsage: { cacheReadInputTokens: cachedTokens, cachedTokens } } : {}
    };
  }
  /**
   * Sends a message and returns the complete response.
   *
   * @param params - LLM parameters including messages, model, and settings
   * @param apiKey - API key for authentication
   * @returns Complete LLM response with content and usage statistics
   */
  async sendMessage(params, apiKey) {
    this.validateApiKeyRequirement(apiKey);
    const attachmentResults = this.collectAttachmentFailures(params);
    const client = this.createClient(apiKey);
    const body = this.buildRequestBody(params, false);
    try {
      const response = await client.chat.completions.create(
        body,
        this.buildRequestOptions(params)
      );
      const choice = response.choices[0];
      const toolCalls = this.normalizeToolCalls(choice.message.tool_calls);
      return {
        content: choice.message.content ?? "",
        finishReason: choice.finish_reason,
        ...this.normalizeUsage(response.usage),
        raw: response,
        attachmentResults,
        ...toolCalls.length > 0 ? { toolCalls } : {}
      };
    } catch (error) {
      this.logger.error(
        `${this.providerName} API error in sendMessage`,
        { context: `${this.providerName}Provider.sendMessage`, baseUrl: this.baseUrl },
        error instanceof Error ? error : void 0
      );
      throw error;
    }
  }
  /**
   * Sends a message and streams the response.
   *
   * @param params - LLM parameters including messages, model, and settings
   * @param apiKey - API key for authentication
   * @yields Stream chunks with content and final usage statistics
   */
  async *streamMessage(params, apiKey) {
    this.validateApiKeyRequirement(apiKey);
    const attachmentResults = this.collectAttachmentFailures(params);
    const client = this.createClient(apiKey);
    const body = this.buildRequestBody(params, true);
    try {
      const stream = await client.chat.completions.create(
        body,
        this.buildRequestOptions(params)
      );
      let chunkCount = 0;
      let accumulatedUsage = null;
      const toolCallAccumulator = /* @__PURE__ */ new Map();
      let finishReason = null;
      for await (const chunk of stream) {
        chunkCount++;
        const choice = chunk.choices[0];
        const content = choice?.delta?.content;
        const hasUsage = chunk.usage;
        if (hasUsage) {
          accumulatedUsage = chunk.usage ?? null;
        }
        if (choice?.delta?.tool_calls) {
          for (const tcDelta of choice.delta.tool_calls) {
            const idx = tcDelta.index ?? 0;
            const existing = toolCallAccumulator.get(idx) ?? { id: "", name: "", arguments: "" };
            if (tcDelta.id) existing.id = tcDelta.id;
            if (tcDelta.function?.name) existing.name = tcDelta.function.name;
            if (tcDelta.function?.arguments) existing.arguments += tcDelta.function.arguments;
            toolCallAccumulator.set(idx, existing);
          }
        }
        if (choice?.finish_reason) finishReason = choice.finish_reason;
        if (content) {
          yield {
            content,
            done: false
          };
        }
      }
      const toolCalls = Array.from(toolCallAccumulator.values()).filter((tc) => tc.name).map((tc) => ({
        id: tc.id,
        type: "function",
        function: { name: tc.name, arguments: tc.arguments }
      }));
      yield {
        content: "",
        done: true,
        ...accumulatedUsage ? {
          ...this.normalizeUsage(accumulatedUsage),
          rawProviderUsage: accumulatedUsage
        } : {},
        attachmentResults,
        // Only synthesized when the stream actually carried tool calls: the
        // host's tool detection reads `rawResponse`, and an empty one on every
        // ordinary turn would be noise in the logs for no gain.
        ...toolCalls.length > 0 ? {
          toolCalls,
          rawResponse: {
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "", tool_calls: toolCalls },
                finish_reason: finishReason
              }
            ]
          }
        } : {}
      };
    } catch (error) {
      this.logger.error(
        `${this.providerName} API error in streamMessage`,
        { context: `${this.providerName}Provider.streamMessage`, baseUrl: this.baseUrl },
        error instanceof Error ? error : void 0
      );
      throw error;
    }
  }
  /**
   * Validates an API key by attempting to list models.
   *
   * @param apiKey - API key to validate
   * @returns true if the API key is valid, false otherwise
   */
  async validateApiKey(apiKey) {
    if (this.requireApiKey && !apiKey) {
      return false;
    }
    try {
      const client = this.createClient(apiKey);
      await client.models.list();
      return true;
    } catch (error) {
      this.logger.error(
        `${this.providerName} API validation failed`,
        { context: `${this.providerName}Provider.validateApiKey`, baseUrl: this.baseUrl },
        error instanceof Error ? error : void 0
      );
      return false;
    }
  }
  /**
   * Fetches available models from the API.
   *
   * @param apiKey - API key for authentication
   * @returns Sorted array of model IDs, or empty array on failure
   */
  async getAvailableModels(apiKey) {
    if (this.requireApiKey && !apiKey) {
      this.logger.error(`${this.providerName} provider requires an API key to fetch models`, {
        context: `${this.providerName}Provider.getAvailableModels`
      });
      return [];
    }
    try {
      const client = this.createClient(apiKey);
      const models = await client.models.list();
      const modelList = models.data.map((m) => m.id).sort();
      return modelList;
    } catch (error) {
      this.logger.error(
        `Failed to fetch ${this.providerName} models`,
        { context: `${this.providerName}Provider.getAvailableModels`, baseUrl: this.baseUrl },
        error instanceof Error ? error : void 0
      );
      return [];
    }
  }
};
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  OpenAICompatibleProvider
});
