"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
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
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// plugins/dist/qtap-plugin-grok/index.ts
var qtap_plugin_grok_exports = {};
__export(qtap_plugin_grok_exports, {
  default: () => qtap_plugin_grok_default,
  plugin: () => plugin
});
module.exports = __toCommonJS(qtap_plugin_grok_exports);
var import_runtime3 = require("@quilltap/plugin-sdk/runtime");

// plugins/dist/qtap-plugin-grok/provider.ts
var import_runtime = require("@quilltap/plugin-sdk/runtime");
var import_openai_compatible = require("@quilltap/plugin-sdk/openai-compatible");
var logger = (0, import_runtime.createPluginLogger)("qtap-plugin-grok");
var GROK_SUPPORTED_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp"
];
var GrokProvider = class {
  constructor() {
    this.baseUrl = "https://api.x.ai/v1";
    this.supportsFileAttachments = true;
    this.supportedMimeTypes = GROK_SUPPORTED_MIME_TYPES;
    this.supportsWebSearch = true;
  }
  /**
   * Whether an attachment MIME type has a handler behind the gate. Images send
   * inline; `text/*` embeds inline; PDF reaches the honest "requires Grok Files
   * API" arm. Anything else falls to the generic "unsupported" rejection. The
   * previous gate was images-only, which made the text and PDF arms dead code.
   */
  isHandledMimeType(mimeType) {
    return this.supportedMimeTypes.includes(mimeType) || mimeType.startsWith("text/") || mimeType === "application/pdf";
  }
  /**
   * Format messages from LLMMessage format to Responses API format.
   * Grok uses 'system' role directly in the input array — the `instructions`
   * parameter is NOT supported by xAI and will cause an error.
   */
  formatMessagesForResponsesAPI(messages) {
    const sent = [];
    const failed = [];
    const input = [];
    for (const msg of messages) {
      if (msg.role === "tool") {
        if (!msg.toolCallId) {
          logger.debug("Skipping tool message without toolCallId", {
            context: "GrokProvider.formatMessagesForResponsesAPI"
          });
          continue;
        }
        input.push({
          type: "function_call_output",
          call_id: msg.toolCallId,
          output: msg.content
        });
        continue;
      }
      if (msg.role === "system") {
        input.push({
          type: "message",
          role: "system",
          content: msg.content
        });
        continue;
      }
      if (msg.role === "assistant") {
        input.push({
          type: "message",
          role: "assistant",
          content: msg.content
        });
        if (msg.toolCalls && msg.toolCalls.length > 0) {
          for (const tc of msg.toolCalls) {
            input.push({
              type: "function_call",
              call_id: tc.id,
              name: tc.function.name,
              arguments: tc.function.arguments
            });
          }
        }
        continue;
      }
      const content = [];
      if (msg.content) {
        content.push({ type: "input_text", text: msg.content });
      }
      if (msg.attachments && msg.attachments.length > 0) {
        for (const attachment of msg.attachments) {
          if (!this.isHandledMimeType(attachment.mimeType)) {
            failed.push({
              id: attachment.id,
              error: `Unsupported file type: ${attachment.mimeType}. Grok supports: ${this.supportedMimeTypes.join(", ")}, text/*`
            });
            continue;
          }
          if (!attachment.data) {
            failed.push({
              id: attachment.id,
              error: "File data not loaded"
            });
            continue;
          }
          if (attachment.mimeType.startsWith("image/")) {
            content.push({
              type: "input_image",
              image_url: `data:${attachment.mimeType};base64,${attachment.data}`,
              detail: "auto"
            });
            sent.push(attachment.id);
          } else if (attachment.mimeType.startsWith("text/")) {
            const textContent = (0, import_runtime.decodeBase64Text)(attachment.data);
            content.push({
              type: "input_text",
              text: `[File: ${attachment.filename}]
${textContent}`
            });
            sent.push(attachment.id);
          } else {
            failed.push({
              id: attachment.id,
              error: "PDF and binary document support requires Grok Files API (not yet implemented)"
            });
          }
        }
      }
      if (content.length === 0) {
        content.push({ type: "input_text", text: "" });
      }
      input.push({
        type: "message",
        role: "user",
        content
      });
    }
    return { input, attachmentResults: { sent, failed } };
  }
  /**
   * Convert OpenAI-format tools to Responses API function tools
   */
  formatToolsForResponsesAPI(tools) {
    if (!tools || tools.length === 0) return [];
    return tools.map((tool) => {
      const openAITool = tool;
      const fn = openAITool.function;
      return {
        type: "function",
        name: fn.name,
        description: fn.description ?? void 0,
        parameters: fn.parameters,
        strict: false
      };
    });
  }
  /**
   * The Responses API `text` config for a structured-output request:
   * `json_object`, or `json_schema` with its name, schema and strictness.
   * Nothing for plain text.
   */
  buildTextConfig(responseFormat) {
    if (!responseFormat) return void 0;
    if (responseFormat.type === "json_object") {
      return { format: { type: "json_object" } };
    }
    if (responseFormat.type === "json_schema" && responseFormat.jsonSchema) {
      return {
        format: {
          type: "json_schema",
          name: responseFormat.jsonSchema.name || "response",
          schema: responseFormat.jsonSchema.schema,
          strict: responseFormat.jsonSchema.strict ?? true
        }
      };
    }
    return void 0;
  }
  /**
   * The caller's options both request builders share: `tool_choice` (when
   * tools are sent), the response format (`text.format`) and the profile's
   * verbosity (`text.verbosity`).
   */
  applyCallerOptions(requestParams, params, context) {
    if (params.toolChoice && requestParams.tools && requestParams.tools.length > 0) {
      requestParams.tool_choice = typeof params.toolChoice === "string" ? params.toolChoice : { type: "function", name: params.toolChoice.function.name };
    }
    const textConfig = this.buildTextConfig(params.responseFormat) ?? {};
    const verbosity = params.profileParameters?.verbosity;
    if (typeof verbosity === "string" && ["low", "medium", "high"].includes(verbosity)) {
      textConfig.verbosity = verbosity;
    }
    if (Object.keys(textConfig).length > 0) {
      requestParams.text = textConfig;
    }
    if (requestParams.tool_choice !== void 0 || requestParams.text !== void 0) {
      logger.debug("Applied the caller's tool choice and text options", {
        context,
        toolChoice: requestParams.tool_choice,
        textFormat: requestParams.text?.format?.type,
        verbosity: requestParams.text?.verbosity
      });
    }
  }
  /**
   * Extract text content from Responses API response.
   * Used as fallback when output_text may not be populated by xAI.
   */
  extractTextFromResponse(response) {
    if (response.output_text) {
      return response.output_text;
    }
    let text = "";
    for (const item of response.output) {
      if (item.type === "message") {
        for (const content of item.content) {
          if (content.type === "output_text") {
            text += content.text;
          }
        }
      }
    }
    return text;
  }
  /**
   * Extract a reasoning summary from the response output. Reasoning items carry
   * a `summary` array of `summary_text` parts when a summary was requested and
   * the model produced one. DISPLAY ONLY — never re-fed to the model.
   */
  extractReasoningFromResponse(response) {
    let reasoning = "";
    for (const item of response.output) {
      if (item.type === "reasoning") {
        const summaryArr = item.summary;
        if (Array.isArray(summaryArr)) {
          for (const part of summaryArr) {
            if (part?.type === "summary_text" && typeof part.text === "string") {
              reasoning += part.text;
            }
          }
        }
      }
    }
    return reasoning;
  }
  /**
   * Build raw response object compatible with Chat Completions format.
   * This ensures the tool call parser, Inspector, and chat log storage
   * all continue to work without changes.
   */
  buildRawResponse(response) {
    const toolCalls = [];
    let nameless = 0;
    for (const item of response.output) {
      if (item.type === "function_call") {
        if (!item.name) {
          nameless++;
          continue;
        }
        toolCalls.push({
          id: item.call_id,
          type: "function",
          function: {
            name: item.name,
            arguments: item.arguments
          }
        });
      }
    }
    if (nameless > 0) {
      logger.debug("Grok: dropped tool calls with no function name", {
        context: "GrokProvider.buildRawResponse",
        dropped: nameless
      });
    }
    const refusal = this.refusalOf(response);
    if (refusal.refused) {
      logger.debug("Provider refused; its sentence travels on the raw response", {
        context: "GrokProvider.buildRawResponse",
        refusalLength: refusal.text.length
      });
    }
    return {
      id: response.id,
      object: "chat.completion",
      created: response.created_at,
      model: response.model,
      choices: [{
        index: 0,
        message: {
          role: "assistant",
          content: this.extractTextFromResponse(response),
          tool_calls: toolCalls.length > 0 ? toolCalls : void 0,
          // The provider's own sentence when it refused, where OpenAI's chat
          // shape keeps it — beside the reply, never in it: the host reads a
          // stated refusal only on an empty reply (#640).
          refusal: refusal.text || void 0
        },
        // The real reason, so the host can tell a moderation stop
        // (`content_filter`, `refusal`) from an empty body on both paths.
        finish_reason: this.getFinishReason(response)
      }],
      usage: {
        prompt_tokens: response.usage?.input_tokens ?? 0,
        completion_tokens: response.usage?.output_tokens ?? 0,
        total_tokens: response.usage?.total_tokens ?? 0
      }
    };
  }
  /**
   * Whether the model refused, and what it said: a `refusal` output item, or a
   * `refusal` content part inside a message item (the Responses API's two
   * shapes for it). The text is every refusal's sentence joined, trimmed;
   * empty when the provider refused without a word.
   */
  refusalOf(response) {
    const texts = [];
    let refused = false;
    const take = (part) => {
      refused = true;
      if (typeof part.refusal === "string" && part.refusal.trim()) texts.push(part.refusal.trim());
    };
    for (const item of response.output) {
      if (item.type === "refusal") take(item);
      if (item.type === "message" && Array.isArray(item.content)) {
        for (const part of item.content) {
          if (part?.type === "refusal") take(part);
        }
      }
    }
    return { refused, text: texts.join(" ") };
  }
  /**
   * Determine finish reason from response
   */
  getFinishReason(response) {
    if (response.status === "incomplete") return response.incomplete_details?.reason || "length";
    for (const item of response.output) {
      if (item.type === "function_call") {
        return "tool_calls";
      }
    }
    if (this.refusalOf(response).refused) return "refusal";
    if (response.status === "completed") return "stop";
    if (response.status === "failed") return "error";
    return null;
  }
  /**
   * Quilltap's usage from a Responses API usage block. Grok folds
   * `cached_tokens` into `input_tokens`; `normalizeCacheUsage` takes the
   * cache reads out of prompt and total and reports them in `cacheUsage`.
   */
  usageOf(response) {
    return (0, import_runtime.normalizeCacheUsage)({
      prompt: response.usage?.input_tokens,
      completion: response.usage?.output_tokens,
      total: response.usage?.total_tokens,
      cacheReads: response.usage?.input_tokens_details?.cached_tokens
    });
  }
  /**
   * The error for a response the provider failed, streamed or not: its
   * `error.message`, worded as the non-streamed path always has. An `error`
   * event of a stream holds the same two fields itself.
   */
  failedResponseError(error, context) {
    logger.error("Responses API returned error", {
      context,
      code: error?.code,
      message: error?.message
    });
    return new Error(`Grok API error: ${error?.message || "the response failed"}`);
  }
  async sendMessage(params, apiKey) {
    if (!apiKey) {
      throw new Error("Grok provider requires an API key");
    }
    const client = (0, import_openai_compatible.openAIClient)({ apiKey, baseURL: this.baseUrl, call: { requestTimeoutMs: params.requestTimeoutMs } });
    const { input, attachmentResults } = this.formatMessagesForResponsesAPI(params.messages);
    const requestParams = {
      model: params.model,
      input,
      store: false,
      // Stateless operation - Quilltap manages history locally
      temperature: params.temperature ?? 0.7,
      max_output_tokens: params.maxTokens ?? 4096,
      top_p: params.topP ?? 1,
      stream: false
    };
    if (params.stop) {
      requestParams.stop = Array.isArray(params.stop) ? params.stop : [params.stop];
    }
    if (typeof params.cacheKey === "string" && params.cacheKey.length > 0) {
      requestParams.prompt_cache_key = params.cacheKey;
    }
    if (params.profileParameters?.reasoningSummary === true) {
      requestParams.reasoning = { summary: "auto" };
    }
    const tools = [];
    if (params.webSearchEnabled) {
      tools.push({ type: "web_search" });
      tools.push({ type: "x_search" });
      requestParams.include = ["citations"];
    }
    if (params.tools && params.tools.length > 0) {
      const functionTools = this.formatToolsForResponsesAPI(params.tools);
      tools.push(...functionTools);
    }
    if (tools.length > 0) {
      requestParams.tools = tools;
    }
    this.applyCallerOptions(requestParams, params, "GrokProvider.sendMessage");
    const response = await client.responses.create(requestParams);
    if (response.error) {
      throw this.failedResponseError(response.error, "GrokProvider.sendMessage");
    }
    const text = this.extractTextFromResponse(response);
    const finishReason = this.getFinishReason(response);
    const raw = this.buildRawResponse(response);
    const reasoningContent = this.extractReasoningFromResponse(response);
    const { usage, cacheUsage } = this.usageOf(response);
    return {
      content: text,
      finishReason,
      usage,
      raw,
      attachmentResults,
      ...cacheUsage ? { cacheUsage } : {},
      ...reasoningContent ? { reasoningContent } : {}
    };
  }
  async *streamMessage(params, apiKey) {
    if (!apiKey) {
      throw new Error("Grok provider requires an API key");
    }
    const client = (0, import_openai_compatible.openAIClient)({ apiKey, baseURL: this.baseUrl, call: { requestTimeoutMs: params.requestTimeoutMs } });
    const { input, attachmentResults } = this.formatMessagesForResponsesAPI(params.messages);
    const requestParams = {
      model: params.model,
      input,
      store: false,
      temperature: params.temperature ?? 0.7,
      max_output_tokens: params.maxTokens ?? 4096,
      top_p: params.topP ?? 1,
      stream: true
    };
    if (params.stop) {
      requestParams.stop = Array.isArray(params.stop) ? params.stop : [params.stop];
    }
    if (typeof params.cacheKey === "string" && params.cacheKey.length > 0) {
      requestParams.prompt_cache_key = params.cacheKey;
    }
    if (params.profileParameters?.reasoningSummary === true) {
      requestParams.reasoning = { summary: "auto" };
    }
    const tools = [];
    if (params.webSearchEnabled) {
      tools.push({ type: "web_search" });
      tools.push({ type: "x_search" });
      requestParams.include = ["citations"];
    }
    if (params.tools && params.tools.length > 0) {
      const functionTools = this.formatToolsForResponsesAPI(params.tools);
      tools.push(...functionTools);
    }
    if (tools.length > 0) {
      requestParams.tools = tools;
    }
    this.applyCallerOptions(requestParams, params, "GrokProvider.streamMessage");
    const stream = await client.responses.create(requestParams);
    let finalResponse = null;
    let streamReasoning = "";
    for await (const event of stream) {
      if (event.type === "response.output_text.delta") {
        yield {
          content: event.delta,
          done: false
        };
      } else if (event.type === "response.reasoning_summary_text.delta") {
        streamReasoning += event.delta ?? "";
        yield { content: "", done: false, reasoningContent: streamReasoning };
      } else if (event.type === "response.failed") {
        throw this.failedResponseError(event.response.error, "GrokProvider.streamMessage");
      } else if (event.type === "error") {
        throw this.failedResponseError(event, "GrokProvider.streamMessage");
      } else if (event.type === "response.completed" || event.type === "response.incomplete") {
        finalResponse = event.response;
      }
    }
    if (finalResponse) {
      const raw = this.buildRawResponse(finalResponse);
      const { usage, cacheUsage } = this.usageOf(finalResponse);
      yield {
        content: "",
        done: true,
        usage,
        attachmentResults,
        rawResponse: raw,
        rawProviderUsage: finalResponse.usage ?? null,
        ...cacheUsage ? { cacheUsage } : {},
        ...streamReasoning ? { reasoningContent: streamReasoning } : {}
      };
    } else {
      logger.warn("Stream ended without response.completed event", {
        context: "GrokProvider.streamMessage"
      });
      yield {
        content: "",
        done: true,
        usage: {
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0
        },
        attachmentResults
      };
    }
  }
  async validateApiKey(apiKey) {
    try {
      const client = (0, import_openai_compatible.openAIClient)({ apiKey, baseURL: this.baseUrl, call: "keyCheck" });
      await client.models.list();
      return true;
    } catch (error) {
      logger.error("Grok API key validation failed", { context: "GrokProvider.validateApiKey" }, error instanceof Error ? error : void 0);
      return false;
    }
  }
  async getAvailableModels(apiKey) {
    try {
      const client = (0, import_openai_compatible.openAIClient)({ apiKey, baseURL: this.baseUrl, call: "modelList" });
      const models = await client.models.list();
      const grokModels = models.data.map((m) => m.id).sort();
      return grokModels;
    } catch (error) {
      logger.error("Failed to fetch Grok models", { context: "GrokProvider.getAvailableModels" }, error instanceof Error ? error : void 0);
      return [];
    }
  }
};

// plugins/dist/qtap-plugin-grok/image-provider.ts
var import_runtime2 = require("@quilltap/plugin-sdk/runtime");
var import_openai_compatible2 = require("@quilltap/plugin-sdk/openai-compatible");
var logger2 = (0, import_runtime2.createPluginLogger)("qtap-plugin-grok");
function toGrokImageModerationError(error) {
  return (0, import_runtime2.toModerationRejection)(error, {
    pluginName: "qtap-plugin-grok",
    providerName: "xAI",
    message: "xAI refused this image request on content grounds",
    codes: ["moderation_blocked", "content_policy_violation"],
    phrases: ["content moderation"],
    defaultReason: "content_moderation"
  });
}
var GrokImageProvider = class {
  constructor() {
    this.provider = "GROK";
    this.supportedModels = ["grok-imagine-image", "grok-imagine-image-pro", "grok-2-image"];
    this.baseUrl = "https://api.x.ai/v1";
  }
  /**
   * Check if the model is a Grok Imagine model (vs legacy grok-2-image)
   */
  isImagineModel(model) {
    return model.startsWith("grok-imagine-");
  }
  async generateImage(params, apiKey) {
    if (!apiKey) {
      throw new Error("Grok provider requires an API key");
    }
    const client = (0, import_openai_compatible2.openAIClient)({ apiKey, baseURL: this.baseUrl, call: "image" });
    const model = params.model ?? "grok-imagine-image";
    const requestParams = {
      model,
      prompt: params.prompt,
      n: params.n ?? 1,
      response_format: "b64_json"
    };
    if (params.aspectRatio) {
      requestParams.aspect_ratio = params.aspectRatio;
    }
    if (this.isImagineModel(model) && model.endsWith("-pro")) {
      requestParams.resolution = "2k";
    }
    let response;
    try {
      response = await client.images.generate(requestParams);
    } catch (error) {
      const mapped = toGrokImageModerationError(error);
      if (mapped !== error) {
        logger2.info("Grok Images API refused the request on content grounds", {
          context: "GrokImageProvider.generateImage",
          model
        });
      }
      throw mapped;
    }
    if (!("data" in response) || !response.data || !Array.isArray(response.data)) {
      logger2.error("Invalid response from Grok Images API", { context: "GrokImageProvider.generateImage" });
      throw new Error("Invalid response from Grok Images API");
    }
    const images = [];
    for (const img of response.data) {
      if (!img.b64_json && img.url) {
        const downloaded = await (0, import_runtime2.downloadImage)(img.url, { label: "Grok" });
        images.push({ data: downloaded.data, mimeType: downloaded.mimeType, revisedPrompt: img.revised_prompt });
        continue;
      }
      images.push({ data: img.b64_json || "", mimeType: "image/jpeg", revisedPrompt: img.revised_prompt });
    }
    return { images, raw: response };
  }
  async validateApiKey(apiKey) {
    try {
      const client = (0, import_openai_compatible2.openAIClient)({ apiKey, baseURL: this.baseUrl, call: "keyCheck" });
      await client.models.list();
      return true;
    } catch (error) {
      logger2.error("Grok API key validation failed for image generation", { context: "GrokImageProvider.validateApiKey" }, error instanceof Error ? error : void 0);
      return false;
    }
  }
  /**
   * List image-generation models.
   *
   * Without an API key this is the curated static list. With a key, xAI's
   * dedicated GET /v1/image-generation-models endpoint is queried — unlike
   * the OpenAI-compatible /v1/models it returns exactly the models that can
   * produce images, so no name-pattern guessing is needed. The response's
   * top-level key has shifted between `models` and `data` across doc
   * revisions, so both are accepted; aliases ride along as selectable IDs.
   * Throws on transport failure or an empty result so the caller can fall
   * back to `supportedModels` and label the list as built-in rather than live.
   */
  async getAvailableModels(apiKey) {
    if (!apiKey) {
      return [...this.supportedModels];
    }
    const response = await fetch(`${this.baseUrl}/image-generation-models`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "User-Agent": (0, import_runtime2.getQuilltapUserAgent)()
      },
      signal: (0, import_runtime2.callSignal)("modelList")
    });
    if (!response.ok) {
      throw new Error(`xAI image-generation-models list failed: HTTP ${response.status}`);
    }
    const payload = await response.json();
    const entries = payload.models ?? payload.data ?? [];
    const ids = /* @__PURE__ */ new Set();
    for (const entry of entries) {
      if (entry.id) ids.add(entry.id);
      for (const alias of entry.aliases ?? []) {
        if (alias) ids.add(alias);
      }
    }
    if (ids.size === 0) {
      throw new Error("xAI listed no image-generation models for this API key");
    }
    const imageModels = Array.from(ids).sort();
    logger2.debug("Discovered Grok image-generation models", {
      context: "GrokImageProvider.getAvailableModels",
      count: imageModels.length
    });
    return imageModels;
  }
};

// plugins/dist/qtap-plugin-grok/index.ts
var GROK_IMAGE_CONSTRAINTS = {
  maxPromptBytes: 8e3,
  promptConstraintWarning: "Grok Imagine models support prompts up to approximately 8000 characters. Keep your prompt within this limit.",
  supportedAspectRatios: ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "2:1", "1:2", "19.5:9", "9:19.5", "20:9", "9:20"],
  // Uniform across Grok image models: portrait → 3:4, landscape → 16:9, square → 1:1.
  orientationSupport: {
    strategy: "aspectRatio",
    portrait: { aspectRatio: "3:4" },
    landscape: { aspectRatio: "16:9" },
    square: { aspectRatio: "1:1" }
  }
};
var metadata = {
  providerName: "GROK",
  displayName: "Grok (xAI)",
  description: "Grok models by xAI with chat, vision, and image generation capabilities",
  abbreviation: "XAI"
};
var config = {
  requiresApiKey: true,
  requiresBaseUrl: false,
  apiKeyLabel: "Grok API Key"
};
var capabilities = {
  webSearch: true,
  toolUse: true
};
var attachmentSupport = {
  supportsAttachments: true,
  supportedMimeTypes: ["image/jpeg", "image/png", "image/gif", "image/webp"],
  description: "Images only (JPEG, PNG, GIF, WebP)",
  notes: "Images are supported in Grok models for vision capabilities",
  maxBase64Size: 20 * 1024 * 1024
  // 20MB - Grok's API limit for images (OpenAI-compatible)
};
var messageFormat = {
  supportsNameField: true,
  supportedRoles: ["user", "assistant"],
  maxNameLength: 64
};
var cheapModels = {
  defaultModel: "grok-3-mini",
  recommendedModels: ["grok-3-mini", "grok-4-1-fast"]
};
var optionsSchema = {
  groups: [
    {
      title: "Reasoning",
      helpText: "Request a reasoning summary so the model's thinking can be shown in chat (display only; never re-fed to the model). Only the reasoning Grok models (e.g. grok-4, grok-4-fast-reasoning, grok-3-mini) produce one. xAI does not always expose a summary \u2014 if nothing appears, the model simply did not return one.",
      fields: [
        {
          key: "reasoningSummary",
          label: "Show Reasoning Summary",
          type: "boolean",
          default: false
        }
      ]
    }
  ]
};
var imageOptionsSchema = {
  groups: [
    {
      title: "Grok Image Options",
      helpText: "Grok supports basic text-to-image generation with minimal parameters. Configuration is handled through the main prompt.",
      fields: []
    }
  ]
};
var plugin = (0, import_runtime3.defineProvider)({
  pluginName: "qtap-plugin-grok",
  metadata,
  config,
  icon: {
    viewBox: "0 0 24 24",
    paths: [
      { d: "M19 3l-7 7-7-7-2 2 7 7-7 7 2 2 7-7 7 7 2-2-7-7 7-7-2-2z", fill: "currentColor" }
    ]
  },
  provider: () => new GrokProvider(),
  text: {
    capabilities,
    attachmentSupport,
    messageFormat,
    charsPerToken: 3.5,
    cheapModels,
    defaultContextWindow: 131072,
    /**
     * Connection-profile options schema rendered by the host's profile editor.
     */
    getProviderOptionsSchema: () => optionsSchema,
    /**
     * Static model information, without API calls.
     */
    getModelInfo: () => {
      return [
        {
          id: "grok-4",
          name: "Grok 4",
          contextWindow: 131072,
          maxOutputTokens: 16384,
          supportsImages: true,
          supportsTools: true
        },
        {
          id: "grok-4-1-fast",
          name: "Grok 4.1 Fast",
          contextWindow: 2097152,
          maxOutputTokens: 16384,
          supportsImages: true,
          supportsTools: true
        },
        {
          id: "grok-3",
          name: "Grok 3",
          contextWindow: 131072,
          maxOutputTokens: 16384,
          supportsImages: true,
          supportsTools: true
        },
        {
          id: "grok-3-mini",
          name: "Grok 3 Mini",
          contextWindow: 131072,
          maxOutputTokens: 16384,
          supportsImages: true,
          supportsTools: true
        },
        {
          id: "grok-2-1212",
          name: "Grok 2 (1212)",
          contextWindow: 131072,
          maxOutputTokens: 4096,
          supportsImages: true,
          supportsTools: true
        },
        {
          id: "grok-code-fast-1",
          name: "Grok Code Fast",
          contextWindow: 262144,
          maxOutputTokens: 16384,
          supportsImages: false,
          supportsTools: true
        },
        {
          id: "grok-imagine-image",
          name: "Grok Imagine",
          contextWindow: 8e3,
          maxOutputTokens: 1024,
          supportsImages: false,
          supportsTools: false
        },
        {
          id: "grok-imagine-image-pro",
          name: "Grok Imagine Pro",
          contextWindow: 8e3,
          maxOutputTokens: 1024,
          supportsImages: false,
          supportsTools: false
        },
        {
          id: "grok-2-image",
          name: "Grok 2 Image (Legacy)",
          contextWindow: 2048,
          maxOutputTokens: 1024,
          supportsImages: false,
          supportsTools: false
        }
      ];
    },
    /** Grok uses the OpenAI-compatible tool format. */
    tools: { format: "openai" }
  },
  image: {
    createProvider: () => new GrokImageProvider(),
    /**
     * Grok has specific limitations for image generation prompts.
     */
    getConstraints: () => GROK_IMAGE_CONSTRAINTS,
    getOptionsSchema: () => imageOptionsSchema
  }
});
var qtap_plugin_grok_default = plugin;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  plugin
});
