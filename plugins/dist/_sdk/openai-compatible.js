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
  OpenAICompatibleProvider: () => OpenAICompatibleProvider,
  openAIClient: () => openAIClient
});
module.exports = __toCommonJS(openai_compatible_exports);
var import_openai = __toESM(require("openai"));
var import_plugin_sdk = require("@quilltap/plugin-sdk");
var import_runtime = require("@quilltap/plugin-sdk/runtime");
function openAIClient(options) {
  const budget = typeof options.call === "string" ? (0, import_runtime.sdkCallOptions)(options.call) : (0, import_runtime.buildSdkClientOptions)(options.call);
  return new import_openai.default({
    apiKey: options.apiKey,
    ...options.baseURL !== void 0 ? { baseURL: options.baseURL } : {},
    defaultHeaders: { "User-Agent": (0, import_runtime.getQuilltapUserAgent)(), ...options.headers ?? {} },
    ...budget
  });
}
function contractCodeFor(error) {
  if (isA(error, import_openai.default.APIUserAbortError)) return void 0;
  if (isA(error, import_openai.default.APIConnectionError)) return import_plugin_sdk.PLUGIN_ERROR_CODES.NETWORK;
  if (isA(error, import_openai.default.APIError)) {
    const status = error.status;
    return typeof status === "number" ? (0, import_runtime.errorCodeForStatus)(status) : void 0;
  }
  return void 0;
}
function isA(value, ctor) {
  return typeof ctor === "function" && value instanceof ctor;
}
function withContractCode(error) {
  const code = contractCodeFor(error);
  if (code === void 0 || typeof error !== "object" || error === null) return error;
  try {
    Object.defineProperty(error, "code", { value: code, writable: true, enumerable: true, configurable: true });
    if (code === import_plugin_sdk.PLUGIN_ERROR_CODES.RATE_LIMIT) {
      const retryAfterMs = (0, import_runtime.retryAfterMsFrom)(error.headers);
      if (retryAfterMs !== void 0) {
        Object.defineProperty(error, "retryAfterMs", { value: retryAfterMs, writable: true, enumerable: true, configurable: true });
      }
    }
  } catch {
  }
  return error;
}
var DEFAULT_ATTACHMENT_ERROR = "This OpenAI-compatible provider does not accept file attachments";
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
     * outbound bytes of every hosted subclass exactly as they were. A subclass
     * that points at a local runtime applying the *model's* chat template sets
     * this false: several template families reject a system message anywhere
     * but index 0, and Quilltap's context builder deliberately emits up to three
     * of them so its cache breakpoints survive. See Bug 82 and
     * {@link collapseLeadingSystemMessages}.
     */
    this.acceptsRepeatedSystemMessages = true;
    /**
     * The delta and message fields that carry the model's reasoning, read in
     * order (the first that is present wins). **None by default**: a server
     * whose reasoning field this class does not know shows no thinking. Shown
     * in the Salon's thinking fold and never sent back (display only), except
     * through {@link assistantWireMessage} where a server demands it.
     */
    this.reasoningFields = [];
    /**
     * Whether reasoning that only repeats the reply is dropped. A gateway that
     * sometimes echoes the answer down the reasoning channel after the content
     * (NanoGPT, depending on the route) would otherwise repeat the whole reply
     * under a thinking fold. While streaming, reasoning that arrives after the
     * content has started and still replays it from its start is held back; a
     * held run that diverges is real thinking and is committed in full, one
     * still mirroring the reply at the end is dropped. Without streaming,
     * reasoning equal to the content is dropped. Off by default.
     */
    this.dropsReasoningEcho = false;
    /**
     * Whether the final stream chunk reports usage on every turn: usage (zero
     * when the server sent none), `rawProviderUsage` (`null` when none), and the
     * usage inside the synthesized `rawResponse`. Off by default, where the
     * final chunk carries usage only when the server sent some, and its
     * `rawResponse` none. Either way the final chunk carries a `rawResponse`
     * with the finish reason (where the host reads it, so a reply cut off at
     * the token limit is flagged; #540), the tool calls and the reasoning.
     */
    this.completeFinalChunk = false;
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
    const options = typeof config === "string" ? { baseUrl: config } : config;
    this.baseUrl = options.baseUrl;
    this.providerName = options.providerName ?? "OpenAICompatible";
    this.requireApiKey = options.requireApiKey ?? false;
    this.attachmentErrorMessage = options.attachmentErrorMessage ?? DEFAULT_ATTACHMENT_ERROR;
    this.logger = (0, import_runtime.createPluginLogger)(`${this.providerName}Provider`);
  }
  /**
   * Apply {@link acceptsRepeatedSystemMessages} to a mapped wire-message array.
   * Called by every body build so the shapes cannot drift apart.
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
      for (const attachment of msg.attachments ?? []) {
        failed.push({ id: attachment.id, error: this.attachmentErrorMessage });
      }
    }
    return { sent: [], failed };
  }
  /**
   * Validates that an API key is provided when required.
   * @throws A `pluginError` with code `AUTH` if an API key is required but
   *   not provided (from SDK 1.2.0; before, an error with no code), so the
   *   host classifies it by its code, not its message
   */
  validateApiKeyRequirement(apiKey) {
    if (this.requireApiKey && !apiKey) {
      this.logger.debug(`${this.providerName} call refused: no API key`, {
        context: `${this.providerName}Provider.validateApiKeyRequirement`,
        code: import_plugin_sdk.PLUGIN_ERROR_CODES.AUTH
      });
      throw (0, import_runtime.pluginError)(import_plugin_sdk.PLUGIN_ERROR_CODES.AUTH, `${this.providerName} provider requires an API key`);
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
   * An OpenAI client for one call against this provider's base URL, through
   * {@link openAIClient}: the call's budget, its retries and the Quilltap
   * User-Agent.
   *
   * @param apiKey - API key for authentication
   * @param call - What the client is for: a call kind, or a chat turn's budget
   */
  createClient(apiKey, call) {
    return openAIClient({ apiKey: this.getEffectiveApiKey(apiKey), baseURL: this.baseUrl, call });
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
   * Called by every body build so the shapes cannot drift apart.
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
   * Add `response_format` for `params.responseFormat`: `json_object`, or
   * `json_schema` with its schema. Nothing for `text` or a schema request
   * without a schema.
   */
  applyResponseFormat(body, params) {
    const format = params.responseFormat;
    if (!format) return;
    if (format.type === "json_object") {
      body.response_format = { type: "json_object" };
    } else if (format.type === "json_schema" && format.jsonSchema) {
      body.response_format = { type: "json_schema", json_schema: format.jsonSchema };
    }
  }
  /**
   * Normalize an OpenAI-shaped `tool_calls` array into Quilltap's `ToolCall`
   * shape, tolerating servers that hand back already-parsed argument objects
   * where the OpenAI wire format specifies a JSON string. A call with no
   * function name cannot be executed and is dropped, with a debug log.
   */
  normalizeToolCalls(toolCalls) {
    if (!toolCalls || toolCalls.length === 0) return [];
    const out = [];
    let nameless = 0;
    for (const raw of toolCalls) {
      const tc = raw;
      if (!tc?.function?.name) {
        nameless++;
        continue;
      }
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
    if (nameless > 0) this.logNamelessToolCalls(nameless, "normalizeToolCalls");
    return out;
  }
  logNamelessToolCalls(count, where) {
    this.logger.debug(`${this.providerName}: dropped tool calls with no function name`, {
      context: `${this.providerName}Provider.${where}`,
      dropped: count
    });
  }
  // --------------------------------------------------------------------------
  // The request
  // --------------------------------------------------------------------------
  /**
   * An assistant turn that called tools, as the wire carries it. The default
   * is the OpenAI shape; a server that needs more on that turn (DeepSeek and
   * Z.AI want the turn's own `reasoning_content` back) adds it here.
   *
   * @param msg - The assistant message, with `toolCalls`
   * @param wire - Its OpenAI-shape wire message
   * @returns The wire message to send
   */
  assistantWireMessage(_msg, wire) {
    return wire;
  }
  /**
   * A user message's wire `content`. The default sends the text and leaves
   * its attachments out (the request's attachment results come from
   * {@link collectAttachmentFailures}); a server that reads images returns
   * {@link imageContentParts} and records what it sent and refused.
   *
   * @param msg - The user message
   * @param _results - Where to record the attachments sent and refused
   */
  userWireContent(msg, _results) {
    return msg.content;
  }
  /**
   * A user message as text and `image_url` parts, for a server that reads
   * images. The bytes win whenever there are any; a URL is used only when it
   * is one the server can fetch (absolute http or https). An attachment of
   * another type, or with neither, is recorded as refused.
   *
   * @param msg - The user message
   * @param results - Where to record the attachments sent and refused
   * @param supportedMimeTypes - The image types the server takes
   * @param unsupported - The refusal for an attachment of another type
   * @returns The text alone when there are no attachments, else the parts
   */
  imageContentParts(msg, results, supportedMimeTypes, unsupported) {
    const attachments = msg.attachments ?? [];
    if (attachments.length === 0) return msg.content;
    const parts = [];
    if (msg.content) parts.push({ type: "text", text: msg.content });
    for (const attachment of attachments) {
      if (!supportedMimeTypes.includes(attachment.mimeType)) {
        results.failed.push({ id: attachment.id, error: unsupported(attachment.mimeType) });
        continue;
      }
      const url = imageUrlFor(attachment);
      if (!url) {
        results.failed.push({ id: attachment.id, error: "Attachment missing data or URL" });
        continue;
      }
      parts.push({ type: "image_url", image_url: { url } });
      results.sent.push(attachment.id);
    }
    if (parts.length === 0) parts.push({ type: "text", text: "" });
    return parts;
  }
  /**
   * Quilltap messages as Chat Completions wire messages, keeping a tool loop
   * intact: a tool result goes with its call's id (one with no id is left
   * out), an assistant turn that called tools carries its `tool_calls`
   * (through {@link assistantWireMessage}), and a user message's content
   * comes from {@link userWireContent}. {@link applySystemMessagePolicy} is
   * applied to the result.
   *
   * @param messages - The request's messages
   * @param results - Where {@link userWireContent} records attachments
   */
  wireMessages(messages, results) {
    const out = [];
    for (const msg of messages) {
      if (msg.role === "tool") {
        if (!msg.toolCallId) continue;
        out.push({ role: "tool", tool_call_id: msg.toolCallId, content: msg.content });
        continue;
      }
      if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
        const wire = {
          role: "assistant",
          content: msg.content || null,
          tool_calls: msg.toolCalls.map((tc) => ({
            id: tc.id,
            type: "function",
            function: { name: tc.function.name, arguments: tc.function.arguments }
          }))
        };
        out.push(this.assistantWireMessage(msg, wire));
        continue;
      }
      if (msg.role === "system" || msg.role === "assistant") {
        out.push({ role: msg.role, content: msg.content });
        continue;
      }
      out.push({ role: "user", content: this.userWireContent(msg, results) });
    }
    return this.applySystemMessagePolicy(out);
  }
  /**
   * Build the Chat Completions request body — the ONE build both
   * {@link sendMessage} and {@link streamMessage} call (through
   * {@link buildRequest}), so the streaming and non-streaming shapes cannot
   * drift apart. Maps Quilltap messages to the OpenAI wire format (tool
   * results and assistant tool calls included), applies
   * {@link applySystemMessagePolicy}, assembles the body literal, and finishes
   * with {@link applyProfileParams}.
   *
   * Subclasses override this to send their own body.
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
   * The request body and what became of the request's attachments, for one
   * call. The default is {@link buildRequestBody}, with every attachment
   * refused ({@link collectAttachmentFailures}); a subclass whose message
   * mapping sends attachments overrides this and reports what it sent.
   *
   * @param params - LLM parameters for the request
   * @param stream - Whether the body is for a streaming request
   */
  buildRequest(params, stream) {
    const attachmentResults = this.collectAttachmentFailures(params);
    return { body: this.buildRequestBody(params, stream), attachmentResults };
  }
  // --------------------------------------------------------------------------
  // Usage and reasoning
  // --------------------------------------------------------------------------
  /**
   * Prompt tokens the answer read from the provider's cache. The default is
   * OpenAI's `prompt_tokens_details.cached_tokens`.
   */
  cacheReadsFrom(usage) {
    return usage.prompt_tokens_details?.cached_tokens ?? 0;
  }
  /** Prompt tokens the answer wrote to the provider's cache. None by default. */
  cacheWritesFrom(_usage) {
    return 0;
  }
  /**
   * Normalizes a Chat Completions `usage` block into Quilltap's shape.
   *
   * OpenAI-compatible endpoints fold prompt-cache hits into `prompt_tokens`.
   * Quilltap's convention is that `promptTokens` / `totalTokens` EXCLUDE
   * cache reads, so cached input never counts against token budgets;
   * `cacheUsage` still carries the cache reads (and writes) for display.
   * Where the provider reports them is {@link cacheReadsFrom} and
   * {@link cacheWritesFrom}; the arithmetic is `normalizeCacheUsage`'s.
   */
  normalizeUsage(usage) {
    const counted = usage ? usage : void 0;
    const cacheReads = counted ? this.cacheReadsFrom(counted) : 0;
    const cacheWrites = counted ? this.cacheWritesFrom(counted) : 0;
    if (cacheReads > 0 || cacheWrites > 0) {
      this.logger.debug(`${this.providerName} usage: excluding prompt-cache hits from prompt/total`, {
        context: `${this.providerName}Provider.normalizeUsage`,
        promptTokens: usage?.prompt_tokens ?? 0,
        cacheReads,
        cacheWrites
      });
    }
    const normalized = (0, import_runtime.normalizeCacheUsage)({
      prompt: usage?.prompt_tokens,
      completion: usage?.completion_tokens,
      total: usage?.total_tokens,
      cacheReads,
      cacheWrites
    });
    return normalized.cacheUsage ? normalized : { usage: normalized.usage };
  }
  /** The first of {@link reasoningFields} the delta or message carries (null and undefined skipped). */
  reasoningIn(source) {
    if (!source || typeof source !== "object") return void 0;
    for (const field of this.reasoningFields) {
      const value = source[field];
      if (value !== void 0 && value !== null) return typeof value === "string" ? value : void 0;
    }
    return void 0;
  }
  // --------------------------------------------------------------------------
  // The calls
  // --------------------------------------------------------------------------
  /**
   * Sends a message and returns the complete response.
   *
   * @param params - LLM parameters including messages, model, and settings
   * @param apiKey - API key for authentication
   * @returns Complete LLM response with content and usage statistics
   */
  async sendMessage(params, apiKey) {
    this.validateApiKeyRequirement(apiKey);
    const { body, attachmentResults } = this.buildRequest(params, false);
    const client = this.createClient(apiKey, { requestTimeoutMs: params.requestTimeoutMs });
    this.logger.debug(`${this.providerName} sendMessage`, {
      context: `${this.providerName}Provider.sendMessage`,
      model: params.model,
      messages: params.messages.length
    });
    try {
      const response = await client.chat.completions.create(
        body
      );
      const choice = response.choices[0];
      const message = choice.message;
      const content = message.content ?? "";
      const toolCalls = this.normalizeToolCalls(message.tool_calls);
      const reasoning = this.reasoningIn(message);
      const reasoningContent = this.dropsReasoningEcho && reasoning === content ? void 0 : reasoning;
      return {
        content,
        finishReason: choice.finish_reason,
        ...this.normalizeUsage(response.usage),
        raw: response,
        attachmentResults,
        ...toolCalls.length > 0 ? { toolCalls } : {},
        ...reasoningContent ? { reasoningContent } : {}
      };
    } catch (error) {
      const coded = withContractCode(error);
      this.logger.error(
        `${this.providerName} API error in sendMessage`,
        { context: `${this.providerName}Provider.sendMessage`, baseUrl: this.baseUrl, code: contractCodeFor(error) },
        error instanceof Error ? error : void 0
      );
      throw coded;
    }
  }
  /**
   * Sends a message and streams the response: the one Chat Completions
   * stream loop.
   *
   * Each content delta is yielded as it arrives. Reasoning (from
   * {@link reasoningFields}) is yielded cumulatively, as `reasoningContent`
   * on an empty-content chunk. Tool-call fragments arrive index-keyed, with
   * `arguments` split across deltas as raw string pieces; they are assembled
   * at the end, and a call with no function name is dropped. Usage may come
   * in its own final chunk, with no choices. The final chunk is `done`, and
   * carries the usage, the tool calls, the attachment results and the
   * reasoning (see {@link completeFinalChunk}).
   *
   * @param params - LLM parameters including messages, model, and settings
   * @param apiKey - API key for authentication
   * @yields Stream chunks with content and final usage statistics
   */
  async *streamMessage(params, apiKey) {
    this.validateApiKeyRequirement(apiKey);
    const { body, attachmentResults } = this.buildRequest(params, true);
    const client = this.createClient(apiKey, { requestTimeoutMs: params.requestTimeoutMs });
    this.logger.debug(`${this.providerName} streamMessage`, {
      context: `${this.providerName}Provider.streamMessage`,
      model: params.model,
      messages: params.messages.length
    });
    try {
      const stream = await client.chat.completions.create(
        body
      );
      let usage = null;
      const toolCallAccumulator = /* @__PURE__ */ new Map();
      let finishReason = null;
      let reasoningContent = "";
      let contentSoFar = "";
      let pendingReasoning = "";
      for await (const chunk of stream) {
        if (chunk.usage) usage = chunk.usage;
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        const delta = choice.delta;
        if (delta?.content) {
          contentSoFar += delta.content;
          yield { content: delta.content, done: false };
        }
        const deltaReasoning = this.reasoningIn(delta);
        if (deltaReasoning) {
          pendingReasoning += deltaReasoning;
          const looksLikeEcho = this.dropsReasoningEcho && reasoningContent === "" && contentSoFar.length > 0 && contentSoFar.startsWith(pendingReasoning);
          if (!looksLikeEcho) {
            reasoningContent += pendingReasoning;
            pendingReasoning = "";
            yield { content: "", done: false, reasoningContent };
          }
        }
        if (delta?.tool_calls) {
          for (const tcDelta of delta.tool_calls) {
            const idx = tcDelta.index ?? 0;
            const existing = toolCallAccumulator.get(idx) ?? { id: "", name: "", arguments: "" };
            if (tcDelta.id) existing.id = tcDelta.id;
            if (tcDelta.function?.name) existing.name = tcDelta.function.name;
            if (tcDelta.function?.arguments) existing.arguments += tcDelta.function.arguments;
            toolCallAccumulator.set(idx, existing);
          }
        }
        if (choice.finish_reason) finishReason = choice.finish_reason;
      }
      if (pendingReasoning && !contentSoFar.startsWith(pendingReasoning)) {
        reasoningContent += pendingReasoning;
      }
      const accumulated = Array.from(toolCallAccumulator.values());
      const toolCalls = accumulated.filter((tc) => tc.name).map((tc) => ({ id: tc.id, type: "function", function: { name: tc.name, arguments: tc.arguments } }));
      if (toolCalls.length < accumulated.length) {
        this.logNamelessToolCalls(accumulated.length - toolCalls.length, "streamMessage");
      }
      yield this.finalStreamChunk({ usage, toolCalls, finishReason, reasoningContent, attachmentResults });
    } catch (error) {
      const coded = withContractCode(error);
      this.logger.error(
        `${this.providerName} API error in streamMessage`,
        { context: `${this.providerName}Provider.streamMessage`, baseUrl: this.baseUrl, code: contractCodeFor(error) },
        error instanceof Error ? error : void 0
      );
      throw coded;
    }
  }
  /** The `done` chunk that ends a stream (see {@link completeFinalChunk}). */
  finalStreamChunk(end) {
    const { usage, toolCalls, finishReason, reasoningContent, attachmentResults } = end;
    const complete = this.completeFinalChunk;
    const hasToolCalls = toolCalls.length > 0;
    const reportUsage = complete || usage !== null;
    this.logger.debug(`${this.providerName} stream finished`, {
      context: `${this.providerName}Provider.streamMessage`,
      finishReason,
      toolCalls: toolCalls.length,
      reportedUsage: reportUsage
    });
    return {
      content: "",
      done: true,
      ...reportUsage ? {
        ...this.normalizeUsage(usage),
        // Kept as the provider sent it, so cache health can be audited from
        // the provider's own numbers on the LLM log.
        rawProviderUsage: usage ?? null
      } : {},
      attachmentResults,
      ...hasToolCalls ? { toolCalls } : {},
      // The host reads tool calls and the finish reason from `rawResponse`,
      // so it is there on every turn, tool calls or not (#540).
      rawResponse: {
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: "",
              ...hasToolCalls ? { tool_calls: toolCalls } : {},
              ...reasoningContent ? { reasoning_content: reasoningContent } : {}
            },
            finish_reason: finishReason
          }
        ],
        ...complete ? { usage } : {}
      },
      ...reasoningContent ? { reasoningContent } : {}
    };
  }
  /**
   * Validates an API key by attempting to list models, under the `keyCheck`
   * budget.
   *
   * @param apiKey - API key to validate
   * @returns true if the API key is valid, false otherwise
   */
  async validateApiKey(apiKey) {
    if (this.requireApiKey && !apiKey) {
      return false;
    }
    try {
      const client = this.createClient(apiKey, "keyCheck");
      await client.models.list();
      this.logger.debug(`${this.providerName} API key accepted`, {
        context: `${this.providerName}Provider.validateApiKey`
      });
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
   * Fetches available models from the API, under the `modelList` budget.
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
      const client = this.createClient(apiKey, "modelList");
      const models = await client.models.list();
      const modelList = models.data.map((m) => m.id).sort();
      this.logger.debug(`Listed ${this.providerName} models`, {
        context: `${this.providerName}Provider.getAvailableModels`,
        count: modelList.length
      });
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
function imageUrlFor(attachment) {
  if (attachment.data) return `data:${attachment.mimeType};base64,${attachment.data}`;
  if (attachment.url && /^https?:\/\//i.test(attachment.url)) return attachment.url;
  return null;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  OpenAICompatibleProvider,
  openAIClient
});
