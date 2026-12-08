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

// packages/plugin-utils/src/tools/parsers.ts
function parseOpenAIToolCalls(response) {
  const toolCalls = [];
  try {
    const resp = response;
    let toolCallsArray = resp?.tool_calls;
    if (!toolCallsArray) {
      toolCallsArray = resp?.toolCalls;
    }
    if (!toolCallsArray) {
      const choices = resp?.choices;
      toolCallsArray = choices?.[0]?.message?.tool_calls || choices?.[0]?.message?.toolCalls;
    }
    if (!toolCallsArray) {
      const choices = resp?.choices;
      toolCallsArray = choices?.[0]?.delta?.tool_calls || choices?.[0]?.delta?.toolCalls;
    }
    if (toolCallsArray && Array.isArray(toolCallsArray) && toolCallsArray.length > 0) {
      for (const toolCall of toolCallsArray) {
        const tc = toolCall;
        if (tc.type === "function" && tc.function) {
          const argsStr = tc.function.arguments || "{}";
          const trimmed = argsStr.trim();
          if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
            continue;
          }
          try {
            toolCalls.push({
              name: tc.function.name,
              arguments: JSON.parse(argsStr),
              callId: tc.id || void 0
            });
          } catch {
            continue;
          }
        }
      }
    }
  } catch (error) {
    console.error("[plugin-utils] Error parsing OpenAI tool calls:", error);
  }
  return toolCalls;
}

// packages/plugin-utils/src/tools/text-parsers.ts
var TOOL_NAME_ALIASES = {
  // Direct mappings
  "search": "search",
  "generate_image": "generate_image",
  "search_web": "search_web",
  // Memory/Search tool aliases
  "memory": "search",
  "memory_search": "search",
  "search_memory": "search",
  "memories": "search",
  "search_memories": "search",
  "search_scriptorium": "search",
  // Image tool aliases
  "image": "generate_image",
  "create_image": "generate_image",
  "image_generation": "generate_image",
  "gen_image": "generate_image",
  // Web search aliases
  "web_search": "search_web",
  "websearch": "search_web",
  "web": "search_web",
  // Help tool aliases
  "help_search": "help_search",
  "helpsearch": "help_search",
  "search_help": "help_search",
  "help_navigate": "help_navigate",
  "helpnavigate": "help_navigate"
};
function normalizeToolName(name) {
  const normalized = name.toLowerCase().trim();
  return TOOL_NAME_ALIASES[normalized] || name;
}
function convertToToolCallRequest(parsed) {
  switch (parsed.toolName) {
    case "search":
      return {
        name: "search",
        arguments: {
          query: parsed.arguments.query || parsed.arguments.search || Object.values(parsed.arguments)[0] || "",
          limit: parsed.arguments.limit
        }
      };
    case "generate_image":
      return {
        name: "generate_image",
        arguments: {
          prompt: parsed.arguments.prompt || parsed.arguments.description || Object.values(parsed.arguments)[0] || ""
        }
      };
    case "search_web":
      return {
        name: "search_web",
        arguments: {
          query: parsed.arguments.query || parsed.arguments.search || Object.values(parsed.arguments)[0] || ""
        }
      };
    case "help_search":
      return {
        name: "help_search",
        arguments: {
          query: parsed.arguments.query || parsed.arguments.search || Object.values(parsed.arguments)[0] || "",
          limit: parsed.arguments.limit
        }
      };
    case "help_navigate":
      return {
        name: "help_navigate",
        arguments: {
          url: parsed.arguments.url || parsed.arguments.path || Object.values(parsed.arguments)[0] || ""
        }
      };
    default:
      return {
        name: parsed.toolName,
        arguments: parsed.arguments
      };
  }
}
function parseFunctionCallsFormat(response) {
  const results = [];
  const functionCallsPattern = /<function_calls>([\s\S]*?)<\/function_calls>/gi;
  let wrapperMatch;
  while ((wrapperMatch = functionCallsPattern.exec(response)) !== null) {
    const wrapperContent = wrapperMatch[1];
    const wrapperStartIndex = wrapperMatch.index;
    const contentOffset = wrapperStartIndex + "<function_calls>".length;
    const invokePattern = /<invoke\s+name=["']([^"']+)["']>([\s\S]*?)<\/invoke>/gi;
    let invokeMatch;
    while ((invokeMatch = invokePattern.exec(wrapperContent)) !== null) {
      const toolName = invokeMatch[1];
      const paramContent = invokeMatch[2];
      const invokeStartIndex = contentOffset + invokeMatch.index;
      const invokeEndIndex = invokeStartIndex + invokeMatch[0].length;
      const args = {};
      let format = "claude";
      const deepseekParamPattern = /<parameter\s+name=["']([^"']+)["']\s+string=["']([^"']*)["'][^>]*>([^<]*)<\/parameter>/gi;
      let paramMatch;
      while ((paramMatch = deepseekParamPattern.exec(paramContent)) !== null) {
        const paramName = paramMatch[1];
        const stringAttr = paramMatch[2];
        const value = paramMatch[3].trim();
        if (stringAttr === "false") {
          const numVal = Number(value);
          if (!isNaN(numVal)) {
            args[paramName] = numVal;
          } else if (value === "true") {
            args[paramName] = true;
          } else if (value === "false") {
            args[paramName] = false;
          } else {
            args[paramName] = value;
          }
        } else {
          args[paramName] = value;
        }
        format = "deepseek";
      }
      if (Object.keys(args).length === 0) {
        const claudeParamPattern = /<parameter\s+name=["']([^"']+)["']>([^<]*)<\/parameter>/gi;
        while ((paramMatch = claudeParamPattern.exec(paramContent)) !== null) {
          args[paramMatch[1]] = paramMatch[2].trim();
        }
      }
      const antmlParamPattern = /<parameter\s+name=["']([^"']+)["']>([^<]*)<\/antml:parameter>/gi;
      while ((paramMatch = antmlParamPattern.exec(paramContent)) !== null) {
        args[paramMatch[1]] = paramMatch[2].trim();
      }
      results.push({
        toolName: normalizeToolName(toolName),
        arguments: args,
        fullMatch: invokeMatch[0],
        startIndex: invokeStartIndex,
        endIndex: invokeEndIndex,
        format
      });
    }
  }
  return results;
}
function parseToolCallFormat(response) {
  const results = [];
  const toolCallPattern = /<tool_call>([\s\S]*?)<\/tool_call>/gi;
  let match;
  while ((match = toolCallPattern.exec(response)) !== null) {
    const content = match[1];
    const startIndex = match.index;
    const nameMatch = /<name>([^<]+)<\/name>/i.exec(content);
    if (!nameMatch) continue;
    const toolName = nameMatch[1].trim();
    const args = {};
    const argsMatch = /<arguments>([\s\S]*?)<\/arguments>/i.exec(content);
    if (argsMatch) {
      const argsContent = argsMatch[1];
      const argPattern = /<(\w+)>([^<]*)<\/\1>/gi;
      let argMatch;
      while ((argMatch = argPattern.exec(argsContent)) !== null) {
        args[argMatch[1]] = argMatch[2].trim();
      }
    }
    results.push({
      toolName: normalizeToolName(toolName),
      arguments: args,
      fullMatch: match[0],
      startIndex,
      endIndex: startIndex + match[0].length,
      format: "generic"
    });
  }
  return results;
}
function parseFunctionCallFormat(response) {
  const results = [];
  const functionCallPattern = /<function_call\s+name=["']([^"']+)["']>([\s\S]*?)<\/function_call>/gi;
  let match;
  while ((match = functionCallPattern.exec(response)) !== null) {
    const toolName = match[1];
    const content = match[2];
    const startIndex = match.index;
    const args = {};
    const paramPattern = /<param\s+name=["']([^"']+)["']>([^<]*)<\/param>/gi;
    let paramMatch;
    while ((paramMatch = paramPattern.exec(content)) !== null) {
      args[paramMatch[1]] = paramMatch[2].trim();
    }
    const parameterPattern = /<parameter\s+name=["']([^"']+)["']>([^<]*)<\/parameter>/gi;
    while ((paramMatch = parameterPattern.exec(content)) !== null) {
      args[paramMatch[1]] = paramMatch[2].trim();
    }
    results.push({
      toolName: normalizeToolName(toolName),
      arguments: args,
      fullMatch: match[0],
      startIndex,
      endIndex: startIndex + match[0].length,
      format: "function_call"
    });
  }
  return results;
}
function parseToolUseFormat(response) {
  const results = [];
  const toolUsePattern = /<tool_use(?:\s+name=["']([^"']+)["'])?\s*>([\s\S]*?)<\/tool_use>/gi;
  let match;
  while ((match = toolUsePattern.exec(response)) !== null) {
    const attrName = match[1];
    const content = match[2];
    const startIndex = match.index;
    const trimmedContent = content.trim();
    if (trimmedContent.startsWith("{")) {
      try {
        const jsonBlob = JSON.parse(trimmedContent);
        if (typeof jsonBlob === "object" && jsonBlob !== null && jsonBlob.name) {
          const args2 = jsonBlob.input || jsonBlob.arguments || jsonBlob.parameters || {};
          results.push({
            toolName: normalizeToolName(jsonBlob.name),
            arguments: typeof args2 === "object" && args2 !== null ? args2 : {},
            fullMatch: match[0],
            startIndex,
            endIndex: startIndex + match[0].length,
            format: "tool_use"
          });
          continue;
        }
      } catch {
      }
    }
    let toolName = attrName;
    if (!toolName) {
      const nameMatch = /<name>([^<]+)<\/name>/i.exec(content);
      if (!nameMatch) continue;
      toolName = nameMatch[1].trim();
    }
    const args = {};
    const argsMatch = /<(?:arguments|input|parameters)>([\s\S]*?)<\/(?:arguments|input|parameters)>/i.exec(content);
    if (argsMatch) {
      const argsContent = argsMatch[1].trim();
      if (argsContent.startsWith("{")) {
        try {
          const parsed = JSON.parse(argsContent);
          if (typeof parsed === "object" && parsed !== null) {
            Object.assign(args, parsed);
          }
        } catch {
        }
      }
      if (Object.keys(args).length === 0) {
        const argPattern = /<(\w+)>([^<]*)<\/\1>/gi;
        let argMatch;
        while ((argMatch = argPattern.exec(argsContent)) !== null) {
          args[argMatch[1]] = argMatch[2].trim();
        }
      }
    }
    results.push({
      toolName: normalizeToolName(toolName),
      arguments: args,
      fullMatch: match[0],
      startIndex,
      endIndex: startIndex + match[0].length,
      format: "tool_use"
    });
  }
  return results;
}
function parseInvokeFormat(response) {
  const results = [];
  const invokePattern = /<invoke\s+name=["']([^"']+)["']>([\s\S]*?)<\/invoke>/gi;
  let match;
  while ((match = invokePattern.exec(response)) !== null) {
    const toolName = match[1];
    const paramContent = match[2];
    const startIndex = match.index;
    const args = {};
    const paramPattern = /<parameter\s+name=["']([^"']+)["']>([^<]*)<\/parameter>/gi;
    let paramMatch;
    while ((paramMatch = paramPattern.exec(paramContent)) !== null) {
      args[paramMatch[1]] = paramMatch[2].trim();
    }
    results.push({
      toolName: normalizeToolName(toolName),
      arguments: args,
      fullMatch: match[0],
      startIndex,
      endIndex: startIndex + match[0].length,
      format: "invoke"
    });
  }
  return results;
}
function parseAllXMLFormats(response) {
  const allResults = [];
  allResults.push(...parseFunctionCallsFormat(response));
  allResults.push(...parseToolCallFormat(response));
  allResults.push(...parseFunctionCallFormat(response));
  allResults.push(...parseToolUseFormat(response));
  allResults.push(...parseInvokeFormat(response));
  const seen = /* @__PURE__ */ new Set();
  const deduped = allResults.filter((result) => {
    if (seen.has(result.startIndex)) {
      return false;
    }
    seen.add(result.startIndex);
    return true;
  });
  deduped.sort((a, b) => a.startIndex - b.startIndex);
  return deduped;
}
function parseAllXMLAsToolCalls(response) {
  return parseAllXMLFormats(response).map(convertToToolCallRequest);
}
function hasAnyXMLToolMarkers(response) {
  return /<function_calls>/i.test(response) || /<tool_call>/i.test(response) || /<function_call\s+/i.test(response) || /<tool_use[\s>]/i.test(response) || /<invoke\s+name=/i.test(response);
}
function stripAllXMLToolMarkers(response) {
  let stripped = response;
  stripped = stripped.replace(/<function_calls>[\s\S]*?<\/function_calls>/gi, "");
  stripped = stripped.replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "");
  stripped = stripped.replace(/<function_call\s+[^>]*>[\s\S]*?<\/function_call>/gi, "");
  stripped = stripped.replace(/<tool_use[\s>][\s\S]*?<\/tool_use>/gi, "");
  stripped = stripped.replace(/<invoke\s+name=["'][^"']*["']>[\s\S]*?<\/invoke>/gi, "");
  stripped = stripped.replace(/\n{3,}/g, "\n\n").replace(/  +/g, " ").trim();
  return stripped;
}

// packages/plugin-types/src/common/host-services.ts
var HOST_SERVICE_GLOBALS = {
  createLogger: "__quilltap_logger_factory",
  appVersion: "__quilltap_app_version"
};
var SERVICE_NAMES = Object.keys(HOST_SERVICE_GLOBALS);
function hostGlobals() {
  return globalThis;
}
function readHostServices() {
  const globals = hostGlobals();
  const services = {};
  const createLogger = globals[HOST_SERVICE_GLOBALS.createLogger];
  if (typeof createLogger === "function") {
    services.createLogger = createLogger;
  }
  const appVersion = globals[HOST_SERVICE_GLOBALS.appVersion];
  if (typeof appVersion === "string") {
    services.appVersion = appVersion;
  }
  return services;
}

// packages/plugin-utils/src/logging/plugin-logger.ts
function getCoreLoggerFactory() {
  return readHostServices().createLogger ?? null;
}
function createConsoleLoggerWithChild(prefix, minLevel = "debug", baseContext = {}) {
  const levels = ["debug", "info", "warn", "error"];
  const shouldLog = (level) => levels.indexOf(level) >= levels.indexOf(minLevel);
  const formatContext = (context) => {
    const merged = { ...baseContext, ...context };
    const entries = Object.entries(merged).filter(([key]) => key !== "context").map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(" ");
    return entries ? ` ${entries}` : "";
  };
  const logger5 = {
    debug: (message, context) => {
      if (shouldLog("debug")) {
        console.debug(`[${prefix}] ${message}${formatContext(context)}`);
      }
    },
    info: (message, context) => {
      if (shouldLog("info")) {
        console.info(`[${prefix}] ${message}${formatContext(context)}`);
      }
    },
    warn: (message, context) => {
      if (shouldLog("warn")) {
        console.warn(`[${prefix}] ${message}${formatContext(context)}`);
      }
    },
    error: (message, context, error) => {
      if (shouldLog("error")) {
        console.error(
          `[${prefix}] ${message}${formatContext(context)}`,
          error ? `
${error.stack || error.message}` : ""
        );
      }
    },
    child: (additionalContext) => {
      return createConsoleLoggerWithChild(prefix, minLevel, {
        ...baseContext,
        ...additionalContext
      });
    }
  };
  return logger5;
}
function createPluginLogger(pluginName, minLevel = "debug") {
  const coreFactory = getCoreLoggerFactory();
  if (coreFactory) {
    return coreFactory(pluginName);
  }
  return createConsoleLoggerWithChild(pluginName, minLevel);
}

// packages/plugin-utils/src/providers/profile-parameters.ts
function applyProfileParameters(body, params, allowlist, normalize) {
  const profile = params.profileParameters;
  if (!profile || typeof profile !== "object") return;
  const bag = profile;
  for (const key of allowlist) {
    const raw = bag[key];
    if (raw === void 0 || raw === null) continue;
    if (typeof raw === "string" && raw === "") continue;
    const value = normalize ? normalize(key, raw, params, body) : raw;
    if (value === void 0) continue;
    body[key] = value;
  }
}

// packages/plugin-utils/src/providers/system-messages.ts
function collapseLeadingSystemMessages(messages) {
  let runLength = 0;
  while (runLength < messages.length && messages[runLength].role === "system") {
    runLength++;
  }
  if (runLength < 2) return messages;
  const run = messages.slice(0, runLength);
  const merged = {
    ...run[0],
    content: run.map((m) => m.content ?? "").filter((c) => c.length > 0).join("\n\n")
  };
  return [merged, ...messages.slice(runLength)];
}

// packages/plugin-utils/src/providers/request-budget.ts
var DEFAULT_REQUEST_TIMEOUT_MS = 3e5;
function resolveRequestTimeoutMs(params, defaultMs = DEFAULT_REQUEST_TIMEOUT_MS) {
  const requested = params.requestTimeoutMs;
  return typeof requested === "number" && requested > 0 ? requested : defaultMs;
}
function buildRequestAbortSignal(params, defaultMs = DEFAULT_REQUEST_TIMEOUT_MS) {
  return AbortSignal.timeout(resolveRequestTimeoutMs(params, defaultMs));
}

// packages/plugin-utils/src/providers/transport.ts
async function openWithFirstByteTimeout(budgetMs, open, controller = new AbortController()) {
  const firstByteTimer = setTimeout(() => controller.abort(), budgetMs);
  try {
    return await open(controller.signal);
  } finally {
    clearTimeout(firstByteTimer);
  }
}
function resolveProfileTimeoutMs(params, defaultMs = DEFAULT_REQUEST_TIMEOUT_MS) {
  const value = params.profileParameters?.request_timeout_seconds;
  const n = typeof value === "number" ? value : typeof value === "string" && value !== "" ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? n * 1e3 : defaultMs;
}
function assertFiniteEmbedding(embedding, providerName) {
  if (!Array.isArray(embedding) || embedding.length === 0) {
    throw new Error(`No embedding returned from ${providerName}`);
  }
  for (let i = 0; i < embedding.length; i++) {
    if (typeof embedding[i] !== "number" || !Number.isFinite(embedding[i])) {
      throw new Error(`${providerName} returned a non-finite (NaN/Inf) embedding`);
    }
  }
}

// packages/plugin-utils/src/host-rewrite.ts
var rewriteLogger = createPluginLogger("host-rewrite");

// packages/plugin-utils/src/version.ts
function getQuilltapVersion() {
  return readHostServices().appVersion ?? "unknown";
}
function getQuilltapUserAgent() {
  return `Quilltap/${getQuilltapVersion()}`;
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
var DEFAULT_REQUEST_TIMEOUT_SECONDS = DEFAULT_REQUEST_TIMEOUT_MS / 1e3;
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
  applyProfileParameters(
    options,
    params,
    OLLAMA_OPTION_PARAM_ALLOWLIST,
    (key, value) => normalizeOption(key, value)
  );
  body.options = options;
  applyProfileParameters(
    body,
    params,
    OLLAMA_TOP_LEVEL_PARAM_ALLOWLIST,
    (key, value) => normalizeTopLevel(key, value)
  );
}
var OLLAMA_METADATA_TIMEOUT_MS = 15e3;

// plugins/dist/qtap-plugin-ollama/provider.ts
var logger = createPluginLogger("qtap-plugin-ollama");
function isThinkRejection(errorText) {
  return /think/i.test(errorText);
}
async function fetchWithThinkRetry(send, requestBody, ctx) {
  let response = await send();
  let errorText = "";
  if (!response.ok) {
    errorText = await response.text();
    if ("think" in requestBody && isThinkRejection(errorText)) {
      logger.warn("Ollama rejected the think parameter; retrying without it", {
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
            function: tc.function
          }))
        };
      }
      return {
        role: m.role,
        content: m.content
      };
    });
    const messages = collapseLeadingSystemMessages(mappedMessages);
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
          "User-Agent": getQuilltapUserAgent()
        },
        body: JSON.stringify(requestBody),
        // Non-streaming: the whole exchange is one JSON blob, so bounding the
        // entire request is right. A local endpoint that stops answering — a
        // model still loading, a crashed runner — fails instead of hanging.
        signal: buildRequestAbortSignal(params, resolveProfileTimeoutMs(params))
      });
      const { response, errorText } = await fetchWithThinkRetry(doFetch, requestBody, {
        context: "OllamaProvider.sendMessage",
        model: params.model,
        enableThinking
      });
      if (!response.ok) {
        logger.error("Ollama API error response", { context: "OllamaProvider.sendMessage", status: response.status, error: errorText });
        throw new Error(`Ollama API error: ${response.status} ${errorText}`);
      }
      const data = await response.json();
      const rawContent = typeof data.message?.content === "string" ? data.message.content : "";
      const { content, reasoning: inlineReasoning } = extractThinkBlocks(rawContent);
      const nativeThinking = typeof data.message?.thinking === "string" ? data.message.thinking : "";
      const reasoningContent = nativeThinking + inlineReasoning;
      if (reasoningContent) {
        logger.debug("Ollama response carried reasoning", {
          context: "OllamaProvider.sendMessage",
          model: params.model,
          enableThinking,
          nativeChars: nativeThinking.length,
          inlineChars: inlineReasoning.length
        });
      }
      return {
        content,
        finishReason: data.done ? "stop" : "length",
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
      logger.error("Ollama sendMessage failed", { context: "OllamaProvider.sendMessage", baseUrl: this.baseUrl }, error instanceof Error ? error : void 0);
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
        return openWithFirstByteTimeout(
          resolveRequestTimeoutMs(params, resolveProfileTimeoutMs(params)),
          (signal) => fetch(`${this.baseUrl}/api/chat`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "User-Agent": getQuilltapUserAgent()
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
        logger.error("Ollama streaming API error", { context: "OllamaProvider.streamMessage", status: response.status, error: errorText });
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
            try {
              const data = JSON.parse(trimmedLine);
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
              if (data.done) {
                streamEnded = true;
                const tail = thinkParser.flush();
                if (thinkParser.reasoning.length > inlineReasoningSeen) {
                  reasoningSoFar += thinkParser.reasoning.slice(inlineReasoningSeen);
                  inlineReasoningSeen = thinkParser.reasoning.length;
                }
                if (tail) {
                  chunkCount++;
                  totalContent += tail;
                  yield { content: tail, done: false };
                }
                if (reasoningSoFar) {
                  logger.debug("Ollama stream carried reasoning", {
                    context: "OllamaProvider.streamMessage",
                    model: lastModel,
                    enableThinking,
                    reasoningChars: reasoningSoFar.length,
                    inlineChars: inlineReasoningSeen
                  });
                }
                const rawResponse = {
                  model: lastModel,
                  message: {
                    role: "assistant",
                    content: totalContent
                  }
                };
                if (toolCalls.length > 0) {
                  const normalizedToolCalls = toolCalls.map((tc) => ({
                    id: tc.id,
                    type: "function",
                    function: {
                      name: tc.function?.name,
                      // Arguments may already be an object (Ollama) or string (OpenAI)
                      arguments: typeof tc.function?.arguments === "string" ? tc.function.arguments : JSON.stringify(tc.function?.arguments || {})
                    }
                  }));
                  rawResponse.tool_calls = normalizedToolCalls;
                }
                yield {
                  content: "",
                  done: true,
                  usage: {
                    promptTokens: totalPromptTokens,
                    completionTokens: totalCompletionTokens,
                    totalTokens: totalPromptTokens + totalCompletionTokens
                  },
                  attachmentResults,
                  rawResponse,
                  ...reasoningSoFar ? { reasoningContent: reasoningSoFar } : {}
                };
              }
            } catch (e) {
              if (done) {
                logger.debug("Discarding unparseable Ollama stream tail", {
                  context: "OllamaProvider.streamMessage",
                  provider: "ollama",
                  line: trimmedLine.substring(0, 100),
                  error: e instanceof Error ? e.message : String(e)
                });
              } else {
                logger.warn("Failed to parse Ollama stream line", {
                  context: "OllamaProvider.streamMessage",
                  provider: "ollama",
                  line: trimmedLine.substring(0, 100),
                  error: e instanceof Error ? e.message : String(e)
                });
              }
            }
          }
          if (done) {
            streamEnded = true;
            break;
          }
        }
      } finally {
        if (!streamEnded) {
          logger.debug("Ollama stream left before it ended; cancelling the request", {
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
      logger.error("Ollama streamMessage failed", { context: "OllamaProvider.streamMessage", baseUrl: this.baseUrl }, error instanceof Error ? error : void 0);
      throw error;
    }
  }
  async validateApiKey(apiKey) {
    try {
      const response = await fetch(`${this.baseUrl}/api/tags`, {
        method: "GET",
        headers: {
          "User-Agent": getQuilltapUserAgent()
        },
        signal: AbortSignal.timeout(OLLAMA_METADATA_TIMEOUT_MS)
      });
      const isValid = response.ok;
      return isValid;
    } catch (error) {
      logger.error("Ollama server validation failed", { context: "OllamaProvider.validateApiKey", baseUrl: this.baseUrl }, error instanceof Error ? error : void 0);
      return false;
    }
  }
  async getAvailableModels(apiKey) {
    try {
      const response = await fetch(`${this.baseUrl}/api/tags`, {
        method: "GET",
        headers: {
          "User-Agent": getQuilltapUserAgent()
        },
        signal: AbortSignal.timeout(OLLAMA_METADATA_TIMEOUT_MS)
      });
      if (!response.ok) {
        logger.error("Failed to fetch Ollama models", { context: "OllamaProvider.getAvailableModels", status: response.status });
        throw new Error(`Failed to fetch models: ${response.status}`);
      }
      const data = await response.json();
      const models = data.models?.map((m) => m.name) ?? [];
      return models;
    } catch (error) {
      logger.error("Failed to fetch Ollama models", { context: "OllamaProvider.getAvailableModels", baseUrl: this.baseUrl }, error instanceof Error ? error : void 0);
      return [];
    }
  }
};

// plugins/dist/qtap-plugin-ollama/model-catalog.ts
var logger2 = createPluginLogger("qtap-plugin-ollama");
var SHOW_CONCURRENCY = 4;
function contextLengthOf(modelInfo) {
  if (!modelInfo) return void 0;
  const arch = modelInfo["general.architecture"];
  if (typeof arch !== "string" || !arch) return void 0;
  const value = modelInfo[`${arch}.context_length`];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : void 0;
}
async function showModel(baseUrl, name) {
  const response = await fetch(`${baseUrl}/api/show`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": getQuilltapUserAgent() },
    body: JSON.stringify({ model: name }),
    signal: AbortSignal.timeout(OLLAMA_METADATA_TIMEOUT_MS)
  });
  if (!response.ok) {
    throw new Error(`Ollama /api/show failed for ${name}: ${response.status}`);
  }
  const data = await response.json();
  const caps = Array.isArray(data.capabilities) ? data.capabilities : void 0;
  if (caps && caps.includes("embedding") && !caps.includes("completion")) {
    logger2.debug("Skipping embedding-only model", { context: "getModelCatalog", model: name });
    return null;
  }
  const info = { id: name, name, contextWindow: contextLengthOf(data.model_info) };
  if (caps) {
    info.supportsTools = caps.includes("tools");
    info.supportsImages = caps.includes("vision");
    info.supportsThinking = caps.includes("thinking");
  }
  return info;
}
async function fetchOllamaModelCatalog(baseUrl) {
  const tagsResponse = await fetch(`${baseUrl}/api/tags`, {
    method: "GET",
    headers: { "User-Agent": getQuilltapUserAgent() },
    signal: AbortSignal.timeout(OLLAMA_METADATA_TIMEOUT_MS)
  });
  if (!tagsResponse.ok) {
    logger2.error("Ollama model catalog listing failed", { context: "getModelCatalog", baseUrl, status: tagsResponse.status });
    throw new Error(`Ollama /api/tags failed: ${tagsResponse.status}`);
  }
  const tags = await tagsResponse.json();
  const names = (tags.models ?? []).map((m) => m.name ?? m.model).filter((n) => !!n);
  const results = new Array(names.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < names.length) {
      const i = next++;
      results[i] = await showModel(baseUrl, names[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(SHOW_CONCURRENCY, names.length) }, worker));
  const catalog = results.filter((m) => m !== null);
  logger2.debug("Fetched Ollama model catalog", { context: "getModelCatalog", baseUrl, listed: names.length, count: catalog.length });
  return catalog;
}

// plugins/dist/qtap-plugin-ollama/embedding-provider.ts
var logger3 = createPluginLogger("qtap-plugin-ollama");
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
        "User-Agent": getQuilltapUserAgent()
      },
      body: JSON.stringify(requestPayload),
      signal: buildRequestAbortSignal({})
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
      const errorMessage = error.error || response.statusText;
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
    assertFiniteEmbedding(embedding, "Ollama");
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
        "User-Agent": getQuilltapUserAgent()
      },
      body: JSON.stringify({ model, prompt: text }),
      signal: buildRequestAbortSignal({})
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      const errorMessage = error.error || response.statusText;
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
    assertFiniteEmbedding(embedding, "Ollama");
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
          "User-Agent": getQuilltapUserAgent()
        },
        body: JSON.stringify({ model }),
        signal: AbortSignal.timeout(OLLAMA_METADATA_TIMEOUT_MS)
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
   * Get available embedding models from Ollama
   *
   * @param apiKey Ignored for Ollama
   * @returns Array of model names that support embeddings
   */
  async getAvailableModels(apiKey) {
    try {
      const response = await fetch(`${this.baseUrl}/api/tags`, {
        headers: {
          "User-Agent": getQuilltapUserAgent()
        },
        signal: AbortSignal.timeout(OLLAMA_METADATA_TIMEOUT_MS)
      });
      if (!response.ok) {
        return [];
      }
      const data = await response.json();
      const models = data.models?.map((m) => m.name) || [];
      return models;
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
          "User-Agent": getQuilltapUserAgent()
        },
        signal: AbortSignal.timeout(OLLAMA_METADATA_TIMEOUT_MS)
      });
      return response.ok;
    } catch {
      return false;
    }
  }
};

// plugins/dist/qtap-plugin-ollama/index.ts
var logger4 = createPluginLogger("qtap-plugin-ollama");
var metadata = {
  providerName: "OLLAMA",
  displayName: "Ollama",
  description: "Local Ollama LLM models for offline AI inference",
  colors: {
    bg: "bg-gray-100",
    text: "text-gray-800",
    icon: "text-gray-600"
  },
  abbreviation: "OLL"
};
var config = {
  requiresApiKey: false,
  requiresBaseUrl: true,
  baseUrlLabel: "Ollama Base URL",
  baseUrlDefault: "http://localhost:11434"
};
var capabilities = {
  chat: true,
  imageGeneration: false,
  embeddings: true,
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
var plugin = {
  metadata,
  icon: {
    viewBox: "0 0 24 24",
    paths: [
      { d: "M7 2l2 5h6l2-5h-2l-1.5 3h-3L9 2H7zM12 8a6 6 0 100 12 6 6 0 000-12zm-2 4a1 1 0 110 2 1 1 0 010-2zm4 0a1 1 0 110 2 1 1 0 010-2z", fill: "currentColor", fillRule: "evenodd" }
    ]
  },
  config,
  capabilities,
  attachmentSupport,
  // Runtime configuration
  messageFormat,
  charsPerToken: 3.5,
  toolFormat: "openai",
  // Ollama uses OpenAI-compatible format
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
   * Factory method to create an Ollama LLM provider instance
   * Requires baseUrl parameter for Ollama server connection
   */
  createProvider: (baseUrl) => {
    const url = baseUrl || config.baseUrlDefault;
    return new OllamaProvider(url);
  },
  /**
   * Ollama does not support image generation
   */
  createImageProvider: (baseUrl) => {
    throw new Error("Ollama does not support image generation");
  },
  /**
   * Factory method to create an Ollama embedding provider instance
   */
  createEmbeddingProvider: (baseUrl) => {
    const url = baseUrl || config.baseUrlDefault;
    return new OllamaEmbeddingProvider(url);
  },
  /**
   * Get list of available models from Ollama server
   * No API key required, uses baseUrl to connect to local/remote Ollama instance
   */
  getAvailableModels: async (apiKey, baseUrl) => {
    const url = baseUrl || config.baseUrlDefault;
    try {
      const provider = new OllamaProvider(url);
      const models = await provider.getAvailableModels(apiKey);
      return models;
    } catch (error) {
      logger4.error("Failed to fetch Ollama models", { context: "plugin.getAvailableModels", baseUrl: url }, error instanceof Error ? error : void 0);
      return [];
    }
  },
  /**
   * Live, detailed model list (context window, tools, vision, thinking).
   * Throws on failure so the host does not cache a partial list.
   */
  getModelCatalog: async (apiKey, baseUrl) => {
    const url = baseUrl || config.baseUrlDefault;
    logger4.debug("Fetching Ollama model catalog", { context: "plugin.getModelCatalog", baseUrl: url });
    return fetchOllamaModelCatalog(url);
  },
  /**
   * Validate Ollama server connection
   * Ollama doesn't use API keys, just verifies server is reachable
   */
  validateApiKey: async (apiKey, baseUrl) => {
    const url = baseUrl || config.baseUrlDefault;
    try {
      const provider = new OllamaProvider(url);
      const isValid = await provider.validateApiKey(apiKey);
      return isValid;
    } catch (error) {
      logger4.error("Error validating Ollama server", { context: "plugin.validateApiKey", baseUrl: url }, error instanceof Error ? error : void 0);
      return false;
    }
  },
  /**
   * Get static model information
   * Returns cached information about common Ollama models
   */
  getModelInfo: () => {
    return [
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
  },
  /**
   * Get embedding models supported by Ollama
   * Returns static information about available embedding models
   */
  getEmbeddingModels: () => {
    return [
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
  },
  /**
   * Render the Ollama icon
   */
  /**
   * Format tools from OpenAI format to OpenAI format
   * Ollama uses OpenAI format, with Grok constraints applied if needed
   *
   * @param tools Array of tools in OpenAI format
   * @returns Array of tools in OpenAI format
   */
  formatTools: (tools) => {
    try {
      const formattedTools = [];
      for (const tool of tools) {
        if (!("function" in tool)) {
          logger4.warn("Skipping tool with invalid format", {
            context: "plugin.formatTools"
          });
          continue;
        }
        formattedTools.push(tool);
      }
      return formattedTools;
    } catch (error) {
      logger4.error(
        "Error formatting tools for Ollama",
        { context: "plugin.formatTools" },
        error instanceof Error ? error : void 0
      );
      return [];
    }
  },
  /**
   * Parse tool calls from Ollama response format
   * Extracts tool calls from Ollama API responses (OpenAI format)
   *
   * @param response Ollama API response object
   * @returns Array of tool call requests
   */
  parseToolCalls: (response) => {
    try {
      const toolCalls = parseOpenAIToolCalls(response);
      return toolCalls;
    } catch (error) {
      logger4.error(
        "Error parsing tool calls from Ollama response",
        { context: "plugin.parseToolCalls" },
        error instanceof Error ? error : void 0
      );
      return [];
    }
  },
  /**
   * Detect spontaneous XML tool call markers in Ollama text responses
   * Checks all XML formats since local models are unpredictable
   */
  hasTextToolMarkers(text) {
    return hasAnyXMLToolMarkers(text);
  },
  /**
   * Parse spontaneous XML tool calls from Ollama text responses
   */
  parseTextToolCalls(text) {
    try {
      const results = parseAllXMLAsToolCalls(text);
      return results;
    } catch (error) {
      logger4.error(
        "Error parsing text tool calls",
        { context: "ollama.parseTextToolCalls" },
        error instanceof Error ? error : void 0
      );
      return [];
    }
  },
  /**
   * Strip spontaneous XML tool call markers from Ollama text responses
   */
  stripTextToolMarkers(text) {
    return stripAllXMLToolMarkers(text);
  }
};
var qtap_plugin_ollama_default = plugin;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  plugin
});
