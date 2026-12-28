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

// plugins/dist/qtap-plugin-ollama/index.ts
var qtap_plugin_ollama_exports = {};
__export(qtap_plugin_ollama_exports, {
  default: () => qtap_plugin_ollama_default,
  plugin: () => plugin
});
module.exports = __toCommonJS(qtap_plugin_ollama_exports);
var import_runtime5 = require("@quilltap/plugin-sdk/runtime");

// plugins/dist/qtap-plugin-ollama/provider.ts
var import_runtime3 = require("@quilltap/plugin-sdk/runtime");

// plugins/dist/qtap-plugin-ollama/model-catalog.ts
var import_runtime = require("@quilltap/plugin-sdk/runtime");
var logger = (0, import_runtime.createPluginLogger)("qtap-plugin-ollama");
var SHOW_CONCURRENCY = 4;
function contextLengthOf(modelInfo) {
  if (!modelInfo) return void 0;
  const arch = modelInfo["general.architecture"];
  if (typeof arch !== "string" || !arch) return void 0;
  const value = modelInfo[`${arch}.context_length`];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : void 0;
}
async function installedModelNames(baseUrl) {
  const response = await fetch(`${baseUrl}/api/tags`, {
    method: "GET",
    headers: { "User-Agent": (0, import_runtime.getQuilltapUserAgent)() },
    signal: (0, import_runtime.callSignal)("modelList")
  });
  if (!response.ok) {
    throw new Error(`Ollama /api/tags failed: ${response.status}`);
  }
  const tags = await response.json();
  return (tags.models ?? []).map((m) => m.name ?? m.model).filter((n) => !!n);
}
async function forEachModel(names, ask) {
  const results = new Array(names.length);
  let next = 0;
  const worker = async () => {
    while (next < names.length) {
      const i = next++;
      results[i] = await ask(names[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(SHOW_CONCURRENCY, names.length) }, worker));
  return results;
}
async function askAbout(baseUrl, name, signal = (0, import_runtime.callSignal)("modelList")) {
  const response = await fetch(`${baseUrl}/api/show`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": (0, import_runtime.getQuilltapUserAgent)() },
    body: JSON.stringify({ model: name }),
    signal
  });
  if (!response.ok) {
    throw new Error(`Ollama /api/show failed for ${name}: ${response.status}`);
  }
  const data = await response.json();
  return {
    capabilities: Array.isArray(data.capabilities) ? data.capabilities : void 0,
    modelInfo: data.model_info
  };
}
function canChat(capabilities2) {
  return !capabilities2 || capabilities2.includes("completion") || !capabilities2.includes("embedding");
}
function canEmbed(capabilities2) {
  return !capabilities2 || capabilities2.includes("embedding");
}
async function listInstalledModels(baseUrl, kind) {
  const names = await installedModelNames(baseUrl);
  const suits = kind === "chat" ? canChat : canEmbed;
  const deadline = (0, import_runtime.callSignal)("modelList");
  let undescribed = 0;
  const kept = await forEachModel(names, async (name) => {
    if (!deadline.aborted) {
      try {
        return suits((await askAbout(baseUrl, name, deadline)).capabilities);
      } catch (error) {
        if (!deadline.aborted) {
          logger.warn("Ollama did not describe a model; keeping it in the list", {
            context: "listInstalledModels",
            baseUrl,
            model: name,
            kind,
            error: error instanceof Error ? error.message : String(error)
          });
          return true;
        }
      }
    }
    undescribed++;
    return true;
  });
  if (undescribed > 0) {
    logger.warn("Ollama did not describe every model in time; keeping the rest in the list", {
      context: "listInstalledModels",
      baseUrl,
      kind,
      installed: names.length,
      undescribed
    });
  }
  const models = names.filter((_, i) => kept[i]);
  logger.debug("Listed installed Ollama models", {
    context: "listInstalledModels",
    baseUrl,
    kind,
    installed: names.length,
    count: models.length
  });
  return models;
}
async function showModel(baseUrl, name) {
  const { capabilities: caps, modelInfo } = await askAbout(baseUrl, name);
  if (!canChat(caps)) {
    logger.debug("Skipping embedding-only model", { context: "getModelCatalog", model: name });
    return null;
  }
  const info = { id: name, name, contextWindow: contextLengthOf(modelInfo) };
  if (caps) {
    info.supportsTools = caps.includes("tools");
    info.supportsImages = caps.includes("vision");
    info.supportsThinking = caps.includes("thinking");
  }
  return info;
}
async function fetchOllamaModelCatalog(baseUrl) {
  let names;
  try {
    names = await installedModelNames(baseUrl);
  } catch (error) {
    logger.error("Ollama model catalog listing failed", { context: "getModelCatalog", baseUrl }, error instanceof Error ? error : void 0);
    throw error;
  }
  const results = await forEachModel(names, (name) => showModel(baseUrl, name));
  const catalog = results.filter((m) => m !== null);
  logger.debug("Fetched Ollama model catalog", { context: "getModelCatalog", baseUrl, listed: names.length, count: catalog.length });
  return catalog;
}

// plugins/dist/qtap-plugin-ollama/server-error.ts
function refusalReason(body, fallback) {
  const error = body?.error;
  if (!error) return fallback;
  if (typeof error === "string") return error;
  const message = error.message;
  return typeof message === "string" && message ? message : JSON.stringify(error);
}
function refusalReasonFromText(text) {
  try {
    return refusalReason(JSON.parse(text), text);
  } catch {
    return text;
  }
}
function cutOffToolName(errorText) {
  return /invalid tool call arguments for "([^"]+)": unexpected end of JSON input/i.exec(errorText)?.[1];
}

// plugins/dist/qtap-plugin-ollama/think-parser.ts
var OPEN_TAG = "<think>";
var CLOSE_TAG = "</think>";
function partialTagSuffixLength(text, tag) {
  const max = Math.min(text.length, tag.length - 1);
  for (let k = max; k > 0; k--) {
    if (tag.startsWith(text.slice(text.length - k))) return k;
  }
  return 0;
}
var ThinkTagStreamParser = class {
  constructor() {
    this.pending = "";
    this.inThink = false;
    this.sawThinkBlock = false;
    this.emittedVisible = false;
    this.reasoningText = "";
  }
  /** Reasoning captured so far (raw, monotonically growing). */
  get reasoning() {
    return this.reasoningText;
  }
  /** Feed a content delta; returns the displayable text it releases. */
  push(delta) {
    this.pending += delta;
    let out = "";
    for (; ; ) {
      if (this.inThink) {
        const close = this.pending.indexOf(CLOSE_TAG);
        if (close !== -1) {
          this.reasoningText += this.pending.slice(0, close);
          this.pending = this.pending.slice(close + CLOSE_TAG.length);
          this.inThink = false;
          continue;
        }
        const hold2 = partialTagSuffixLength(this.pending, CLOSE_TAG);
        this.reasoningText += this.pending.slice(0, this.pending.length - hold2);
        this.pending = this.pending.slice(this.pending.length - hold2);
        break;
      }
      const open = this.pending.indexOf(OPEN_TAG);
      const orphanEligible = !this.sawThinkBlock && !this.emittedVisible;
      if (orphanEligible) {
        const close = this.pending.indexOf(CLOSE_TAG);
        if (close !== -1 && (open === -1 || close < open)) {
          this.reasoningText += out + this.pending.slice(0, close);
          out = "";
          this.pending = this.pending.slice(close + CLOSE_TAG.length);
          this.sawThinkBlock = true;
          continue;
        }
      }
      if (open !== -1) {
        out += this.pending.slice(0, open);
        this.pending = this.pending.slice(open + OPEN_TAG.length);
        this.inThink = true;
        this.sawThinkBlock = true;
        continue;
      }
      const holdOpen = partialTagSuffixLength(this.pending, OPEN_TAG);
      const holdClose = orphanEligible ? partialTagSuffixLength(this.pending, CLOSE_TAG) : 0;
      const hold = Math.max(holdOpen, holdClose);
      out += this.pending.slice(0, this.pending.length - hold);
      this.pending = this.pending.slice(this.pending.length - hold);
      break;
    }
    return this.sanitize(out);
  }
  /** Release whatever is still held. Call exactly once, at end of stream. */
  flush() {
    const tail = this.pending;
    this.pending = "";
    if (this.inThink) {
      this.reasoningText += tail;
      return "";
    }
    return this.sanitize(tail);
  }
  /**
   * Drop the whitespace a template leaves between the think block and the
   * real answer — but only when a think block was actually consumed, so
   * ordinary responses come through untouched.
   */
  sanitize(text) {
    if (!text) return text;
    if (!this.emittedVisible && this.sawThinkBlock) {
      text = text.replace(/^\s+/, "");
      if (!text) return text;
    }
    this.emittedVisible = true;
    return text;
  }
};
function extractThinkBlocks(content) {
  const parser = new ThinkTagStreamParser();
  const out = parser.push(content) + parser.flush();
  return { content: out, reasoning: parser.reasoning };
}

// plugins/dist/qtap-plugin-ollama/profile-options.ts
var import_runtime2 = require("@quilltap/plugin-sdk/runtime");
var OLLAMA_OPTION_PARAM_ALLOWLIST = [
  "num_ctx",
  "top_k",
  "min_p",
  "repeat_penalty",
  "presence_penalty",
  "frequency_penalty",
  "seed",
  "mirostat",
  "mirostat_tau",
  "mirostat_eta"
];
var OLLAMA_TOP_LEVEL_PARAM_ALLOWLIST = ["keep_alive"];
var NUMERIC_OPTIONS = /* @__PURE__ */ new Set([
  "num_ctx",
  "top_k",
  "min_p",
  "repeat_penalty",
  "presence_penalty",
  "frequency_penalty",
  "seed",
  "mirostat",
  "mirostat_tau",
  "mirostat_eta"
]);
var POSITIVE_INTEGER_OPTIONS = /* @__PURE__ */ new Set(["num_ctx"]);
var OLLAMA_THINK_LEVELS = ["low", "medium", "high", "max"];
var DEFAULT_REQUEST_TIMEOUT_SECONDS = (0, import_runtime2.resolveProfileTimeoutMs)({}) / 1e3;
function resolveThinkSetting(params) {
  const value = params.profileParameters?.enable_thinking;
  if (value !== true && value !== "true") return false;
  const effort = params.profileParameters?.thinking_effort;
  if (typeof effort === "string" && OLLAMA_THINK_LEVELS.includes(effort)) {
    return effort;
  }
  return true;
}
function normalizeOption(key, value) {
  if (NUMERIC_OPTIONS.has(key)) {
    const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
    if (!Number.isFinite(n)) return void 0;
    if (POSITIVE_INTEGER_OPTIONS.has(key)) {
      return n > 0 ? Math.floor(n) : void 0;
    }
    return n;
  }
  return value;
}
function normalizeTopLevel(key, value) {
  if (key === "keep_alive") {
    if (typeof value === "string") {
      const n = Number(value);
      return Number.isFinite(n) ? n : value;
    }
    return value;
  }
  return value;
}
function applyOllamaProfileParameters(body, params) {
  const options = body.options ?? {};
  (0, import_runtime2.applyProfileParameters)(
    options,
    params,
    OLLAMA_OPTION_PARAM_ALLOWLIST,
    (key, value) => normalizeOption(key, value)
  );
  body.options = options;
  (0, import_runtime2.applyProfileParameters)(
    body,
    params,
    OLLAMA_TOP_LEVEL_PARAM_ALLOWLIST,
    (key, value) => normalizeTopLevel(key, value)
  );
}

// plugins/dist/qtap-plugin-ollama/provider.ts
var logger2 = (0, import_runtime3.createPluginLogger)("qtap-plugin-ollama");
function isThinkRejection(errorText) {
  return /think/i.test(errorText) && !cutOffToolName(refusalReasonFromText(errorText));
}
function ollamaFinishReason(data, hasToolCalls) {
  if (data.done_reason === "length") return "length";
  if (hasToolCalls) return "tool_calls";
  return data.done ? "stop" : "length";
}
function toOllamaToolArguments(args, toolName) {
  if (args && typeof args === "object" && !Array.isArray(args)) {
    return args;
  }
  if (typeof args === "string") {
    const trimmed = args.trim();
    if (trimmed === "") return {};
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
    }
  }
  if (args !== void 0 && args !== null) {
    logger2.warn("Tool call arguments are not an object; sending {} to Ollama", {
      toolName,
      argumentsType: typeof args
    });
  }
  return {};
}
function closingChunk(reply) {
  const { cutOffTool } = reply;
  const toolCalls = reply.toolCalls.map((tc) => ({
    // Beside a cut-off call, which has an id, every call needs one to be paired.
    id: tc.id ?? (cutOffTool ? `call_${crypto.randomUUID()}` : void 0),
    type: "function",
    function: {
      name: tc.function?.name,
      // Arguments may already be an object (Ollama) or string (OpenAI)
      arguments: typeof tc.function?.arguments === "string" ? tc.function.arguments : JSON.stringify(tc.function?.arguments || {})
    }
  }));
  if (cutOffTool) {
    toolCalls.push({
      id: `call_${crypto.randomUUID()}`,
      type: "function",
      function: { name: cutOffTool, arguments: "{" }
    });
  }
  const finished = !cutOffTool && reply.finishReason !== null;
  const hasUsage = finished || reply.promptTokens > 0 || reply.completionTokens > 0;
  return {
    content: "",
    done: true,
    ...hasUsage ? {
      usage: {
        promptTokens: reply.promptTokens,
        completionTokens: reply.completionTokens,
        totalTokens: reply.promptTokens + reply.completionTokens
      }
    } : {},
    attachmentResults: reply.attachmentResults,
    rawResponse: {
      model: reply.model,
      choices: [{ finish_reason: reply.finishReason }],
      message: { role: "assistant", content: reply.content },
      // At the top level, where parseOpenAIToolCalls looks.
      ...toolCalls.length > 0 ? { tool_calls: toolCalls } : {}
    },
    ...reply.reasoning ? { reasoningContent: reply.reasoning } : {}
  };
}
async function fetchWithThinkRetry(send, requestBody, ctx) {
  let response = await send();
  let errorText = "";
  if (!response.ok) {
    errorText = await response.text();
    if ("think" in requestBody && isThinkRejection(errorText)) {
      logger2.warn("Ollama rejected the think parameter; retrying without it", {
        context: ctx.context,
        model: ctx.model,
        enableThinking: ctx.enableThinking,
        error: errorText
      });
      delete requestBody.think;
      response = await send();
      if (!response.ok) errorText = await response.text();
    }
  }
  return { response, errorText };
}
var OllamaProvider = class {
  constructor(baseUrl) {
    this.supportsFileAttachments = false;
    this.supportedMimeTypes = [];
    this.supportsWebSearch = false;
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }
  // Helper to collect attachment failures for unsupported provider
  collectAttachmentFailures(params) {
    const failed = [];
    for (const msg of params.messages) {
      if (msg.attachments) {
        for (const attachment of msg.attachments) {
          failed.push({
            id: attachment.id,
            error: "Ollama file attachment support not yet implemented (requires multimodal model detection)"
          });
        }
      }
    }
    return { sent: [], failed };
  }
  /**
   * Build the `/api/chat` request body — the ONE build both sendMessage and
   * streamMessage call, so the streaming and non-streaming shapes cannot
   * drift apart. Returns the resolved think setting alongside the body
   * because both callers log it.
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
            function: {
              name: tc.function.name,
              arguments: toOllamaToolArguments(tc.function.arguments, tc.function.name)
            }
          }))
        };
      }
      return {
        role: m.role,
        content: m.content
      };
    });
    const messages = (0, import_runtime3.collapseLeadingSystemMessages)(mappedMessages);
    const enableThinking = resolveThinkSetting(params);
    const requestBody = {
      model: params.model,
      messages,
      stream,
      // Ollama's native thinking switch (0.9+; older servers ignore unknown
      // fields). When off, thinking-capable models answer directly; when on,
      // Ollama returns the reasoning separately as `message.thinking` — as
      // deltas when streaming. Newer servers also accept an effort level in
      // place of the boolean.
      think: enableThinking,
      options: {
        temperature: params.temperature ?? 0.7,
        num_predict: params.maxTokens ?? 4096,
        top_p: params.topP ?? 1,
        stop: params.stop
      }
    };
    applyOllamaProfileParameters(requestBody, params);
    if (params.tools && params.tools.length > 0) {
      requestBody.tools = params.tools;
    }
    return { requestBody, enableThinking };
  }
  async sendMessage(params, apiKey) {
    const attachmentResults = this.collectAttachmentFailures(params);
    const { requestBody, enableThinking } = this.buildRequestBody(params, false);
    try {
      const doFetch = () => fetch(`${this.baseUrl}/api/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": (0, import_runtime3.getQuilltapUserAgent)()
        },
        body: JSON.stringify(requestBody),
        // Non-streaming: the whole exchange is one JSON blob, so bounding the
        // entire request is right. A local endpoint that stops answering — a
        // model still loading, a crashed runner — fails instead of hanging.
        signal: (0, import_runtime3.buildRequestAbortSignal)(params, (0, import_runtime3.resolveProfileTimeoutMs)(params))
      });
      const { response, errorText } = await fetchWithThinkRetry(doFetch, requestBody, {
        context: "OllamaProvider.sendMessage",
        model: params.model,
        enableThinking
      });
      if (!response.ok) {
        logger2.error("Ollama API error response", { context: "OllamaProvider.sendMessage", status: response.status, error: errorText });
        throw new Error(`Ollama API error: ${response.status} ${errorText}`);
      }
      const data = await response.json();
      if (data?.error) {
        throw new Error(`Ollama API error: ${refusalReason(data, "unknown error")}`);
      }
      const rawContent = typeof data.message?.content === "string" ? data.message.content : "";
      const { content, reasoning: inlineReasoning } = extractThinkBlocks(rawContent);
      const nativeThinking = typeof data.message?.thinking === "string" ? data.message.thinking : "";
      const reasoningContent = nativeThinking + inlineReasoning;
      if (reasoningContent) {
        logger2.debug("Ollama response carried reasoning", {
          context: "OllamaProvider.sendMessage",
          model: params.model,
          enableThinking,
          nativeChars: nativeThinking.length,
          inlineChars: inlineReasoning.length
        });
      }
      const hasToolCalls = Array.isArray(data.message?.tool_calls) && data.message.tool_calls.length > 0;
      const finishReason = ollamaFinishReason(data, hasToolCalls);
      logger2.debug("Ollama response finished", {
        context: "OllamaProvider.sendMessage",
        model: params.model,
        finishReason,
        doneReason: data.done_reason,
        hasToolCalls
      });
      return {
        content,
        finishReason,
        usage: {
          promptTokens: data.prompt_eval_count ?? 0,
          completionTokens: data.eval_count ?? 0,
          totalTokens: (data.prompt_eval_count ?? 0) + (data.eval_count ?? 0)
        },
        raw: data,
        attachmentResults,
        ...reasoningContent ? { reasoningContent } : {}
      };
    } catch (error) {
      logger2.error("Ollama sendMessage failed", { context: "OllamaProvider.sendMessage", baseUrl: this.baseUrl }, error instanceof Error ? error : void 0);
      throw error;
    }
  }
  async *streamMessage(params, apiKey) {
    const attachmentResults = this.collectAttachmentFailures(params);
    const { requestBody, enableThinking } = this.buildRequestBody(params, true);
    try {
      let streamController = new AbortController();
      const openStream = async () => {
        const controller = new AbortController();
        streamController = controller;
        return (0, import_runtime3.openWithFirstByteTimeout)(
          (0, import_runtime3.resolveRequestTimeoutMs)(params, (0, import_runtime3.resolveProfileTimeoutMs)(params)),
          (signal) => fetch(`${this.baseUrl}/api/chat`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "User-Agent": (0, import_runtime3.getQuilltapUserAgent)()
            },
            body: JSON.stringify(requestBody),
            signal
          }),
          controller
        );
      };
      const { response, errorText } = await fetchWithThinkRetry(openStream, requestBody, {
        context: "OllamaProvider.streamMessage",
        model: params.model,
        enableThinking
      });
      if (!response.ok) {
        const cutOffTool = cutOffToolName(refusalReasonFromText(errorText));
        if (cutOffTool) {
          logger2.warn("Ollama reply ended partway through a tool call", {
            context: "OllamaProvider.streamMessage",
            model: params.model,
            toolName: cutOffTool,
            status: response.status,
            error: errorText
          });
          yield closingChunk({
            model: params.model,
            finishReason: "length",
            content: "",
            reasoning: "",
            toolCalls: [],
            cutOffTool,
            promptTokens: 0,
            completionTokens: 0,
            attachmentResults
          });
          return;
        }
        logger2.error("Ollama streaming API error", { context: "OllamaProvider.streamMessage", status: response.status, error: errorText });
        throw new Error(`Ollama API error: ${response.status} ${errorText}`);
      }
      const reader = response.body?.getReader();
      if (!reader) {
        throw new Error("Failed to get response reader");
      }
      const decoder = new TextDecoder();
      let totalPromptTokens = 0;
      let totalCompletionTokens = 0;
      let chunkCount = 0;
      let totalContent = "";
      let toolCalls = [];
      let lastModel = params.model;
      const thinkParser = new ThinkTagStreamParser();
      let reasoningSoFar = "";
      let inlineReasoningSeen = 0;
      let buffer = "";
      let streamEnded = false;
      let closed = false;
      const releaseHeldText = () => {
        const tail = thinkParser.flush();
        if (thinkParser.reasoning.length > inlineReasoningSeen) {
          reasoningSoFar += thinkParser.reasoning.slice(inlineReasoningSeen);
          inlineReasoningSeen = thinkParser.reasoning.length;
        }
        totalContent += tail;
        return tail;
      };
      try {
        while (true) {
          const { done, value } = await reader.read();
          buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
          let lines;
          if (done) {
            lines = buffer.split("\n");
            buffer = "";
          } else {
            lines = buffer.split("\n");
            buffer = lines.pop() ?? "";
          }
          for (const line of lines) {
            const trimmedLine = line.trim();
            if (!trimmedLine) continue;
            let data;
            try {
              data = JSON.parse(trimmedLine);
            } catch (e) {
              if (done) {
                logger2.debug("Discarding unparseable Ollama stream tail", {
                  context: "OllamaProvider.streamMessage",
                  provider: "ollama",
                  line: trimmedLine.substring(0, 100),
                  error: e instanceof Error ? e.message : String(e)
                });
              } else {
                logger2.warn("Failed to parse Ollama stream line", {
                  context: "OllamaProvider.streamMessage",
                  provider: "ollama",
                  line: trimmedLine.substring(0, 100),
                  error: e instanceof Error ? e.message : String(e)
                });
              }
              continue;
            }
            if (!data || typeof data !== "object") {
              logger2.warn("Skipping an Ollama stream line that is not an object", {
                context: "OllamaProvider.streamMessage",
                line: trimmedLine.substring(0, 100)
              });
              continue;
            }
            let cutOffTool;
            if (data.error) {
              const reason = refusalReason(data, "unknown error");
              cutOffTool = cutOffToolName(reason);
              if (!cutOffTool) throw new Error(`Ollama API error: ${reason}`);
              logger2.warn("Ollama reply ended partway through a tool call", {
                context: "OllamaProvider.streamMessage",
                model: lastModel,
                toolName: cutOffTool,
                contentChars: totalContent.length,
                error: reason
              });
            }
            if (data.model) {
              lastModel = data.model;
            }
            if (data.message?.tool_calls && Array.isArray(data.message.tool_calls)) {
              toolCalls = [...toolCalls, ...data.message.tool_calls];
            }
            let reasoningGrew = false;
            if (typeof data.message?.thinking === "string" && data.message.thinking) {
              reasoningSoFar += data.message.thinking;
              reasoningGrew = true;
            }
            if (data.message?.content) {
              const visible = thinkParser.push(data.message.content);
              if (thinkParser.reasoning.length > inlineReasoningSeen) {
                reasoningSoFar += thinkParser.reasoning.slice(inlineReasoningSeen);
                inlineReasoningSeen = thinkParser.reasoning.length;
                reasoningGrew = true;
              }
              if (visible) {
                chunkCount++;
                totalContent += visible;
                yield {
                  content: visible,
                  done: false,
                  ...reasoningGrew ? { reasoningContent: reasoningSoFar } : {}
                };
                reasoningGrew = false;
              }
            } else if (data.message && !data.message.content && !data.done && !data.message.tool_calls) {
            }
            if (reasoningGrew) {
              yield {
                content: "",
                done: false,
                reasoningContent: reasoningSoFar
              };
            }
            if (data.prompt_eval_count) {
              totalPromptTokens = data.prompt_eval_count;
            }
            if (data.eval_count) {
              totalCompletionTokens = data.eval_count;
            }
            if (data.done || cutOffTool) {
              streamEnded = !cutOffTool;
              closed = true;
              const tail = releaseHeldText();
              if (tail) {
                chunkCount++;
                yield { content: tail, done: false };
              }
              if (reasoningSoFar) {
                logger2.debug("Ollama stream carried reasoning", {
                  context: "OllamaProvider.streamMessage",
                  model: lastModel,
                  enableThinking,
                  reasoningChars: reasoningSoFar.length,
                  inlineChars: inlineReasoningSeen
                });
              }
              const finishReason = cutOffTool ? "length" : ollamaFinishReason(data, toolCalls.length > 0);
              logger2.debug("Ollama stream finished", {
                context: "OllamaProvider.streamMessage",
                model: lastModel,
                finishReason,
                doneReason: data.done_reason,
                toolCallCount: toolCalls.length
              });
              yield closingChunk({
                model: lastModel,
                finishReason,
                content: totalContent,
                reasoning: reasoningSoFar,
                toolCalls,
                cutOffTool,
                promptTokens: totalPromptTokens,
                completionTokens: totalCompletionTokens,
                attachmentResults
              });
              if (cutOffTool) return;
            }
          }
          if (done) {
            streamEnded = true;
            break;
          }
        }
        if (!closed) {
          const tail = releaseHeldText();
          if (tail) yield { content: tail, done: false };
          logger2.warn("Ollama stream closed before the reply was done", {
            context: "OllamaProvider.streamMessage",
            model: lastModel,
            contentChars: totalContent.length,
            reasoningChars: reasoningSoFar.length,
            toolCallCount: toolCalls.length
          });
          yield closingChunk({
            model: lastModel,
            finishReason: null,
            content: totalContent,
            reasoning: reasoningSoFar,
            toolCalls,
            promptTokens: totalPromptTokens,
            completionTokens: totalCompletionTokens,
            attachmentResults
          });
        }
      } finally {
        if (!streamEnded) {
          logger2.debug("Ollama stream left before it ended; cancelling the request", {
            context: "OllamaProvider.streamMessage",
            model: lastModel
          });
          streamController.abort();
          try {
            await reader.cancel();
          } catch {
          }
        }
        reader.releaseLock();
      }
    } catch (error) {
      logger2.error("Ollama streamMessage failed", { context: "OllamaProvider.streamMessage", baseUrl: this.baseUrl }, error instanceof Error ? error : void 0);
      throw error;
    }
  }
  async validateApiKey(apiKey) {
    try {
      const response = await fetch(`${this.baseUrl}/api/tags`, {
        method: "GET",
        headers: {
          "User-Agent": (0, import_runtime3.getQuilltapUserAgent)()
        },
        signal: (0, import_runtime3.callSignal)("keyCheck")
      });
      const isValid = response.ok;
      logger2.debug("Ollama server checked", { context: "OllamaProvider.validateApiKey", baseUrl: this.baseUrl, status: response.status });
      return isValid;
    } catch (error) {
      logger2.error("Ollama server validation failed", { context: "OllamaProvider.validateApiKey", baseUrl: this.baseUrl }, error instanceof Error ? error : void 0);
      return false;
    }
  }
  /** The installed models that can chat; an embedding-only model is left out (#992). */
  async getAvailableModels(apiKey) {
    try {
      return await listInstalledModels(this.baseUrl, "chat");
    } catch (error) {
      logger2.error("Failed to fetch Ollama models", { context: "OllamaProvider.getAvailableModels", baseUrl: this.baseUrl }, error instanceof Error ? error : void 0);
      return [];
    }
  }
};

// plugins/dist/qtap-plugin-ollama/embedding-provider.ts
var import_runtime4 = require("@quilltap/plugin-sdk/runtime");
var logger3 = (0, import_runtime4.createPluginLogger)("qtap-plugin-ollama");
var NUM_CTX_CEILING = 16384;
var NUM_CTX_FALLBACK = 8192;
var numCtxCache = /* @__PURE__ */ new Map();
var numCtxInflight = /* @__PURE__ */ new Map();
var OllamaEmbeddingProvider = class {
  constructor(baseUrl) {
    this.baseUrl = baseUrl || "http://localhost:11434";
  }
  /**
   * Generate an embedding for the given text.
   *
   * Note: Ollama doesn't require an API key, but the interface requires it.
   * The apiKey parameter is ignored for Ollama. The options parameter is
   * accepted to match the EmbeddingProvider contract; `dimensions` has no
   * effect on Ollama's embedding endpoint, and num_ctx is derived internally.
   *
   * @param text The text to embed
   * @param model The model to use (e.g., 'nomic-embed-text')
   * @param apiKey Ignored for Ollama (no API key required)
   * @param options Ignored for Ollama (see note above)
   * @returns The embedding result
   */
  async generateEmbedding(text, model, apiKey, options) {
    void apiKey;
    void options;
    if (!text || text.trim().length === 0) {
      throw new Error("Cannot embed empty input");
    }
    const numCtx = await this.resolveNumCtx(model);
    const requestPayload = {
      model,
      input: text,
      truncate: true,
      options: { num_ctx: numCtx }
    };
    const response = await fetch(`${this.baseUrl}/api/embed`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": (0, import_runtime4.getQuilltapUserAgent)()
      },
      body: JSON.stringify(requestPayload),
      signal: (0, import_runtime4.callSignal)("embedding")
    });
    if (response.status === 404) {
      logger3.warn("Ollama /api/embed not found (404); falling back to legacy /api/embeddings", {
        context: "OllamaEmbeddingProvider.generateEmbedding",
        model
      });
      return this.generateEmbeddingLegacy(text, model);
    }
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      const errorMessage = refusalReason(error, response.statusText);
      logger3.error("Ollama embedding failed", {
        context: "OllamaEmbeddingProvider.generateEmbedding",
        status: response.status,
        model,
        numCtx,
        error: errorMessage
      });
      throw new Error(`Ollama embedding failed: ${errorMessage}`);
    }
    const data = await response.json();
    const embedding = Array.isArray(data.embeddings) ? data.embeddings[0] : void 0;
    (0, import_runtime4.assertFiniteEmbedding)(embedding, "Ollama");
    logger3.debug("Ollama embedding generated", {
      context: "OllamaEmbeddingProvider.generateEmbedding",
      model,
      numCtx,
      dimensions: embedding.length
    });
    return {
      embedding,
      model,
      dimensions: embedding.length
    };
  }
  /**
   * Legacy embedding path for Ollama servers without /api/embed.
   *
   * The legacy endpoint does not reliably honour `truncate`, so we send the
   * minimal payload and let Ollama use whatever context it loaded with.
   */
  async generateEmbeddingLegacy(text, model) {
    if (!text || text.trim().length === 0) {
      throw new Error("Cannot embed empty input");
    }
    const response = await fetch(`${this.baseUrl}/api/embeddings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": (0, import_runtime4.getQuilltapUserAgent)()
      },
      body: JSON.stringify({ model, prompt: text }),
      signal: (0, import_runtime4.callSignal)("embedding")
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      const errorMessage = refusalReason(error, response.statusText);
      logger3.error("Ollama embedding failed (legacy endpoint)", {
        context: "OllamaEmbeddingProvider.generateEmbeddingLegacy",
        status: response.status,
        model,
        error: errorMessage
      });
      throw new Error(`Ollama embedding failed: ${errorMessage}`);
    }
    const data = await response.json();
    const embedding = data.embedding;
    (0, import_runtime4.assertFiniteEmbedding)(embedding, "Ollama");
    return {
      embedding,
      model,
      dimensions: embedding.length
    };
  }
  /**
   * Resolve the context window to request for a model, derived from the model's
   * own reported context length and capped at NUM_CTX_CEILING. Cached per
   * `${baseUrl}::${model}` (successful derivations only), with concurrent
   * lookups for the same key deduped.
   */
  async resolveNumCtx(model) {
    const key = `${this.baseUrl}::${model}`;
    const cached = numCtxCache.get(key);
    if (cached !== void 0) {
      return cached;
    }
    let inflight = numCtxInflight.get(key);
    if (!inflight) {
      inflight = this.fetchModelNumCtx(model);
      numCtxInflight.set(key, inflight);
    }
    try {
      const { numCtx, derived } = await inflight;
      if (derived) {
        numCtxCache.set(key, numCtx);
      }
      return numCtx;
    } finally {
      numCtxInflight.delete(key);
    }
  }
  /**
   * Query /api/show for the model's metadata and pull out its context length.
   * Returns `{ derived: false }` with the fallback when the call fails or the
   * model reports no context length.
   */
  async fetchModelNumCtx(model) {
    try {
      const response = await fetch(`${this.baseUrl}/api/show`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": (0, import_runtime4.getQuilltapUserAgent)()
        },
        body: JSON.stringify({ model }),
        signal: (0, import_runtime4.callSignal)("modelList")
      });
      if (!response.ok) {
        logger3.warn("Ollama /api/show failed; using fallback num_ctx", {
          context: "OllamaEmbeddingProvider.fetchModelNumCtx",
          model,
          status: response.status,
          fallback: NUM_CTX_FALLBACK
        });
        return { numCtx: NUM_CTX_FALLBACK, derived: false };
      }
      const data = await response.json();
      const modelInfo = data && data.model_info || {};
      let modelCtx;
      for (const [k, v] of Object.entries(modelInfo)) {
        if ((k.endsWith(".context_length") || k === "context_length") && typeof v === "number" && v > 0) {
          modelCtx = v;
          break;
        }
      }
      if (!modelCtx) {
        logger3.warn("Ollama /api/show returned no context_length; using fallback num_ctx", {
          context: "OllamaEmbeddingProvider.fetchModelNumCtx",
          model,
          fallback: NUM_CTX_FALLBACK
        });
        return { numCtx: NUM_CTX_FALLBACK, derived: false };
      }
      const numCtx = Math.min(modelCtx, NUM_CTX_CEILING);
      return { numCtx, derived: true };
    } catch (error) {
      logger3.warn(
        "Ollama /api/show threw; using fallback num_ctx",
        {
          context: "OllamaEmbeddingProvider.fetchModelNumCtx",
          model,
          fallback: NUM_CTX_FALLBACK,
          // PluginLogger.warn takes (message, context) — only error() accepts a
          // third Error argument. This was passed as a third argument and
          // silently dropped, so the warning carried no cause. Fold it in.
          error: error instanceof Error ? error.message : String(error)
        }
      );
      return { numCtx: NUM_CTX_FALLBACK, derived: false };
    }
  }
  /**
   * Generate embeddings for multiple texts in a batch
   *
   * Note: Ollama doesn't have a native batch API, so this processes texts sequentially.
   *
   * @param texts Array of texts to embed
   * @param model The model to use
   * @param apiKey Ignored for Ollama
   * @param options Ignored for Ollama (matches interface)
   * @returns Array of embedding results
   */
  async generateBatchEmbeddings(texts, model, apiKey, options) {
    const results = [];
    for (const text of texts) {
      const result = await this.generateEmbedding(text, model, apiKey, options);
      results.push(result);
    }
    return results;
  }
  /**
   * The installed models that can embed (#992). A model whose abilities the
   * server does not report is listed too.
   *
   * @param apiKey Ignored for Ollama
   * @returns Array of model names; empty when the server could not be asked
   */
  async getAvailableModels(apiKey) {
    try {
      return await listInstalledModels(this.baseUrl, "embedding");
    } catch (error) {
      logger3.error("Failed to fetch Ollama models", {
        context: "OllamaEmbeddingProvider.getAvailableModels",
        baseUrl: this.baseUrl
      }, error instanceof Error ? error : void 0);
      return [];
    }
  }
  /**
   * Check if the Ollama server is available
   *
   * @returns True if the Ollama server is reachable
   */
  async isAvailable() {
    try {
      const response = await fetch(`${this.baseUrl}/api/tags`, {
        headers: {
          "User-Agent": (0, import_runtime4.getQuilltapUserAgent)()
        },
        signal: (0, import_runtime4.callSignal)("keyCheck")
      });
      logger3.debug("Ollama embedding server checked", {
        context: "OllamaEmbeddingProvider.isAvailable",
        baseUrl: this.baseUrl,
        status: response.status
      });
      return response.ok;
    } catch {
      return false;
    }
  }
};

// plugins/dist/qtap-plugin-ollama/index.ts
var logger4 = (0, import_runtime5.createPluginLogger)("qtap-plugin-ollama");
var OLLAMA_DEFAULT_BASE_URL = "http://localhost:11434";
var metadata = {
  providerName: "OLLAMA",
  displayName: "Ollama",
  description: "Local Ollama LLM models for offline AI inference",
  abbreviation: "OLL"
};
var config = {
  requiresApiKey: false,
  requiresBaseUrl: true,
  baseUrlLabel: "Ollama Base URL",
  baseUrlDefault: OLLAMA_DEFAULT_BASE_URL
};
var capabilities = {
  webSearch: false,
  // The provider forwards native tool definitions and normalizes tool_calls,
  // and modern local models (Qwen3 family, Llama 3.x, …) handle them. The
  // per-profile "Allow tool use" checkbox remains the gate; models without
  // template tool support can use the pseudo-tool (simple-json) format.
  toolUse: true
};
var attachmentSupport = {
  supportsAttachments: false,
  supportedMimeTypes: [],
  description: "File attachments not yet supported (requires multimodal model detection)",
  notes: "Multimodal models like llava can process images, but require model-specific implementation"
};
var messageFormat = {
  supportsNameField: false,
  supportedRoles: []
};
var cheapModels = {
  defaultModel: "llama3.2:3b",
  recommendedModels: ["llama3.2:3b", "llama3.2:1b", "phi3:mini", "mistral:7b", "gemma2:2b"]
};
var optionsSchema = {
  groups: [
    {
      title: "Ollama Options",
      fields: [
        {
          key: "enable_thinking",
          label: "Enable Thinking",
          type: "boolean",
          default: false,
          helpText: "Let thinking-capable models (Qwen3, DeepSeek-R1, and kin) reason before answering. Reasoning streams into the thinking display rather than the reply. When off (the default), the model is asked to answer directly \u2014 best when you need clean output such as JSON. Either way, any <think> blocks that leak into the reply are routed to the thinking display."
        },
        {
          key: "thinking_effort",
          label: "Thinking Effort",
          type: "enum",
          default: "",
          showIf: { field: "enable_thinking", equals: true },
          enumValues: [
            { value: "", label: "Model default", description: "Let the model decide how long to think" },
            { value: "low", label: "Low", description: "Shortest reasoning, quickest replies" },
            { value: "medium", label: "Medium" },
            { value: "high", label: "High" },
            { value: "max", label: "Maximum", description: "Longest reasoning, slowest replies" }
          ],
          helpText: "How long the model may reason before answering. On a local machine every reasoning token is wall-clock time, so this is the largest speed control you have. Needs a recent Ollama and a model whose template understands effort levels; older servers fall back to plain thinking."
        },
        {
          key: "keep_alive",
          label: "Keep Model Loaded",
          type: "enum",
          default: "",
          enumValues: [
            { value: "", label: "Server default", description: "Whatever your Ollama is configured to do" },
            { value: "0", label: "Unload immediately", description: "Free the memory as soon as the reply is done" },
            { value: "5m", label: "5 minutes" },
            { value: "30m", label: "30 minutes" },
            { value: "1h", label: "1 hour" },
            { value: "-1", label: "Keep loaded", description: "Never unload while the server runs" }
          ],
          helpText: 'How long Ollama keeps this model in memory after a reply. The server unloads after five minutes by default, and reloading a large model costs half a minute on the next message. Set per profile, so a big chat model can stay resident while a small utility one unloads at once. Leave on "Server default" and your OLLAMA_KEEP_ALIVE setting is left entirely alone.'
        },
        {
          key: "request_timeout_seconds",
          label: "Request Timeout (seconds)",
          type: "number",
          default: DEFAULT_REQUEST_TIMEOUT_SECONDS,
          helpText: `How long to wait for the server before giving up (default ${DEFAULT_REQUEST_TIMEOUT_SECONDS}). While streaming this covers only the wait for the first token, so a long answer is never cut off mid-sentence \u2014 but loading a large model and reading a long prompt both happen before that first token. Raise it if big models on a busy machine abort with "operation was aborted"; lower it if you would rather a stalled server fail quickly. Leave blank for the default.`
        }
      ]
    },
    {
      title: "Sampling",
      helpText: "Sent only when filled in; blank leaves the model\u2019s own default in charge. Model publishers usually name the values they want \u2014 Qwen3 asks for Top K 20 and Min P 0.",
      fields: [
        {
          key: "top_k",
          label: "Top K",
          type: "number",
          helpText: "Keep only the K most likely next tokens."
        },
        {
          key: "min_p",
          label: "Min P",
          type: "number",
          helpText: "Drop tokens less likely than this fraction of the best one."
        },
        {
          key: "repeat_penalty",
          label: "Repeat Penalty",
          type: "number",
          helpText: "Penalty applied to tokens already used. Above 1 discourages repetition; 1 disables it."
        },
        {
          key: "presence_penalty",
          label: "Presence Penalty",
          type: "number",
          helpText: "Discourages tokens that have appeared at all. Some publishers recommend a value for non-thinking mode (Qwen3.8 asks for 1.5)."
        },
        {
          key: "frequency_penalty",
          label: "Frequency Penalty",
          type: "number",
          helpText: "Discourages tokens in proportion to how often they have already appeared."
        },
        {
          key: "seed",
          label: "Seed",
          type: "number",
          helpText: "Fixes the sampler so the same prompt gives the same answer."
        }
      ]
    }
  ]
};
var staticModelInfo = [
  {
    id: "llama2",
    name: "Llama 2",
    contextWindow: 4096,
    maxOutputTokens: 2048,
    supportsImages: false,
    supportsTools: false
  },
  {
    id: "neural-chat",
    name: "Neural Chat",
    contextWindow: 4096,
    maxOutputTokens: 2048,
    supportsImages: false,
    supportsTools: false
  },
  {
    id: "mistral",
    name: "Mistral",
    contextWindow: 8192,
    maxOutputTokens: 2048,
    supportsImages: false,
    supportsTools: false
  },
  {
    id: "llava",
    name: "LLaVA (Vision)",
    contextWindow: 4096,
    maxOutputTokens: 2048,
    supportsImages: true,
    supportsTools: false
  },
  {
    id: "dolphin-mixtral",
    name: "Dolphin Mixtral",
    contextWindow: 32768,
    maxOutputTokens: 4096,
    supportsImages: false,
    supportsTools: false
  }
];
var embeddingModels = [
  {
    id: "nomic-embed-text",
    name: "Nomic Embed Text",
    dimensions: 768,
    description: "High-quality open embedding model. Good balance of speed and accuracy."
  },
  {
    id: "mxbai-embed-large",
    name: "MixedBread Embed Large",
    dimensions: 1024,
    description: "Large embedding model with excellent performance."
  },
  {
    id: "all-minilm",
    name: "All MiniLM",
    dimensions: 384,
    description: "Fast and lightweight. Good for quick semantic search."
  },
  {
    id: "snowflake-arctic-embed",
    name: "Snowflake Arctic Embed",
    dimensions: 1024,
    description: "State-of-the-art retrieval embedding model."
  }
];
var plugin = (0, import_runtime5.defineProvider)({
  pluginName: "qtap-plugin-ollama",
  metadata,
  config,
  icon: {
    viewBox: "0 0 24 24",
    paths: [
      { d: "M7 2l2 5h6l2-5h-2l-1.5 3h-3L9 2H7zM12 8a6 6 0 100 12 6 6 0 000-12zm-2 4a1 1 0 110 2 1 1 0 010-2zm4 0a1 1 0 110 2 1 1 0 010-2z", fill: "currentColor", fillRule: "evenodd" }
    ]
  },
  provider: (baseUrl) => new OllamaProvider(baseUrl || OLLAMA_DEFAULT_BASE_URL),
  text: {
    capabilities,
    attachmentSupport,
    messageFormat,
    charsPerToken: 3.5,
    cheapModels,
    defaultContextWindow: 8192,
    // Conservative default for local models
    /**
     * Connection-profile options schema rendered by the host's profile editor.
     */
    getProviderOptionsSchema: () => optionsSchema,
    /**
     * Which profile option decides whether a turn will be a thinking turn.
     * The host needs the answer to pick the multi-character turn anchor: Ollama
     * opens a thinking model's reasoning block from the chat template at the
     * start of the assistant turn, so a `[Name]` prefill means the block is
     * never opened and the reasoning is lost entirely (bug 68). No
     * `thinksByDefault` fallback applies here — Ollama's models are whatever the
     * user has pulled, so an unticked box is the only honest answer, and a
     * thinking-off profile rightly keeps the stronger prefill anchor.
     */
    thinkingTurnRule: {
      optionKey: "enable_thinking",
      enabledValues: [true],
      disabledValues: [false]
    },
    /**
     * Live, detailed model list (context window, tools, vision, thinking).
     * Throws on failure so the host does not cache a partial list.
     */
    getModelCatalog: async (_apiKey, baseUrl) => {
      const url = baseUrl || OLLAMA_DEFAULT_BASE_URL;
      logger4.debug("Fetching Ollama model catalog", { context: "plugin.getModelCatalog", baseUrl: url });
      return fetchOllamaModelCatalog(url);
    },
    getModelInfo: () => staticModelInfo.map((model) => ({ ...model })),
    // Ollama takes tools in the OpenAI format.
    tools: { format: "openai" }
  },
  embedding: {
    createProvider: (baseUrl) => new OllamaEmbeddingProvider(baseUrl || OLLAMA_DEFAULT_BASE_URL),
    getModels: () => embeddingModels.map((model) => ({ ...model }))
  }
});
var qtap_plugin_ollama_default = plugin;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  plugin
});
