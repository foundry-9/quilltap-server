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

// plugins/dist/qtap-plugin-openai/index.ts
var qtap_plugin_openai_exports = {};
__export(qtap_plugin_openai_exports, {
  default: () => qtap_plugin_openai_default,
  moderationPlugin: () => moderationPlugin,
  plugin: () => plugin
});
module.exports = __toCommonJS(qtap_plugin_openai_exports);
var import_runtime5 = require("@quilltap/plugin-sdk/runtime");

// plugins/dist/qtap-plugin-openai/provider.ts
var import_runtime = require("@quilltap/plugin-sdk/runtime");
var import_openai_compatible = require("@quilltap/plugin-sdk/openai-compatible");

// plugins/dist/qtap-plugin-openai/base-url.ts
var OPENAI_API_BASE = "https://api.openai.com/v1";
function openAIBaseUrl(own) {
  return (own?.trim() || process.env.OPENAI_BASE_URL?.trim() || OPENAI_API_BASE).replace(/\/+$/, "");
}

// plugins/dist/qtap-plugin-openai/model-families.ts
var GPT_RE = /^gpt-(\d+)(?:\.(\d+))?(?![\d.])/;
var O_SERIES_RE = /^o(\d+)(?![\d.])/;
function parseOpenAIModelFamily(model) {
  const id = (model ?? "").toLowerCase();
  const gpt = GPT_RE.exec(id);
  if (gpt) {
    return {
      family: "gpt",
      major: Number(gpt[1]),
      minor: gpt[2] !== void 0 ? Number(gpt[2]) : void 0,
      id
    };
  }
  const o = O_SERIES_RE.exec(id);
  if (o) {
    return { family: "o", major: Number(o[1]), id };
  }
  return null;
}
var MIN_CHAT_GPT_MAJOR = 4;
var FIRST_REASONING_GPT_MAJOR = 5;
var FIRST_RETENTION_GPT_MAJOR = 6;
var GPT5_RETENTION_MINORS = /* @__PURE__ */ new Set([1, 2, 5]);
var FIRST_EXPLICIT_CACHE_GPT5_MINOR = 6;
function isOpenAIChatModel(model) {
  const parsed = parseOpenAIModelFamily(model);
  if (!parsed) return false;
  return parsed.family === "o" || parsed.major >= MIN_CHAT_GPT_MAJOR;
}
function isOpenAIReasoningModel(model) {
  const parsed = parseOpenAIModelFamily(model);
  if (!parsed) return false;
  return parsed.family === "o" || parsed.major >= FIRST_REASONING_GPT_MAJOR;
}
function supportsOpenAIExplicitCacheBreakpoints(model) {
  const parsed = parseOpenAIModelFamily(model);
  if (!parsed || parsed.family !== "gpt") return false;
  if (parsed.major === 5) {
    return parsed.minor !== void 0 && parsed.minor >= FIRST_EXPLICIT_CACHE_GPT5_MINOR;
  }
  return parsed.major > 5;
}
function supportsOpenAIExtendedCacheRetention(model) {
  const parsed = parseOpenAIModelFamily(model);
  if (!parsed || parsed.family !== "gpt") return false;
  if (parsed.major === 5) {
    return parsed.minor !== void 0 && GPT5_RETENTION_MINORS.has(parsed.minor);
  }
  return parsed.major >= FIRST_RETENTION_GPT_MAJOR && !parsed.id.includes("chat-latest");
}
function isPromptCacheControlRejection(error) {
  if (!error || typeof error !== "object") return false;
  const status = error.status;
  if (status !== void 0 && status !== 400) return false;
  const message = error instanceof Error ? error.message : String(error.message ?? "");
  const param = error.param;
  const pattern = /prompt_cache_(retention|options|breakpoint)/i;
  return typeof param === "string" && pattern.test(param) || pattern.test(message);
}

// plugins/dist/qtap-plugin-openai/cache-breakpoints.ts
var BREAKPOINT = { mode: "explicit" };
var MAX_HISTORY_BREAKPOINTS = 48;
var MARKABLE_BLOCK_TYPES = /* @__PURE__ */ new Set(["input_text", "input_image", "input_file"]);
function isMessage(item, role) {
  const m = item;
  if (m.type !== void 0 && m.type !== "message") return false;
  if (role) return m.role === role;
  return m.role === "user" || m.role === "developer";
}
function isFunctionCallOutput(item) {
  return item.type === "function_call_output";
}
function isMarkable(item) {
  return isMessage(item) || isFunctionCallOutput(item);
}
function liftString(value) {
  return typeof value === "string" && value.length > 0 ? [{ type: "input_text", text: value }] : value;
}
function markBlocks(blocks) {
  if (!Array.isArray(blocks) || blocks.length === 0) return null;
  const last = blocks[blocks.length - 1];
  if (!last || !MARKABLE_BLOCK_TYPES.has(last.type ?? "")) return null;
  return [...blocks.slice(0, -1), { ...last, prompt_cache_breakpoint: BREAKPOINT }];
}
function markItem(input, index) {
  const item = input[index];
  if (isFunctionCallOutput(item)) {
    const output = markBlocks(item.output);
    if (!output) return false;
    input[index] = { ...item, output };
    return true;
  }
  const content = markBlocks(item.content);
  if (!content) return false;
  input[index] = { ...item, content };
  return true;
}
function applyOpenAICacheBreakpoints(input) {
  if (input.length === 0) return 0;
  for (let i = 0; i < input.length; i++) {
    const item = input[i];
    if (isFunctionCallOutput(item)) {
      input[i] = { ...item, output: liftString(item.output) };
    } else if (isMessage(item, "developer")) {
      input[i] = { ...item, content: liftString(item.content) };
    }
  }
  let leadingDeveloperEnd = -1;
  while (leadingDeveloperEnd + 1 < input.length && isMessage(input[leadingDeveloperEnd + 1], "developer")) {
    leadingDeveloperEnd++;
  }
  let latestUser = -1;
  for (let i = input.length - 1; i >= 0; i--) {
    if (isMessage(input[i], "user")) {
      latestUser = i;
      break;
    }
  }
  const toolLoopAfterLatestUser = latestUser >= 0 && input.slice(latestUser + 1).some((item) => isFunctionCallOutput(item));
  const history = [];
  for (let i = leadingDeveloperEnd + 1; i < input.length; i++) {
    if (!isMarkable(input[i])) continue;
    if (i === latestUser && !toolLoopAfterLatestUser) continue;
    history.push(i);
  }
  const chosen = [];
  if (leadingDeveloperEnd >= 0) chosen.push(leadingDeveloperEnd);
  chosen.push(...history.slice(-MAX_HISTORY_BREAKPOINTS));
  let placed = 0;
  for (const index of chosen) {
    if (markItem(input, index)) placed++;
  }
  if (placed === 0 && latestUser >= 0 && markItem(input, latestUser)) placed++;
  return placed;
}
function stripBreakpoints(input) {
  if (!Array.isArray(input)) return input;
  const strip = (blocks) => Array.isArray(blocks) ? blocks.map((block) => {
    if (!block || typeof block !== "object" || !("prompt_cache_breakpoint" in block)) return block;
    const { prompt_cache_breakpoint: _dropped, ...rest } = block;
    return rest;
  }) : blocks;
  return input.map((item) => {
    if (!item || typeof item !== "object") return item;
    const record = item;
    if (Array.isArray(record.content)) return { ...record, content: strip(record.content) };
    if (Array.isArray(record.output)) return { ...record, output: strip(record.output) };
    return item;
  });
}
function stripPromptCacheControls(requestParams) {
  const {
    prompt_cache_retention: _retention,
    prompt_cache_options: _options,
    ...rest
  } = requestParams;
  return { ...rest, input: stripBreakpoints(rest.input) };
}

// plugins/dist/qtap-plugin-openai/provider.ts
var logger = (0, import_runtime.createPluginLogger)("qtap-plugin-openai");
var OPENAI_SUPPORTED_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp"
];
var OpenAIProvider = class {
  constructor() {
    this.supportsFileAttachments = true;
    this.supportedMimeTypes = OPENAI_SUPPORTED_MIME_TYPES;
    this.supportsWebSearch = true;
  }
  /**
   * Format messages from LLMMessage format to Responses API input format.
   * The first system message is extracted as top-level instructions.
   * Additional system messages become 'developer' role messages.
   */
  formatMessagesForResponsesAPI(messages) {
    const sent = [];
    const failed = [];
    let instructions;
    const inputMessages = [];
    for (const msg of messages) {
      if (msg.role === "system" && instructions === void 0) {
        instructions = msg.content;
      } else {
        inputMessages.push(msg);
      }
    }
    const input = [];
    for (const msg of inputMessages) {
      if (msg.role === "system") {
        input.push({
          type: "message",
          role: "developer",
          content: msg.content
        });
        continue;
      }
      if (msg.role === "tool") {
        if (msg.toolCallId) {
          input.push({
            type: "function_call_output",
            call_id: msg.toolCallId,
            output: msg.content
          });
        } else {
          logger.debug("Skipping tool message without toolCallId", {
            context: "OpenAIProvider.formatMessagesForResponsesAPI"
          });
        }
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
          if (!this.supportedMimeTypes.includes(attachment.mimeType)) {
            failed.push({
              id: attachment.id,
              error: `Unsupported file type: ${attachment.mimeType}. OpenAI supports: ${this.supportedMimeTypes.join(", ")}`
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
          content.push({
            type: "input_image",
            image_url: `data:${attachment.mimeType};base64,${attachment.data}`,
            detail: "auto"
          });
          sent.push(attachment.id);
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
    return { input, instructions, attachmentResults: { sent, failed } };
  }
  /**
   * Convert Chat Completions-format tools to Responses API function tools
   */
  formatToolsForResponsesAPI(tools) {
    if (!tools || tools.length === 0) return [];
    return tools.map((tool) => {
      const chatTool = tool;
      const fn = chatTool.function;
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
   * Build raw response object compatible with Chat Completions format.
   * This ensures the streaming service, tool call parser, Inspector,
   * and chat log storage all continue to work without changes.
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
      logger.debug("OpenAI: dropped tool calls with no function name", {
        context: "OpenAIProvider.buildRawResponse",
        dropped: nameless
      });
    }
    const refusal = this.refusalOf(response);
    if (refusal.refused) {
      logger.debug("Provider refused; its sentence travels on the raw response", {
        context: "OpenAIProvider.buildRawResponse",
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
          content: this.extractOutputText(response),
          tool_calls: toolCalls.length > 0 ? toolCalls : void 0,
          // The provider's own sentence when it refused, where OpenAI's chat
          // shape keeps it — beside the reply, never in it: the host reads a
          // stated refusal only on an empty reply (#640).
          refusal: refusal.text || void 0
        },
        // The real reason, not a guess: `content_filter` on an incomplete
        // response and `refusal` on a refused one are what tell the host a
        // moderation stop from an empty body. Streaming and non-streaming
        // both build their raw response here, so both carry it.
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
   * The reply text of a Responses API response. The SDK adds `output_text`
   * only to non-streamed responses; the final response of a stream has none,
   * so the text is read from the message items' `output_text` parts when the
   * convenience field is absent or empty (as Grok's provider does).
   */
  extractOutputText(response) {
    if (typeof response.output_text === "string" && response.output_text) {
      return response.output_text;
    }
    let text = "";
    for (const item of response.output) {
      if (item.type === "message") {
        for (const part of item.content) {
          if (part.type === "output_text") text += part.text;
        }
      }
    }
    return text;
  }
  /**
   * The Responses API `tool_choice` for the caller's `toolChoice`: the string
   * modes pass through; a named function moves its name up a level
   * (`{ type: 'function', name }`, not Chat Completions' nested `function`).
   */
  toResponsesToolChoice(toolChoice) {
    if (typeof toolChoice === "string") return toolChoice;
    return { type: "function", name: toolChoice.function.name };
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
   * Build the text format configuration for structured output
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
   * Build the common request parameters shared between sendMessage and streamMessage
   */
  buildBaseRequestParams(params, input, instructions) {
    const isReasoning = isOpenAIReasoningModel(params.model);
    const requestParams = {
      model: params.model,
      input,
      store: false,
      max_output_tokens: params.maxTokens ?? 4096
    };
    if (instructions) {
      requestParams.instructions = instructions;
    }
    if (!isReasoning) {
      requestParams.top_p = params.topP ?? 1;
      if (params.temperature !== void 0) {
        requestParams.temperature = params.temperature;
      }
    } else {
      if (!params.strictMaxTokens) {
        const minTokensForReasoning = 4096;
        if ((params.maxTokens ?? 0) < minTokensForReasoning) {
          requestParams.max_output_tokens = minTokensForReasoning;
        }
        const reasoningEffort = params.profileParameters?.reasoningEffort;
        const includeSummary = params.profileParameters?.reasoningSummary === true;
        if (typeof reasoningEffort === "string" && ["minimal", "low", "medium", "high"].includes(reasoningEffort)) {
          requestParams.reasoning = includeSummary ? { effort: reasoningEffort, summary: "auto" } : { effort: reasoningEffort };
        } else if (includeSummary) {
          requestParams.reasoning = { summary: "auto" };
        }
      } else {
        requestParams.reasoning = { effort: "low" };
      }
    }
    const tools = [];
    if (params.webSearchEnabled) {
      tools.push({ type: "web_search_preview" });
      requestParams.include = ["web_search_call.action.sources"];
    }
    if (params.tools && params.tools.length > 0) {
      tools.push(...this.formatToolsForResponsesAPI(params.tools));
    }
    if (tools.length > 0) {
      requestParams.tools = tools;
      if (params.toolChoice) {
        requestParams.tool_choice = this.toResponsesToolChoice(params.toolChoice);
        logger.debug("Tool choice set by the caller", {
          context: "OpenAIProvider.buildBaseRequestParams",
          toolChoice: requestParams.tool_choice
        });
      }
    }
    const textConfig = this.buildTextConfig(params.responseFormat) ?? {};
    const verbosity = params.profileParameters?.verbosity;
    if (typeof verbosity === "string" && ["low", "medium", "high"].includes(verbosity)) {
      textConfig.verbosity = verbosity;
    }
    if (Object.keys(textConfig).length > 0) {
      requestParams.text = textConfig;
    }
    const hasCacheKey = typeof params.cacheKey === "string" && params.cacheKey.length > 0;
    if (hasCacheKey) {
      requestParams.prompt_cache_key = params.cacheKey;
    }
    if (supportsOpenAIExplicitCacheBreakpoints(params.model)) {
      const placed = applyOpenAICacheBreakpoints(input);
      if (placed > 0) {
        requestParams.prompt_cache_options = { mode: "explicit" };
      }
      logger.debug("Placed explicit prompt-cache breakpoints", {
        context: "OpenAIProvider.buildBaseRequestParams",
        model: params.model,
        breakpoints: placed,
        inputItems: input.length
      });
    } else if (hasCacheKey && supportsOpenAIExtendedCacheRetention(params.model)) {
      requestParams.prompt_cache_retention = "24h";
    }
    if (params.stop) {
      const stopArr = Array.isArray(params.stop) ? params.stop : [params.stop];
      if (stopArr.length > 0) {
        requestParams.stop = stopArr;
      }
    }
    return requestParams;
  }
  /**
   * Quilltap's usage from a Responses API usage block. OpenAI folds
   * `cached_tokens` into `input_tokens`; `normalizeCacheUsage` takes the
   * cache reads out of prompt and total (so cached input is not charged
   * against budgets or cost) and reports them in `cacheUsage` for display.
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
   * Build LLMResponse from a Responses API response
   */
  buildLLMResponse(response, attachmentResults) {
    const { usage, cacheUsage } = this.usageOf(response);
    let reasoningContent = "";
    for (const item of response.output) {
      if (item.type === "reasoning") {
        const summaryArr = item.summary;
        if (Array.isArray(summaryArr)) {
          for (const part of summaryArr) {
            if (part.type === "summary_text" && part.text) {
              reasoningContent += part.text;
            }
          }
        }
      }
    }
    return {
      content: this.extractOutputText(response),
      finishReason: this.getFinishReason(response),
      usage,
      raw: this.buildRawResponse(response),
      attachmentResults,
      ...cacheUsage ? { cacheUsage } : {},
      ...reasoningContent ? { reasoningContent } : {}
    };
  }
  async createResponse(client, requestParams) {
    try {
      return await client.responses.create(requestParams);
    } catch (error) {
      const withControls = requestParams;
      const hasControls = withControls.prompt_cache_retention !== void 0 || withControls.prompt_cache_options !== void 0;
      if (!hasControls || !isPromptCacheControlRejection(error)) {
        throw error;
      }
      logger.warn("Model rejected a prompt-cache control; retrying without cache controls", {
        context: "OpenAIProvider.createResponse",
        model: requestParams.model,
        error: error instanceof Error ? error.message : String(error)
      });
      return await client.responses.create(stripPromptCacheControls(requestParams));
    }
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
    return new Error(`OpenAI API error: ${error?.message || "the response failed"}`);
  }
  async sendMessage(params, apiKey) {
    const client = (0, import_openai_compatible.openAIClient)({ apiKey, baseURL: openAIBaseUrl(), call: { requestTimeoutMs: params.requestTimeoutMs } });
    const { input, instructions, attachmentResults } = this.formatMessagesForResponsesAPI(params.messages);
    const baseParams = this.buildBaseRequestParams(params, input, instructions);
    const requestParams = {
      ...baseParams,
      stream: false
    };
    const response = await this.createResponse(client, requestParams);
    if (response.error) {
      throw this.failedResponseError(response.error, "OpenAIProvider.sendMessage");
    }
    return this.buildLLMResponse(response, attachmentResults);
  }
  async *streamMessage(params, apiKey) {
    const client = (0, import_openai_compatible.openAIClient)({ apiKey, baseURL: openAIBaseUrl(), call: { requestTimeoutMs: params.requestTimeoutMs } });
    const { input, instructions, attachmentResults } = this.formatMessagesForResponsesAPI(params.messages);
    const baseParams = this.buildBaseRequestParams(params, input, instructions);
    const requestParams = {
      ...baseParams,
      stream: true
    };
    const stream = await this.createResponse(client, requestParams);
    let finalResponse = null;
    let streamReasoning = "";
    for await (const event of stream) {
      if (event.type === "response.output_text.delta") {
        yield {
          content: event.delta,
          done: false
        };
      } else if (event.type === "response.reasoning_summary_text.delta") {
        streamReasoning += event.delta;
        yield { content: "", done: false, reasoningContent: streamReasoning };
      } else if (event.type === "response.failed") {
        throw this.failedResponseError(event.response.error, "OpenAIProvider.streamMessage");
      } else if (event.type === "error") {
        throw this.failedResponseError(event, "OpenAIProvider.streamMessage");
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
        context: "OpenAIProvider.streamMessage"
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
      const client = (0, import_openai_compatible.openAIClient)({ apiKey, baseURL: openAIBaseUrl(), call: "keyCheck" });
      await client.models.list();
      return true;
    } catch (error) {
      logger.error("OpenAI API key validation failed", { context: "OpenAIProvider.validateApiKey" }, error instanceof Error ? error : void 0);
      return false;
    }
  }
  async getAvailableModels(apiKey) {
    try {
      const client = (0, import_openai_compatible.openAIClient)({ apiKey, baseURL: openAIBaseUrl(), call: "modelList" });
      const models = await client.models.list();
      const chatModels = models.data.filter((m) => isOpenAIChatModel(m.id)).map((m) => m.id).sort();
      return chatModels;
    } catch (error) {
      logger.error("Failed to fetch OpenAI models", { context: "OpenAIProvider.getAvailableModels" }, error instanceof Error ? error : void 0);
      return [];
    }
  }
};

// plugins/dist/qtap-plugin-openai/image-provider.ts
var import_runtime2 = require("@quilltap/plugin-sdk/runtime");
var import_openai_compatible2 = require("@quilltap/plugin-sdk/openai-compatible");

// plugins/dist/qtap-plugin-openai/image-models.ts
var ARBITRARY_SIZE_RULES = {
  /** Both edges must be divisible by this. */
  edgeMultiple: 16,
  /** Longest edge over shortest may not exceed this (1:3 … 3:1). */
  maxAspect: 3,
  /** No edge may exceed the long side of the maximum resolution. */
  maxEdge: 3840,
  /** Total pixels may not exceed the maximum resolution's budget. */
  maxPixels: 3840 * 2160,
  /** Above this many pixels the docs call the resolution experimental. */
  experimentalAbovePixels: 2560 * 1440
};
var GPT_IMAGE_STANDARD_SIZES = ["auto", "1024x1024", "1536x1024", "1024x1536"];
var GPT_IMAGE_WIDE_SIZES = [
  "auto",
  "1024x1024",
  "1536x1024",
  "1024x1536",
  "1792x1024",
  "1024x1792",
  "1920x1088",
  "1088x1920",
  "2048x2048",
  "2560x1440",
  "1440x2560",
  "3840x2160",
  "2160x3840"
];
var GPT_IMAGE_QUALITIES = ["auto", "low", "medium", "high"];
var GPT_IMAGE_25_QUALITIES = ["auto", "low", "medium", "high", "xhigh", "max"];
var OPENAI_IMAGE_MODELS = [
  {
    id: "gpt-image-2.5-sunburst",
    name: "GPT Image 2.5 Sunburst",
    gptImage: true,
    qualities: GPT_IMAGE_25_QUALITIES,
    sizes: GPT_IMAGE_WIDE_SIZES,
    arbitrarySizes: true,
    supportsStyle: false,
    maxN: 10
  },
  {
    id: "gpt-image-2.5-flare",
    name: "GPT Image 2.5 Flare",
    gptImage: true,
    qualities: GPT_IMAGE_25_QUALITIES,
    sizes: GPT_IMAGE_WIDE_SIZES,
    arbitrarySizes: true,
    supportsStyle: false,
    maxN: 10
  },
  {
    id: "gpt-image-2",
    name: "GPT Image 2",
    gptImage: true,
    qualities: GPT_IMAGE_QUALITIES,
    sizes: GPT_IMAGE_WIDE_SIZES,
    arbitrarySizes: true,
    supportsStyle: false,
    maxN: 10
  },
  {
    id: "gpt-image-1.5",
    name: "GPT Image 1.5",
    gptImage: true,
    qualities: GPT_IMAGE_QUALITIES,
    sizes: GPT_IMAGE_STANDARD_SIZES,
    arbitrarySizes: false,
    supportsStyle: false,
    maxN: 10
  },
  {
    id: "gpt-image-1-mini",
    name: "GPT Image 1 Mini",
    gptImage: true,
    qualities: GPT_IMAGE_QUALITIES,
    sizes: GPT_IMAGE_STANDARD_SIZES,
    arbitrarySizes: false,
    supportsStyle: false,
    maxN: 10
  },
  {
    id: "gpt-image-1",
    name: "GPT Image 1",
    gptImage: true,
    qualities: GPT_IMAGE_QUALITIES,
    sizes: GPT_IMAGE_STANDARD_SIZES,
    arbitrarySizes: false,
    supportsStyle: false,
    maxN: 10
  },
  {
    id: "dall-e-3",
    name: "DALL\xB7E 3",
    gptImage: false,
    qualities: ["standard", "hd"],
    sizes: ["1024x1024", "1792x1024", "1024x1792"],
    arbitrarySizes: false,
    supportsStyle: true,
    maxN: 1
  },
  {
    id: "dall-e-2",
    name: "DALL\xB7E 2",
    gptImage: false,
    qualities: ["standard"],
    sizes: ["256x256", "512x512", "1024x1024"],
    arbitrarySizes: false,
    supportsStyle: false,
    maxN: 10
  }
];
var OPENAI_IMAGE_MODEL_IDS = OPENAI_IMAGE_MODELS.map((m) => m.id);
function findImageModel(model) {
  if (!model) {
    return void 0;
  }
  const exact = OPENAI_IMAGE_MODELS.find((m) => m.id === model);
  if (exact) {
    return exact;
  }
  return OPENAI_IMAGE_MODELS.filter((m) => model.startsWith(m.id)).sort(
    (a, b) => b.id.length - a.id.length
  )[0];
}
function isGptImageModel(model) {
  return findImageModel(model)?.gptImage ?? (model ?? "").startsWith("gpt-image-");
}
function parseSize(size) {
  const match = /^(\d+)x(\d+)$/.exec(size.trim());
  if (!match) {
    return void 0;
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    return void 0;
  }
  return { width, height };
}
function checkArbitrarySize(size) {
  const parsed = parseSize(size);
  if (!parsed) {
    return { ok: false, reason: "not a WIDTHxHEIGHT value" };
  }
  const { width, height } = parsed;
  const { edgeMultiple, maxAspect, maxEdge, maxPixels } = ARBITRARY_SIZE_RULES;
  if (width % edgeMultiple !== 0 || height % edgeMultiple !== 0) {
    return { ok: false, reason: `both edges must be divisible by ${edgeMultiple}` };
  }
  if (Math.max(width, height) / Math.min(width, height) > maxAspect) {
    return { ok: false, reason: `aspect ratio must be between 1:${maxAspect} and ${maxAspect}:1` };
  }
  if (width > maxEdge || height > maxEdge) {
    return { ok: false, reason: `no edge may exceed ${maxEdge}px` };
  }
  if (width * height > maxPixels) {
    return { ok: false, reason: `total pixels may not exceed ${maxPixels}` };
  }
  return { ok: true };
}
function mimeTypeForFormat(format) {
  switch (format) {
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    default:
      return "image/png";
  }
}

// plugins/dist/qtap-plugin-openai/image-provider.ts
var logger2 = (0, import_runtime2.createPluginLogger)("qtap-plugin-openai");
function toOpenAIImageModerationError(error) {
  return (0, import_runtime2.toModerationRejection)(error, {
    pluginName: "qtap-plugin-openai",
    providerName: "OpenAI",
    message: "OpenAI refused this image request on content grounds",
    codes: ["moderation_blocked", "content_policy_violation"],
    phrases: ["safety system"]
  });
}
var OUTPUT_FORMATS = ["png", "jpeg", "webp"];
var BACKGROUNDS = ["auto", "transparent", "opaque"];
var MODERATIONS = ["auto", "low"];
var TRANSPARENCY_CAPABLE_FORMATS = ["png", "webp"];
var COMPRESSIBLE_FORMATS = ["jpeg", "webp"];
function readEnum(bag, key, allowed) {
  const raw = bag?.[key];
  if (raw === void 0 || raw === null || raw === "") {
    return void 0;
  }
  if (typeof raw === "string" && allowed.includes(raw)) {
    return raw;
  }
  logger2.warn("Ignoring unsupported OpenAI image parameter value", {
    context: "OpenAIImageProvider.readEnum",
    key,
    value: String(raw),
    allowed: allowed.join(", ")
  });
  return void 0;
}
function readIntInRange(bag, key, min, max) {
  const raw = bag?.[key];
  if (raw === void 0 || raw === null || raw === "") {
    return void 0;
  }
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < min || value > max) {
    logger2.warn("Ignoring out-of-range OpenAI image parameter", {
      context: "OpenAIImageProvider.readIntInRange",
      key,
      value: String(raw),
      min,
      max
    });
    return void 0;
  }
  return value;
}
var OpenAIImageProvider = class {
  constructor() {
    this.provider = "OPENAI";
    this.supportedModels = [...OPENAI_IMAGE_MODEL_IDS];
  }
  isGptImageModel(model) {
    return isGptImageModel(model);
  }
  /**
   * Validate and normalize size for the OpenAI API.
   *
   * GPT Image 2 and both GPT Image 2.5 models take any `WIDTHxHEIGHT` meeting
   * the documented edge, aspect and pixel rules, so those are forwarded as
   * given; everything else is checked against its family's standard list. An
   * unusable size falls back to `1024x1024` — the one size every family
   * supports — and says in the log what was wrong, because silently returning a
   * differently-shaped image is the harder failure to diagnose.
   */
  validateAndNormalizeSize(size, model) {
    if (!size) {
      return "1024x1024";
    }
    const caps = findImageModel(model);
    if (!caps) {
      return size;
    }
    if (caps.sizes.includes(size)) {
      return size;
    }
    if (caps.arbitrarySizes) {
      const check = checkArbitrarySize(size);
      if (check.ok) {
        const parsed = parseSize(size);
        if (parsed.width * parsed.height > ARBITRARY_SIZE_RULES.experimentalAbovePixels) {
          logger2.debug("Requesting an experimental OpenAI image resolution", {
            context: "OpenAIImageProvider.validateAndNormalizeSize",
            model,
            size
          });
        }
        return size;
      }
      logger2.warn("Falling back to 1024x1024: unsupported OpenAI image size", {
        context: "OpenAIImageProvider.validateAndNormalizeSize",
        model,
        size,
        reason: check.reason
      });
      return "1024x1024";
    }
    logger2.warn("Falling back to 1024x1024: size not supported by this OpenAI model", {
      context: "OpenAIImageProvider.validateAndNormalizeSize",
      model,
      size,
      supported: caps.sizes.join(", ")
    });
    return "1024x1024";
  }
  /**
   * Pick the quality tier to send, given what the selected family accepts.
   *
   * The tiers are family-specific — `xhigh` and `max` are GPT Image 2.5's alone,
   * and `hd` is DALL·E 3's — so a profile carrying a tier the chosen model does
   * not know is dropped rather than forwarded into a 400. GPT Image sends
   * nothing when unset (the API's own `auto` default applies); DALL·E keeps its
   * historical `standard` default.
   */
  resolveQuality(quality, model) {
    const caps = findImageModel(model);
    const isGptImage = this.isGptImageModel(model);
    if (!quality) {
      return isGptImage ? void 0 : "standard";
    }
    if (!caps) {
      return quality;
    }
    if (caps.qualities.includes(quality)) {
      return quality;
    }
    logger2.warn("Ignoring quality tier unsupported by this OpenAI model", {
      context: "OpenAIImageProvider.resolveQuality",
      model,
      quality,
      supported: caps.qualities.join(", ")
    });
    return isGptImage ? void 0 : "standard";
  }
  async generateImage(params, apiKey) {
    const client = (0, import_openai_compatible2.openAIClient)({ apiKey, baseURL: openAIBaseUrl(), call: "image" });
    const modelName = params.model ?? "dall-e-3";
    const caps = findImageModel(modelName);
    const isGptImage = this.isGptImageModel(modelName);
    const bag = params.profileParameters;
    const requestedN = params.n ?? 1;
    const n = caps ? Math.min(Math.max(requestedN, 1), caps.maxN) : requestedN;
    if (n !== requestedN) {
      logger2.warn("Capping image count to the model maximum", {
        context: "OpenAIImageProvider.generateImage",
        model: modelName,
        requested: requestedN,
        capped: n
      });
    }
    const requestParams = {
      model: params.model,
      prompt: params.prompt,
      n
    };
    if (!isGptImage) {
      requestParams.response_format = "b64_json";
    }
    requestParams.size = this.validateAndNormalizeSize(params.size, modelName);
    const quality = this.resolveQuality(params.quality, modelName);
    if (quality !== void 0) {
      requestParams.quality = quality;
    }
    if (caps ? caps.supportsStyle : !isGptImage) {
      requestParams.style = params.style ?? "vivid";
    }
    let outputFormat;
    if (isGptImage) {
      outputFormat = readEnum(bag, "output_format", OUTPUT_FORMATS);
      const background = readEnum(bag, "background", BACKGROUNDS);
      const moderation = readEnum(bag, "moderation", MODERATIONS);
      const outputCompression = readIntInRange(bag, "output_compression", 0, 100);
      if (background !== void 0) {
        if (background === "transparent" && outputFormat !== void 0 && !TRANSPARENCY_CAPABLE_FORMATS.includes(outputFormat)) {
          logger2.warn("Forcing PNG output: a transparent background needs png or webp", {
            context: "OpenAIImageProvider.generateImage",
            model: modelName,
            requestedFormat: outputFormat
          });
          outputFormat = "png";
        }
        requestParams.background = background;
      }
      if (outputFormat !== void 0) {
        requestParams.output_format = outputFormat;
      }
      if (outputCompression !== void 0) {
        if (outputFormat !== void 0 && COMPRESSIBLE_FORMATS.includes(outputFormat)) {
          requestParams.output_compression = outputCompression;
        } else {
          logger2.debug("Dropping output_compression: it applies only to jpeg and webp", {
            context: "OpenAIImageProvider.generateImage",
            model: modelName,
            outputFormat: outputFormat ?? "png (default)"
          });
        }
      }
      if (moderation !== void 0) {
        requestParams.moderation = moderation;
      }
    }
    logger2.debug("Calling OpenAI Images API", {
      context: "OpenAIImageProvider.generateImage",
      model: modelName,
      size: requestParams.size,
      quality: requestParams.quality ?? "(model default)",
      background: requestParams.background ?? "(model default)",
      outputFormat: requestParams.output_format ?? "(model default)",
      outputCompression: requestParams.output_compression ?? "(model default)",
      moderation: requestParams.moderation ?? "(model default)",
      n
    });
    let response;
    try {
      response = await client.images.generate(
        requestParams
      );
    } catch (error) {
      const mapped = toOpenAIImageModerationError(error);
      if (mapped !== error) {
        logger2.info("OpenAI Images API refused the request on content grounds", {
          context: "OpenAIImageProvider.generateImage",
          model: modelName,
          providerReason: mapped.providerReason
        });
      }
      throw mapped;
    }
    if (!response.data || !Array.isArray(response.data)) {
      logger2.error("Invalid response from OpenAI Images API", { context: "OpenAIImageProvider.generateImage" });
      throw new Error("Invalid response from OpenAI Images API");
    }
    const mimeType = mimeTypeForFormat(outputFormat);
    const images = [];
    for (const img of response.data) {
      if (!img.b64_json && img.url) {
        const downloaded = await (0, import_runtime2.downloadImage)(img.url, { label: "OpenAI" });
        images.push({ data: downloaded.data, mimeType: downloaded.mimeType, revisedPrompt: img.revised_prompt });
        continue;
      }
      images.push({ data: img.b64_json || "", mimeType, revisedPrompt: img.revised_prompt });
    }
    return { images, raw: response };
  }
  async validateApiKey(apiKey) {
    try {
      const client = (0, import_openai_compatible2.openAIClient)({ apiKey, baseURL: openAIBaseUrl(), call: "keyCheck" });
      await client.models.list();
      return true;
    } catch (error) {
      logger2.error("OpenAI API key validation failed for image generation", { context: "OpenAIImageProvider.validateApiKey" }, error instanceof Error ? error : void 0);
      return false;
    }
  }
  /**
   * List image-generation models.
   *
   * Without an API key this is the curated static list. With a key, GET
   * /v1/models is queried and filtered to the Images-API families
   * (`dall-e-*`, `gpt-image-*`) — the endpoint reflects what the account can
   * actually reach (e.g. gpt-image models gated behind org verification), so
   * the filtered list is the honest answer. Throws on transport failure or an
   * empty result so the caller can fall back to `supportedModels` and label
   * the list as built-in rather than live.
   */
  async getAvailableModels(apiKey) {
    if (!apiKey) {
      return [...this.supportedModels];
    }
    const client = (0, import_openai_compatible2.openAIClient)({ apiKey, baseURL: openAIBaseUrl(), call: "modelList" });
    const response = await client.models.list();
    const imageModels = response.data.map((m) => m.id).filter((id) => /^(dall-e|gpt-image)/.test(id)).sort();
    if (imageModels.length === 0) {
      throw new Error("OpenAI /v1/models listed no image-generation models for this API key");
    }
    logger2.debug("Discovered OpenAI image-generation models", {
      context: "OpenAIImageProvider.getAvailableModels",
      count: imageModels.length
    });
    return imageModels;
  }
};

// plugins/dist/qtap-plugin-openai/embedding-provider.ts
var import_runtime3 = require("@quilltap/plugin-sdk/runtime");
function createOpenAIEmbeddingProvider(baseUrl) {
  return (0, import_runtime3.createOpenAIStyleEmbeddingProvider)({
    providerName: "OpenAI",
    pluginName: "qtap-plugin-openai",
    baseUrl: openAIBaseUrl(baseUrl),
    listModels: {
      path: "/models",
      filter: (id) => id.includes("embedding"),
      fallbackModelIds: []
    }
  });
}

// plugins/dist/qtap-plugin-openai/image-options-schema.ts
var MODEL_DEFAULT = { value: "", label: "(model default)" };
var QUALITY_LABELS = {
  auto: "Auto \u2014 the model chooses",
  low: "Low \u2014 fastest and cheapest",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max \u2014 the finest the model offers",
  standard: "Standard",
  hd: "HD \u2014 finer detail"
};
var QUALITY_DESCRIPTIONS = {
  xhigh: "GPT Image 2.5 only. Slower and dearer than High.",
  max: "GPT Image 2.5 only. The slowest and most expensive tier."
};
function sizeLabel(size) {
  if (size === "auto") {
    return "Auto \u2014 the model chooses the shape";
  }
  const parsed = parseSize(size);
  if (!parsed) {
    return size;
  }
  const { width, height } = parsed;
  const shape = width === height ? "Square" : width > height ? "Landscape" : "Portrait";
  return `${shape} (${width}\xD7${height})`;
}
function sizeDescription(size) {
  const parsed = parseSize(size);
  if (!parsed) {
    return void 0;
  }
  return parsed.width * parsed.height > ARBITRARY_SIZE_RULES.experimentalAbovePixels ? "Experimental resolution \u2014 slower, and the model may decline it." : void 0;
}
function qualityField(caps) {
  return {
    key: "quality",
    label: "Quality",
    type: "enum",
    default: "",
    helpText: caps.qualities.includes("max") ? "How much effort the model spends on the image. Extra High and Max are GPT Image 2.5\u2019s premium tiers \u2014 sharper detail, at a higher price and a longer wait." : "How much effort the model spends on the image. Higher tiers cost more and take longer.",
    enumValues: [
      MODEL_DEFAULT,
      ...caps.qualities.map((q) => ({
        value: q,
        label: QUALITY_LABELS[q],
        ...QUALITY_DESCRIPTIONS[q] ? { description: QUALITY_DESCRIPTIONS[q] } : {}
      }))
    ]
  };
}
function sizeField(caps) {
  return {
    key: "size",
    label: "Default Size",
    type: "enum",
    default: "",
    helpText: caps.arbitrarySizes ? `Default dimensions for this profile. This model also accepts any size whose edges divide by ${ARBITRARY_SIZE_RULES.edgeMultiple}, at an aspect ratio between 1:${ARBITRARY_SIZE_RULES.maxAspect} and ${ARBITRARY_SIZE_RULES.maxAspect}:1, up to ${ARBITRARY_SIZE_RULES.maxEdge}\xD72160 \u2014 the list below is a selection, not the limit. Asking for a portrait or landscape image in chat overrides this.` : "Default dimensions for this profile. Asking for a portrait or landscape image in chat overrides this.",
    enumValues: [
      MODEL_DEFAULT,
      ...caps.sizes.map((s) => {
        const description = sizeDescription(s);
        return { value: s, label: sizeLabel(s), ...description ? { description } : {} };
      })
    ]
  };
}
var STYLE_FIELD = {
  key: "style",
  label: "Style",
  type: "enum",
  default: "",
  helpText: "DALL\xB7E 3 only. Vivid leans dramatic and hyper-real; Natural is more restrained.",
  enumValues: [
    MODEL_DEFAULT,
    { value: "vivid", label: "Vivid \u2014 dramatic, hyper-real" },
    { value: "natural", label: "Natural \u2014 realistic, less exaggerated" }
  ]
};
var BACKGROUND_FIELD = {
  key: "background",
  label: "Background",
  type: "enum",
  default: "",
  helpText: "Transparent backgrounds need a PNG or WebP output format; ask for one with JPEG selected and the format is switched to PNG so the transparency survives.",
  enumValues: [
    MODEL_DEFAULT,
    { value: "auto", label: "Auto \u2014 the model chooses" },
    { value: "opaque", label: "Opaque \u2014 always a filled background" },
    { value: "transparent", label: "Transparent \u2014 cut-out subject" }
  ]
};
var OUTPUT_FORMAT_FIELD = {
  key: "output_format",
  label: "Output Format",
  type: "enum",
  default: "",
  helpText: "The file format the model returns. PNG is the default and the safest for transparency.",
  enumValues: [
    MODEL_DEFAULT,
    { value: "png", label: "PNG \u2014 lossless, supports transparency" },
    { value: "webp", label: "WebP \u2014 smaller, supports transparency" },
    { value: "jpeg", label: "JPEG \u2014 smallest, no transparency" }
  ]
};
var OUTPUT_COMPRESSION_FIELD = {
  key: "output_compression",
  label: "Output Compression",
  type: "number",
  helpText: "Compression level from 0 to 100, applied only when the output format is WebP or JPEG. Higher keeps more detail; the model defaults to 100. Ignored for PNG."
};
var MODERATION_FIELD = {
  key: "moderation",
  label: "Moderation",
  type: "enum",
  default: "",
  helpText: "OpenAI's own content filter for GPT Image models. Low is less restrictive; it does not disable filtering, and OpenAI's usage policies still apply.",
  enumValues: [
    MODEL_DEFAULT,
    { value: "auto", label: "Auto \u2014 OpenAI\u2019s standard filtering" },
    { value: "low", label: "Low \u2014 less restrictive" }
  ]
};
function getOpenAIImageOptionsSchema(modelName) {
  const caps = findImageModel(modelName) ?? OPENAI_IMAGE_MODELS[0];
  const fields = [qualityField(caps), sizeField(caps)];
  if (caps.supportsStyle) {
    fields.push(STYLE_FIELD);
  }
  const groups = [
    { title: "Image Parameters", fields }
  ];
  if (caps.gptImage) {
    groups.push({
      title: "GPT Image Output",
      helpText: "Parameters the GPT Image families accept. DALL\xB7E models ignore this section because it is not offered for them.",
      fields: [
        BACKGROUND_FIELD,
        OUTPUT_FORMAT_FIELD,
        OUTPUT_COMPRESSION_FIELD,
        MODERATION_FIELD
      ]
    });
  }
  return { groups };
}

// plugins/dist/qtap-plugin-openai/moderation-provider.ts
var import_runtime4 = require("@quilltap/plugin-sdk/runtime");
var logger3 = (0, import_runtime4.createPluginLogger)("qtap-plugin-openai:moderation");
async function postModeration(input, apiKey, baseUrl) {
  const url = `${openAIBaseUrl(baseUrl)}/moderations`;
  logger3.debug("OpenAI moderation request", { context: "postModeration", url, chars: input.length });
  const deadline = (0, import_runtime4.callSignal)("moderation");
  try {
    return await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`,
        "User-Agent": (0, import_runtime4.getQuilltapUserAgent)()
      },
      body: JSON.stringify({ input }),
      signal: deadline
    });
  } catch (error) {
    throw describeTimeout(error);
  }
}
function describeTimeout(error) {
  if (error?.name !== "TimeoutError") return error;
  const timeoutMs = (0, import_runtime4.callBudgetMs)("moderation");
  logger3.warn("OpenAI moderation timed out", { context: "postModeration", timeoutMs });
  return new Error(`OpenAI moderation did not answer within ${timeoutMs / 1e3} seconds`, { cause: error });
}
var moderationPlugin = {
  metadata: {
    providerName: "OPENAI",
    displayName: "OpenAI Moderation",
    description: "Free content moderation via the OpenAI moderation endpoint",
    abbreviation: "OAI"
  },
  config: {
    requiresApiKey: true,
    apiKeyLabel: "OpenAI API Key",
    requiresBaseUrl: false,
    isFree: true
  },
  moderate: async (content, apiKey, baseUrl) => {
    const response = await postModeration(content, apiKey, baseUrl);
    if (!response.ok) {
      const errorText = await response.text().catch(() => "Unknown error");
      logger3.error("OpenAI moderation API error", {
        status: response.status,
        error: errorText
      });
      throw new Error(`OpenAI moderation API error (${response.status}): ${errorText}`);
    }
    let data;
    try {
      data = await response.json();
    } catch (error) {
      throw describeTimeout(error);
    }
    if (!data.results || data.results.length === 0) {
      logger3.warn("OpenAI moderation returned no result", { context: "moderationPlugin.moderate" });
      throw new Error("OpenAI moderation returned no result");
    }
    const result = data.results[0];
    const categories = [];
    for (const [category, flagged] of Object.entries(result.categories)) {
      const score = result.category_scores[category] ?? 0;
      categories.push({
        category,
        flagged,
        score
      });
    }
    return {
      flagged: result.flagged,
      categories
    };
  },
  validateApiKey: async (apiKey, baseUrl) => {
    try {
      const response = await postModeration("test", apiKey, baseUrl);
      return response.ok;
    } catch {
      return false;
    }
  }
};

// plugins/dist/qtap-plugin-openai/index.ts
var metadata = {
  providerName: "OPENAI",
  displayName: "OpenAI",
  description: "OpenAI GPT models, embeddings and GPT Image generation",
  abbreviation: "OAI"
};
var config = {
  requiresApiKey: true,
  requiresBaseUrl: false,
  apiKeyLabel: "OpenAI API Key"
};
var capabilities = {
  webSearch: true,
  toolUse: true
};
var attachmentSupport = {
  supportsAttachments: true,
  supportedMimeTypes: ["image/jpeg", "image/png", "image/gif", "image/webp"],
  description: "Images only (JPEG, PNG, GIF, WebP)",
  notes: "Images are supported in vision-capable models like GPT-4V and GPT-4o",
  maxBase64Size: 20 * 1024 * 1024
  // 20MB - OpenAI's API limit for images
};
var messageFormat = {
  supportsNameField: true,
  supportedRoles: ["user", "assistant"],
  maxNameLength: 64
};
var cheapModels = {
  defaultModel: "gpt-4o-mini",
  recommendedModels: ["gpt-4o-mini", "gpt-3.5-turbo"]
};
var optionsSchema = {
  groups: [
    {
      title: "OpenAI Options",
      fields: [
        {
          key: "verbosity",
          label: "Verbosity",
          type: "enum",
          default: "",
          helpText: "Scales how long and detailed the answer is. Supported on GPT-5 and newer models; older models will ignore it.",
          enumValues: [
            { value: "", label: "(model default)" },
            { value: "low", label: "Low" },
            { value: "medium", label: "Medium" },
            { value: "high", label: "High" }
          ]
        },
        {
          key: "reasoningEffort",
          label: "Reasoning Effort",
          type: "enum",
          default: "",
          helpText: "How hard the model thinks before responding. Applies to reasoning models (o-series, GPT-5); ignored on non-reasoning models. Background tasks always use Low regardless of this setting.",
          enumValues: [
            { value: "", label: "(model default)" },
            { value: "minimal", label: "Minimal" },
            { value: "low", label: "Low" },
            { value: "medium", label: "Medium" },
            { value: "high", label: "High" }
          ]
        }
      ]
    },
    {
      title: "Reasoning",
      helpText: "Request a reasoning summary so the model's thinking can be shown in chat (display only; never re-fed to the model). Only the reasoning OpenAI models (GPT-5, o-series) produce one. OpenAI does not always expose a summary \u2014 if nothing appears, the model simply did not return one.",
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
var plugin = (0, import_runtime5.defineProvider)({
  pluginName: "qtap-plugin-openai",
  metadata,
  config,
  icon: {
    viewBox: "0 0 24 24",
    paths: [
      { d: "M12 2L3 7.5v9L12 22l9-5.5v-9L12 2z", fill: "currentColor" }
    ]
  },
  provider: () => new OpenAIProvider(),
  text: {
    capabilities,
    attachmentSupport,
    messageFormat,
    charsPerToken: 3.5,
    cheapModels,
    defaultContextWindow: 128e3,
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
          id: "gpt-4o",
          name: "GPT-4o",
          contextWindow: 128e3,
          maxOutputTokens: 4096,
          supportsImages: true,
          supportsTools: true
        },
        {
          id: "gpt-4-turbo",
          name: "GPT-4 Turbo",
          contextWindow: 128e3,
          maxOutputTokens: 4096,
          supportsImages: true,
          supportsTools: true
        },
        {
          id: "gpt-4",
          name: "GPT-4",
          contextWindow: 8192,
          maxOutputTokens: 2048,
          supportsImages: false,
          supportsTools: true
        },
        {
          id: "gpt-3.5-turbo",
          name: "GPT-3.5 Turbo",
          contextWindow: 4096,
          maxOutputTokens: 2048,
          supportsImages: false,
          supportsTools: true
        }
      ];
    },
    /**
     * OpenAI is the universal tool format. Some models (e.g. GPT-5) now and
     * then write a tool call out as XML instead of calling it natively.
     */
    tools: { format: "openai" }
  },
  image: {
    createProvider: () => new OpenAIImageProvider(),
    /**
     * Image-profile options, built per model from the capability table: the
     * quality tiers, the size list and the GPT Image extras are the selected
     * model's own, so the editor never offers a knob that model would reject.
     */
    getOptionsSchema: (context) => getOpenAIImageOptionsSchema(context?.modelName),
    /**
     * Statically-declared image generation models with per-model orientation
     * support. Ids, names and size lists come from the capability table in
     * `image-models.ts`; only the orientation mappings are added here.
     *
     * OpenAI is the proof case for model-keyed orientation: gpt-image portrait is
     * 1024x1536, DALL·E 3 portrait is 1024x1792, and DALL·E 2 is square only (its
     * portrait/landscape are omitted so the host degrades to a prompt hint rather
     * than sending a size the API rejects).
     */
    getModels: () => {
      const gptImageOrientation = {
        strategy: "size",
        portrait: { size: "1024x1536", nominalWidth: 1024, nominalHeight: 1536 },
        landscape: { size: "1536x1024", nominalWidth: 1536, nominalHeight: 1024 },
        square: { size: "1024x1024", nominalWidth: 1024, nominalHeight: 1024 }
      };
      const dalle3Orientation = {
        strategy: "size",
        portrait: { size: "1024x1792", nominalWidth: 1024, nominalHeight: 1792 },
        landscape: { size: "1792x1024", nominalWidth: 1792, nominalHeight: 1024 },
        square: { size: "1024x1024", nominalWidth: 1024, nominalHeight: 1024 }
      };
      const dalle2Orientation = {
        strategy: "size",
        // DALL·E 2 supports square only; portrait/landscape intentionally omitted.
        portrait: {},
        landscape: {},
        square: { size: "1024x1024", nominalWidth: 1024, nominalHeight: 1024 }
      };
      const orientationFor = (id) => {
        if (id === "dall-e-3") return dalle3Orientation;
        if (id === "dall-e-2") return dalle2Orientation;
        return gptImageOrientation;
      };
      return OPENAI_IMAGE_MODELS.map((model) => ({
        id: model.id,
        name: model.name,
        supportedSizes: [...model.sizes],
        orientationSupport: orientationFor(model.id)
      }));
    }
  },
  embedding: {
    createProvider: (baseUrl) => createOpenAIEmbeddingProvider(baseUrl),
    /**
     * Embedding models supported by OpenAI.
     */
    getModels: () => {
      return [
        {
          id: "text-embedding-3-small",
          name: "Text Embedding 3 Small",
          dimensions: 1536,
          description: "Smaller, faster, and cheaper. Good for most use cases."
        },
        {
          id: "text-embedding-3-large",
          name: "Text Embedding 3 Large",
          dimensions: 3072,
          description: "Larger model with higher accuracy for complex tasks."
        },
        {
          id: "text-embedding-ada-002",
          name: "Text Embedding Ada 002",
          dimensions: 1536,
          description: "Legacy model. Consider using text-embedding-3-small instead."
        }
      ];
    }
  }
});
var qtap_plugin_openai_default = plugin;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  moderationPlugin,
  plugin
});
