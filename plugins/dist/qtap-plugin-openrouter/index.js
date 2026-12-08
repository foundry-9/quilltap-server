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

// plugins/dist/qtap-plugin-openrouter/index.ts
var qtap_plugin_openrouter_exports = {};
__export(qtap_plugin_openrouter_exports, {
  default: () => qtap_plugin_openrouter_default,
  plugin: () => plugin
});
module.exports = __toCommonJS(qtap_plugin_openrouter_exports);

// plugins/dist/qtap-plugin-openrouter/cache-breakpoints.ts
var MAX_CLAUDE_CACHE_BREAKPOINTS = 4;
var MIN_MESSAGES_FOR_MID_BREAKPOINT = 20;
var MID_BREAKPOINT_STEP = 15;
function claudeCacheControl(ttl) {
  return ttl === "1h" ? { type: "ephemeral", ttl: "1h" } : { type: "ephemeral" };
}
function markMessage(messages, index, cc) {
  const msg = messages[index];
  if (!msg) return false;
  const content = msg.content;
  if (typeof content === "string") {
    if (content.length === 0) return false;
    messages[index] = { ...msg, content: [{ type: "text", text: content, cache_control: cc }] };
    return true;
  }
  if (Array.isArray(content) && content.length > 0) {
    const last = content[content.length - 1];
    if (last?.cache_control) return true;
    if (last?.type !== "text") return false;
    messages[index] = { ...msg, content: [...content.slice(0, -1), { ...last, cache_control: cc }] };
    return true;
  }
  return false;
}
function liftAll(messages) {
  for (let i = 0; i < messages.length; i++) {
    const content = messages[i].content;
    if (typeof content === "string" && content.length > 0) {
      messages[i] = { ...messages[i], content: [{ type: "text", text: content }] };
    }
  }
}
function applyClaudeCacheBreakpoints(messages, hostMarked, ttl) {
  if (messages.length === 0) return [];
  liftAll(messages);
  const cc = claudeCacheControl(ttl);
  const placed = [];
  const tryMark = (index) => {
    if (index < 0 || placed.length >= MAX_CLAUDE_CACHE_BREAKPOINTS || placed.includes(index)) return false;
    if (messages[index]?.role === "system" && placed.length > 0) return false;
    if (!markMessage(messages, index, cc)) return false;
    placed.push(index);
    return true;
  };
  const firstSystem = messages.findIndex((m) => m.role === "system");
  if (firstSystem >= 0) tryMark(firstSystem);
  let latestUser = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      latestUser = i;
      break;
    }
  }
  const last = messages.length - 1;
  const toolLoop = latestUser >= 0 && messages.slice(latestUser + 1).some((m) => m.role === "tool");
  const variable = toolLoop ? -1 : latestUser;
  let tailIndex = -1;
  if (toolLoop && messages[last]?.role === "tool" && tryMark(last)) tailIndex = last;
  if (latestUser > firstSystem) {
    if (tryMark(latestUser - 1) && tailIndex < 0) tailIndex = latestUser - 1;
    let runStart = latestUser;
    while (runStart - 1 > firstSystem && messages[runStart - 1].role === "user") runStart--;
    for (let i = runStart - 1; i > firstSystem; i--) {
      if (messages[i].role === "system") continue;
      if (placed.includes(i) || tryMark(i)) break;
    }
  }
  for (const index of [...hostMarked].sort((a, b) => a - b)) {
    if (index !== variable) tryMark(index);
  }
  if (messages.length >= MIN_MESSAGES_FOR_MID_BREAKPOINT) {
    const stepped = Math.floor((messages.length - MID_BREAKPOINT_STEP) / MID_BREAKPOINT_STEP) * MID_BREAKPOINT_STEP;
    const role = messages[stepped]?.role;
    if (stepped > firstSystem && (tailIndex < 0 || stepped < tailIndex) && (role === "user" || role === "assistant")) {
      tryMark(stepped);
    }
  }
  return placed;
}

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

// packages/plugin-types/src/common/errors.ts
var PluginError = class extends Error {
  constructor(message, code, pluginName) {
    super(message);
    this.code = code;
    this.pluginName = pluginName;
    this.name = "PluginError";
  }
};
var ProviderApiError = class extends PluginError {
  constructor(message, statusCode, response, pluginName) {
    super(message, "PROVIDER_API_ERROR", pluginName);
    this.statusCode = statusCode;
    this.response = response;
    this.name = "ProviderApiError";
  }
};
var ModerationRejectionError = class extends ProviderApiError {
  constructor(message, statusCode, providerReason, pluginName) {
    super(message, statusCode, void 0, pluginName);
    this.providerReason = providerReason;
    this.code = "MODERATION_REJECTED";
    this.name = "ModerationRejectionError";
  }
};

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
  const logger7 = {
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
  return logger7;
}
function createPluginLogger(pluginName, minLevel = "debug") {
  const coreFactory = getCoreLoggerFactory();
  if (coreFactory) {
    return coreFactory(pluginName);
  }
  return createConsoleLoggerWithChild(pluginName, minLevel);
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

// packages/plugin-utils/src/host-rewrite.ts
var rewriteLogger = createPluginLogger("host-rewrite");

// packages/plugin-utils/src/version.ts
function getQuilltapVersion() {
  return readHostServices().appVersion ?? "unknown";
}
function getQuilltapUserAgent() {
  return `Quilltap/${getQuilltapVersion()}`;
}

// plugins/dist/qtap-plugin-openrouter/openrouter-api.ts
var logger = createPluginLogger("qtap-plugin-openrouter");
var OPENROUTER_API_BASE = "https://openrouter.ai/api/v1";
function openRouterHeaders(apiKey) {
  return {
    "Content-Type": "application/json",
    "Authorization": `Bearer ${apiKey}`,
    "HTTP-Referer": process.env.BASE_URL || "http://localhost:3000",
    "X-Title": "Quilltap",
    "User-Agent": getQuilltapUserAgent()
  };
}
async function assertOk(response, what) {
  if (response.ok) return;
  const errorText = await response.text().catch(() => "");
  logger.error("OpenRouter API error", { context: what, status: response.status, error: errorText });
  throw new Error(`OpenRouter API error: ${response.status} - ${errorText}`);
}
async function getModelList(path, apiKey) {
  const response = await fetch(`${OPENROUTER_API_BASE}${path}`, {
    method: "GET",
    headers: openRouterHeaders(apiKey),
    signal: buildRequestAbortSignal({})
  });
  await assertOk(response, `GET ${path}`);
  const payload = await response.json();
  if (!Array.isArray(payload?.data)) {
    throw new Error(`OpenRouter ${path} response had no data array`);
  }
  const models = payload.data.filter((m) => typeof m?.id === "string");
  logger.debug("Fetched OpenRouter model list", { context: `GET ${path}`, count: models.length });
  return models;
}
function listOpenRouterModels(apiKey) {
  return getModelList("/models", apiKey);
}
function listOpenRouterEmbeddingModels(apiKey) {
  return getModelList("/embeddings/models", apiKey);
}
async function createOpenRouterEmbeddings(apiKey, request) {
  logger.debug("OpenRouter embeddings request", {
    context: "POST /embeddings",
    model: request.model,
    inputs: Array.isArray(request.input) ? request.input.length : 1,
    dimensions: request.dimensions
  });
  const response = await fetch(`${OPENROUTER_API_BASE}/embeddings`, {
    method: "POST",
    headers: openRouterHeaders(apiKey),
    body: JSON.stringify({
      input: request.input,
      model: request.model,
      ...request.dimensions !== void 0 ? { dimensions: request.dimensions } : {}
    }),
    signal: buildRequestAbortSignal({})
  });
  await assertOk(response, "POST /embeddings");
  const payload = await response.json();
  if (!Array.isArray(payload?.data)) {
    throw new Error("OpenRouter embeddings response had no data array");
  }
  return payload;
}

// plugins/dist/qtap-plugin-openrouter/provider.ts
var logger2 = createPluginLogger("qtap-plugin-openrouter");
var CHAT_COMPLETIONS_URL = `${OPENROUTER_API_BASE}/chat/completions`;
function describeChatCompletionsBody(body) {
  return {
    model: body.model,
    models: body.models,
    stream: body.stream,
    messageCount: Array.isArray(body.messages) ? body.messages.length : 0,
    toolCount: Array.isArray(body.tools) ? body.tools.length : 0,
    provider: body.provider,
    plugins: body.plugins,
    responseFormat: body.response_format?.type,
    hasUser: typeof body.user === "string",
    hasSessionId: typeof body.session_id === "string",
    cacheBreakpoints: Array.isArray(body.messages) ? body.messages.filter((m) => Array.isArray(m.content) && m.content.some((p) => p?.cache_control)).length : 0,
    reasoning: body.reasoning
  };
}
function reasoningDeltaText(delta) {
  if (!delta) return "";
  if (typeof delta.reasoning === "string" && delta.reasoning) return delta.reasoning;
  if (!Array.isArray(delta.reasoning_details)) return "";
  let text = "";
  for (const detail of delta.reasoning_details) {
    if (detail?.type === "reasoning.text" && typeof detail.text === "string") {
      text += detail.text;
    } else if (detail?.type === "reasoning.summary" && typeof detail.summary === "string") {
      text += detail.summary;
    } else if (detail?.type === "reasoning.summary" && typeof detail.text === "string") {
      text += detail.text;
    }
  }
  return text;
}
function isAnthropicRoutedModel(model) {
  return typeof model === "string" && /^~?anthropic\//.test(model);
}
function readOpenRouterUsage(raw) {
  const read = Number(raw?.prompt_tokens_details?.cached_tokens) || 0;
  const written = Number(raw?.prompt_tokens_details?.cache_write_tokens) || 0;
  const cacheUsage = read > 0 || written > 0 ? {
    ...read > 0 ? { cacheReadInputTokens: read, cachedTokens: read } : {},
    ...written > 0 ? { cacheCreationInputTokens: written } : {}
  } : void 0;
  return {
    usage: {
      promptTokens: Math.max(0, (raw?.prompt_tokens ?? 0) - read),
      completionTokens: raw?.completion_tokens ?? 0,
      totalTokens: Math.max(0, (raw?.total_tokens ?? 0) - read)
    },
    ...cacheUsage ? { cacheUsage } : {}
  };
}
function resolveProviderPrefs(profileParams) {
  if (!profileParams) return void 0;
  const merged = { ...profileParams.providerPreferences ?? {} };
  if (profileParams.enableZDR === true) {
    merged.dataCollection = "deny";
  }
  return Object.keys(merged).length > 0 ? merged : void 0;
}
var SUPPORTED_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp"
];
var OpenRouterProvider = class {
  constructor() {
    this.supportsFileAttachments = true;
    this.supportedMimeTypes = SUPPORTED_IMAGE_MIME_TYPES;
    this.supportsWebSearch = true;
  }
  /**
   * Build the OpenAI Chat Completions content field for a message.
   * Returns a plain string when there are no image attachments, or a
   * content-parts array (text + image_url) for vision-model requests.
   */
  buildMessageContent(m) {
    const images = (m.attachments ?? []).filter(
      (a) => SUPPORTED_IMAGE_MIME_TYPES.includes(a.mimeType) && (a.data || a.url)
    );
    if (images.length === 0) return m.content;
    const parts = [];
    if (m.content) parts.push({ type: "text", text: m.content });
    for (const img of images) {
      const url = img.url ?? `data:${img.mimeType};base64,${img.data}`;
      parts.push({ type: "image_url", image_url: { url } });
    }
    return parts;
  }
  /**
   * Categorize attachments into sent (image attachments now formatted
   * inline as content parts) and failed (everything else — non-image
   * MIME types and image rows missing both data and url).
   */
  collectAttachmentResults(params) {
    const sent = [];
    const failed = [];
    for (const msg of params.messages) {
      for (const a of msg.attachments ?? []) {
        if (SUPPORTED_IMAGE_MIME_TYPES.includes(a.mimeType)) {
          if (a.data || a.url) {
            sent.push(a.id);
          } else {
            failed.push({ id: a.id, error: "Image attachment missing data and url" });
          }
        } else {
          failed.push({
            id: a.id,
            error: `OpenRouter ${a.mimeType} attachments are not yet implemented`
          });
        }
      }
    }
    return { sent, failed };
  }
  async sendMessage(params, apiKey) {
    const attachmentResults = this.collectAttachmentResults(params);
    return this.sendViaChatCompletions(params, apiKey, attachmentResults);
  }
  /** The messages that reach the wire: orphan tool messages (no toolCallId) are dropped. */
  sendableMessages(params) {
    return params.messages.filter((m) => !(m.role === "tool" && !m.toolCallId));
  }
  /**
   * Indexes, in the built `messages` array, of the messages the host flagged
   * with `cacheControl` (the summary head).
   */
  hostCacheMarks(params) {
    const marks = /* @__PURE__ */ new Set();
    this.sendableMessages(params).forEach((m, i) => {
      if (m.cacheControl?.type === "ephemeral") marks.add(i);
    });
    return marks;
  }
  /**
   * Build the OpenAI Chat Completions `messages` array: tool results keyed by
   * `tool_call_id`, assistant tool calls, and image attachments formatted
   * inline as content parts (buildMessageContent). Orphan tool messages
   * (no toolCallId) are dropped.
   */
  buildChatCompletionsMessages(params) {
    return this.sendableMessages(params).map((m) => {
      if (m.role === "tool" && m.toolCallId) {
        return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
      }
      if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
        return {
          role: "assistant",
          content: m.content || null,
          tool_calls: m.toolCalls.map((tc) => ({ id: tc.id, type: tc.type, function: tc.function }))
        };
      }
      return {
        role: m.role,
        content: this.buildMessageContent(m)
      };
    });
  }
  /**
   * The one Chat Completions request body (snake_case wire shape). Both fetch
   * paths — {@link sendViaChatCompletions} and {@link streamViaChatCompletions}
   * — call this, and no field may be set on a body anywhere else; the two
   * bodies differ only in `stream`. This is what keeps ZDR, provider
   * preferences, fallbacks, structured output and web search from drifting
   * between turn shapes again (#145).
   */
  buildChatCompletionsBody(params, stream) {
    const body = {
      model: params.model,
      messages: this.buildChatCompletionsMessages(params),
      stream,
      temperature: params.temperature ?? 0.7,
      max_tokens: params.maxTokens ?? 4096,
      top_p: params.topP ?? 1,
      stop: params.stop
    };
    if (typeof params.cacheKey === "string" && params.cacheKey.length > 0) {
      body.user = params.cacheKey;
      body.prompt_cache_key = params.cacheKey;
      if (params.cacheKey.length <= 256) body.session_id = params.cacheKey;
    }
    if (params.tools && params.tools.length > 0) {
      body.tools = params.tools.map((tool) => ({
        type: "function",
        function: {
          name: tool.function?.name || tool.name,
          description: tool.function?.description || tool.description,
          parameters: tool.function?.parameters || tool.parameters
        }
      }));
      body.tool_choice = "auto";
    }
    if (params.webSearchEnabled) {
      body.plugins = [{ id: "web", max_results: 5 }];
    }
    if (params.responseFormat) {
      if (params.responseFormat.type === "json_schema" && params.responseFormat.jsonSchema) {
        body.response_format = {
          type: "json_schema",
          json_schema: {
            name: params.responseFormat.jsonSchema.name,
            strict: params.responseFormat.jsonSchema.strict ?? true,
            schema: params.responseFormat.jsonSchema.schema
          }
        };
      } else if (params.responseFormat.type !== "text") {
        body.response_format = { type: params.responseFormat.type };
      }
    }
    const profileParams = params.profileParameters;
    if (profileParams?.enablePromptCaching === true && isAnthropicRoutedModel(params.model)) {
      const placed = applyClaudeCacheBreakpoints(
        body.messages,
        this.hostCacheMarks(params),
        profileParams.cacheTTL
      );
      logger2.debug("Placed Claude prompt-cache breakpoints", {
        context: "OpenRouterProvider.buildChatCompletionsBody",
        model: params.model,
        ttl: profileParams.cacheTTL ?? "5m",
        breakpoints: placed
      });
    }
    if (profileParams?.fallbackModels?.length) {
      body.models = [params.model, ...profileParams.fallbackModels];
      delete body.model;
    }
    const providerPrefs = resolveProviderPrefs(profileParams);
    if (providerPrefs) {
      const provider = {};
      if (providerPrefs.order) provider.order = providerPrefs.order;
      if (providerPrefs.allowFallbacks !== void 0) provider.allow_fallbacks = providerPrefs.allowFallbacks;
      if (providerPrefs.requireParameters) provider.require_parameters = providerPrefs.requireParameters;
      if (providerPrefs.dataCollection) provider.data_collection = providerPrefs.dataCollection;
      if (providerPrefs.ignore) provider.ignore = providerPrefs.ignore;
      if (providerPrefs.only) provider.only = providerPrefs.only;
      body.provider = provider;
    }
    const reasoningEffort = profileParams?.reasoningEffort;
    body.reasoning = typeof reasoningEffort === "string" && reasoningEffort.length > 0 ? { effort: reasoningEffort, exclude: false } : { exclude: false };
    return body;
  }
  chatCompletionsHeaders(apiKey) {
    return openRouterHeaders(apiKey);
  }
  /**
   * Non-streaming send via the OpenAI Chat Completions endpoint using a direct
   * fetch, bypassing the SDK's client-side validation that rejects image
   * content-parts. Used for the vision (image attachment) send path — the
   * non-streaming counterpart to {@link streamViaChatCompletions}.
   */
  async sendViaChatCompletions(params, apiKey, attachmentResults) {
    const body = this.buildChatCompletionsBody(params, false);
    logger2.debug("OpenRouter Chat Completions send", {
      context: "OpenRouterProvider.sendViaChatCompletions",
      ...describeChatCompletionsBody(body)
    });
    let response;
    try {
      response = await fetch(CHAT_COMPLETIONS_URL, {
        method: "POST",
        headers: this.chatCompletionsHeaders(apiKey),
        body: JSON.stringify(body),
        // Non-streaming: the whole exchange is one JSON blob, so bounding the
        // entire request (headers + body) is correct.
        signal: buildRequestAbortSignal(params)
      });
    } catch (error) {
      logger2.error("Error in sendViaChatCompletions", {
        context: "OpenRouterProvider.sendViaChatCompletions"
      }, error instanceof Error ? error : void 0);
      throw error;
    }
    if (!response.ok) {
      const errorText = await response.text();
      logger2.error("OpenRouter API error", {
        context: "OpenRouterProvider.sendViaChatCompletions",
        status: response.status,
        error: errorText
      });
      throw new Error(`OpenRouter API error: ${response.status} - ${errorText}`);
    }
    const data = await response.json();
    const choice = data.choices?.[0];
    const content = choice?.message?.content;
    const contentStr = typeof content === "string" ? content : "";
    const finishReason = choice?.finish_reason || "stop";
    const reasoningContent = choice?.message?.reasoning;
    const { usage, cacheUsage } = readOpenRouterUsage(data.usage);
    logger2.debug("OpenRouter Chat Completions send finished", {
      context: "OpenRouterProvider.sendViaChatCompletions",
      finishReason,
      usage,
      cacheUsage,
      cost: data.usage?.cost
    });
    return {
      content: contentStr,
      finishReason,
      usage,
      raw: data,
      attachmentResults,
      ...cacheUsage ? { cacheUsage } : {},
      ...reasoningContent && typeof reasoningContent === "string" ? { reasoningContent } : {}
    };
  }
  /**
   * Every streaming turn — plain, tool, image — goes through the direct Chat
   * Completions fetch. The OpenRouter SDK's OpenResponses streaming helper was
   * removed upstream in its 1.5.57 release (#145).
   */
  async *streamMessage(params, apiKey) {
    const attachmentResults = this.collectAttachmentResults(params);
    yield* this.streamViaChatCompletions(params, apiKey, attachmentResults);
  }
  /**
   * Stream via the OpenAI Chat Completions endpoint using a direct fetch and
   * a small SSE reader.
   */
  async *streamViaChatCompletions(params, apiKey, attachmentResults) {
    const body = this.buildChatCompletionsBody(params, true);
    logger2.debug("OpenRouter Chat Completions stream", {
      context: "OpenRouterProvider.streamViaChatCompletions",
      ...describeChatCompletionsBody(body),
      hasImages: attachmentResults.sent.length > 0
    });
    try {
      const response = await openWithFirstByteTimeout(
        resolveRequestTimeoutMs(params),
        (signal) => fetch(CHAT_COMPLETIONS_URL, {
          method: "POST",
          headers: this.chatCompletionsHeaders(apiKey),
          body: JSON.stringify(body),
          signal
        })
      );
      if (!response.ok) {
        const errorText = await response.text();
        logger2.error("OpenRouter API error", {
          context: "OpenRouterProvider.streamViaChatCompletions",
          status: response.status,
          error: errorText
        });
        throw new Error(`OpenRouter API error: ${response.status} - ${errorText}`);
      }
      const reader = response.body?.getReader();
      if (!reader) {
        throw new Error("No response body");
      }
      const decoder = new TextDecoder();
      let buffer = "";
      let usage;
      let cacheUsage;
      let rawProviderUsage = null;
      const toolCalls = [];
      let fetchReasoning = "";
      let refusalText = "";
      const reasoningFieldsSeen = /* @__PURE__ */ new Set();
      let reportedCost;
      let streamFinishReason = null;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          const data = line.slice(6).trim();
          if (data === "[DONE]") continue;
          let chunk;
          try {
            chunk = JSON.parse(data);
          } catch {
            continue;
          }
          const choice = chunk.choices?.[0];
          if (typeof choice?.finish_reason === "string" && choice.finish_reason) {
            streamFinishReason = choice.finish_reason;
          }
          if (choice?.delta?.content) {
            yield {
              content: choice.delta.content,
              done: false
            };
          }
          if (typeof choice?.delta?.reasoning === "string" && choice.delta.reasoning) reasoningFieldsSeen.add("reasoning");
          if (Array.isArray(choice?.delta?.reasoning_details) && choice.delta.reasoning_details.length > 0) {
            reasoningFieldsSeen.add("reasoning_details");
          }
          const deltaReasoning = reasoningDeltaText(choice?.delta);
          if (deltaReasoning) {
            fetchReasoning += deltaReasoning;
            yield { content: "", done: false, reasoningContent: fetchReasoning };
          }
          if (typeof choice?.delta?.refusal === "string" && choice.delta.refusal) {
            refusalText += choice.delta.refusal;
          }
          if (choice?.delta?.tool_calls) {
            for (const tc of choice.delta.tool_calls) {
              const idx = tc.index ?? 0;
              if (!toolCalls[idx]) {
                toolCalls[idx] = {
                  id: tc.id || "",
                  type: "function",
                  function: { name: "", arguments: "" }
                };
              }
              if (tc.id) toolCalls[idx].id = tc.id;
              if (tc.function?.name) toolCalls[idx].function.name += tc.function.name;
              if (tc.function?.arguments) toolCalls[idx].function.arguments += tc.function.arguments;
            }
          }
          if (chunk.usage) {
            if (typeof chunk.usage.cost === "number") reportedCost = chunk.usage.cost;
            ({ usage, cacheUsage } = readOpenRouterUsage(chunk.usage));
            rawProviderUsage = chunk.usage;
          }
        }
      }
      const finalToolCalls = toolCalls.filter(Boolean);
      const finalFinishReason = finalToolCalls.length > 0 ? "tool_calls" : refusalText ? "refusal" : streamFinishReason ?? "stop";
      logger2.debug("OpenRouter stream finished", {
        context: "OpenRouterProvider.streamViaChatCompletions",
        finishReason: finalFinishReason,
        toolCallCount: finalToolCalls.length,
        reasoningChars: fetchReasoning.length,
        reasoningFields: [...reasoningFieldsSeen],
        hasUsage: !!usage,
        usage,
        cacheUsage,
        cost: reportedCost
      });
      const rawResponse = {
        choices: [{
          // snake_case is what the host's finish-reason reader looks for; the
          // camelCase key is kept for anything that already reads it.
          finish_reason: finalFinishReason,
          finishReason: finalFinishReason,
          delta: {
            toolCalls: finalToolCalls.length > 0 ? finalToolCalls : void 0,
            ...refusalText ? { refusal: refusalText } : {}
          }
        }],
        usage
      };
      yield {
        content: "",
        done: true,
        usage,
        attachmentResults,
        rawResponse,
        rawProviderUsage,
        ...cacheUsage ? { cacheUsage } : {},
        ...fetchReasoning ? { reasoningContent: fetchReasoning } : {}
      };
    } catch (error) {
      logger2.error("Error in streamViaChatCompletions", {
        context: "OpenRouterProvider.streamViaChatCompletions"
      }, error instanceof Error ? error : void 0);
      throw error;
    }
  }
  async validateApiKey(apiKey) {
    try {
      await listOpenRouterModels(apiKey);
      return true;
    } catch (error) {
      logger2.error(
        "OpenRouter API key validation failed",
        { provider: "openrouter" },
        error instanceof Error ? error : void 0
      );
      return false;
    }
  }
  async getAvailableModels(apiKey) {
    try {
      const models = await listOpenRouterModels(apiKey);
      return models.map((m) => m.id);
    } catch (error) {
      logger2.error(
        "Failed to fetch OpenRouter models",
        { provider: "openrouter" },
        error instanceof Error ? error : void 0
      );
      return [];
    }
  }
};

// plugins/dist/qtap-plugin-openrouter/model-catalog.ts
var logger3 = createPluginLogger("qtap-plugin-openrouter");
var OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
function positiveNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : void 0;
}
function supportsImageInput(entry) {
  const inputs = entry.architecture?.input_modalities;
  if (Array.isArray(inputs) && inputs.length > 0) return inputs.includes("image");
  const modality = entry.architecture?.modality;
  if (typeof modality === "string" && modality.includes("->")) {
    return modality.split("->")[0].includes("image");
  }
  return void 0;
}
function emitsText(entry) {
  const outputs = entry.architecture?.output_modalities;
  if (Array.isArray(outputs) && outputs.length > 0) return outputs.includes("text");
  return void 0;
}
function mapOpenRouterEntry(entry) {
  const params = Array.isArray(entry.supported_parameters) ? entry.supported_parameters : void 0;
  return {
    id: entry.id,
    name: entry.name || entry.id,
    description: entry.description || void 0,
    contextWindow: positiveNumber(entry.context_length) ?? positiveNumber(entry.top_provider?.context_length),
    maxOutputTokens: positiveNumber(entry.top_provider?.max_completion_tokens),
    supportsImages: supportsImageInput(entry),
    supportsTools: params ? params.includes("tools") : void 0,
    supportsThinking: params ? params.includes("reasoning") || params.includes("include_reasoning") : void 0
  };
}
async function fetchOpenRouterModelCatalog(apiKey) {
  const headers = {
    "User-Agent": getQuilltapUserAgent(),
    "X-Title": getQuilltapUserAgent(),
    "HTTP-Referer": process.env.BASE_URL || "http://localhost:3000"
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const response = await fetch(OPENROUTER_MODELS_URL, { headers, signal: buildRequestAbortSignal({}) });
  if (!response.ok) {
    throw new Error(`OpenRouter model catalog request failed: HTTP ${response.status}`);
  }
  const payload = await response.json();
  if (!Array.isArray(payload.data)) {
    throw new Error("OpenRouter model catalog response had no data array");
  }
  const entries = payload.data.filter(
    (entry) => typeof entry?.id === "string" && emitsText(entry) !== false
  );
  logger3.debug("Fetched OpenRouter model catalog", {
    context: "fetchOpenRouterModelCatalog",
    total: payload.data.length,
    textModels: entries.length
  });
  return entries.map(mapOpenRouterEntry);
}

// plugins/dist/qtap-plugin-openrouter/embedding-provider.ts
var logger4 = createPluginLogger("qtap-plugin-openrouter");
function decodeEmbedding(embeddingData) {
  if (typeof embeddingData !== "string") return embeddingData;
  const buffer = Buffer.from(embeddingData, "base64");
  return Array.from(new Float32Array(buffer.buffer, buffer.byteOffset, buffer.length / 4));
}
function usageOf(response) {
  return response.usage ? {
    promptTokens: response.usage.prompt_tokens,
    totalTokens: response.usage.total_tokens,
    cost: response.usage.cost
  } : void 0;
}
var OpenRouterEmbeddingProvider = class {
  /**
   * Generate an embedding for the given text
   *
   * @param text The text to embed
   * @param model The model to use (e.g., 'openai/text-embedding-3-small')
   * @param apiKey The OpenRouter API key
   * @param options Optional configuration (dimensions, encoding format)
   * @returns The embedding result
   */
  async generateEmbedding(text, model, apiKey, options) {
    const response = await createOpenRouterEmbeddings(apiKey, {
      input: text,
      model,
      dimensions: options?.dimensions
    });
    const embeddingData = response.data[0]?.embedding;
    if (!embeddingData) {
      throw new Error("No embedding returned from OpenRouter");
    }
    const embedding = decodeEmbedding(embeddingData);
    return {
      embedding,
      model: response.model,
      dimensions: embedding.length,
      usage: usageOf(response)
    };
  }
  /**
   * Generate embeddings for multiple texts in a batch
   *
   * @param texts Array of texts to embed
   * @param model The model to use
   * @param apiKey The OpenRouter API key
   * @param options Optional configuration
   * @returns Array of embedding results
   */
  async generateBatchEmbeddings(texts, model, apiKey, options) {
    const response = await createOpenRouterEmbeddings(apiKey, {
      input: texts,
      model,
      dimensions: options?.dimensions
    });
    const usage = usageOf(response);
    const results = [];
    for (const data of response.data) {
      if (!data.embedding) {
        continue;
      }
      const embedding = decodeEmbedding(data.embedding);
      results.push({
        embedding,
        model: response.model,
        dimensions: embedding.length,
        usage
      });
    }
    return results;
  }
  /**
   * Get available embedding models from OpenRouter
   *
   * @param apiKey The OpenRouter API key
   * @returns Array of model IDs, empty when the list cannot be read
   */
  async getAvailableModels(apiKey) {
    try {
      const models = await listOpenRouterEmbeddingModels(apiKey);
      return models.map((m) => m.id);
    } catch (error) {
      logger4.error(
        "Failed to fetch OpenRouter embedding models",
        { context: "OpenRouterEmbeddingProvider.getAvailableModels" },
        error instanceof Error ? error : void 0
      );
      return [];
    }
  }
};

// plugins/dist/qtap-plugin-openrouter/image-provider.ts
var logger5 = createPluginLogger("qtap-plugin-openrouter");
var REFUSAL_PATTERNS = [
  "content moderation",
  "content_policy",
  "content policy",
  "safety system",
  "rejected by content",
  "moderation_blocked",
  "responsible ai",
  "declined to generate",
  "blocked by safety",
  "prompt_blocked",
  "image_safety"
];
function isOpenRouterRefusalBody(body) {
  const lowered = body.toLowerCase();
  return REFUSAL_PATTERNS.some((p) => lowered.includes(p));
}
var FALLBACK_IMAGE_MODELS = [
  "google/gemini-2.5-flash-preview-native-image",
  "google/gemini-3-pro-image-preview",
  "openai/gpt-5-image",
  "openai/gpt-5-image-mini"
];
var OpenRouterImageProvider = class {
  constructor() {
    this.provider = "OPENROUTER";
    this.supportedModels = [...FALLBACK_IMAGE_MODELS];
  }
  async generateImage(params, apiKey) {
    if (!apiKey) {
      throw new Error("OpenRouter provider requires an API key");
    }
    const model = params.model ?? FALLBACK_IMAGE_MODELS[0];
    logger5.debug("Generating image via OpenRouter", {
      context: "OpenRouterImageProvider.generateImage",
      model,
      hasAspectRatio: !!params.aspectRatio,
      hasNegativePrompt: !!params.negativePrompt
    });
    let prompt = params.prompt;
    if (params.negativePrompt) {
      prompt += `

Avoid the following in the image: ${params.negativePrompt}`;
    }
    if (params.style) {
      prompt += `

Use a ${params.style} artistic style.`;
    }
    const body = {
      model,
      messages: [
        { role: "user", content: prompt }
      ],
      modalities: ["image", "text"]
    };
    const imageConfig = {};
    if (params.aspectRatio) {
      imageConfig.aspect_ratio = params.aspectRatio;
    }
    if (params.quality === "hd") {
      imageConfig.image_size = "4K";
    }
    if (Object.keys(imageConfig).length > 0) {
      body.image_config = imageConfig;
    }
    try {
      const response = await fetch(`${OPENROUTER_API_BASE}/chat/completions`, {
        method: "POST",
        headers: openRouterHeaders(apiKey),
        body: JSON.stringify(body),
        signal: buildRequestAbortSignal({})
      });
      if (!response.ok) {
        const errorText = await response.text();
        logger5.error("OpenRouter image generation API error", {
          context: "OpenRouterImageProvider.generateImage",
          status: response.status,
          error: errorText,
          model
        });
        if (isOpenRouterRefusalBody(errorText)) {
          throw new ModerationRejectionError(
            `OpenRouter API error: ${response.status} - ${errorText}`,
            response.status,
            "content refusal",
            "qtap-plugin-openrouter"
          );
        }
        throw new Error(`OpenRouter API error: ${response.status} - ${errorText}`);
      }
      const data = await response.json();
      logger5.debug("OpenRouter image generation raw response structure", {
        context: "OpenRouterImageProvider.generateImage",
        model,
        choiceCount: data.choices?.length,
        hasImages: !!data.choices?.[0]?.message?.images,
        imageCount: data.choices?.[0]?.message?.images?.length,
        contentType: typeof data.choices?.[0]?.message?.content,
        contentIsArray: Array.isArray(data.choices?.[0]?.message?.content)
      });
      return this.parseImageResponse(data);
    } catch (error) {
      logger5.error("Failed to generate image via OpenRouter", {
        context: "OpenRouterImageProvider.generateImage",
        model
      }, error instanceof Error ? error : void 0);
      throw error;
    }
  }
  /**
   * Parse the OpenRouter chat completion response to extract images.
   *
   * OpenRouter returns images in the message.images[] array:
   *   message.images: [{ type: "image_url", image_url: { url: "data:image/png;base64,..." } }]
   *
   * Also handles fallback formats:
   * - Images in content array (multipart content)
   * - Inline data format (Gemini native passthrough)
   */
  parseImageResponse(data) {
    const images = [];
    let textContent = "";
    const choices = data.choices || [];
    for (const choice of choices) {
      const message = choice.message;
      if (!message) continue;
      if (Array.isArray(message.images)) {
        for (const img of message.images) {
          const url = img.image_url?.url || img.url;
          if (url) {
            this.extractImageFromUrl(url, images);
          }
        }
      }
      if (message.refusal) {
        textContent = message.refusal;
      }
      if (typeof message.content === "string" && message.content) {
        textContent = message.content;
      }
      if (Array.isArray(message.content)) {
        for (const part of message.content) {
          if (part.type === "image_url" && part.image_url?.url) {
            this.extractImageFromUrl(part.image_url.url, images);
          } else if (part.type === "text" && part.text) {
            textContent = part.text;
          }
          const inlineData = part.inline_data || part.inlineData;
          if (inlineData?.data) {
            images.push({
              data: inlineData.data,
              mimeType: inlineData.mimeType || inlineData.mime_type || "image/png"
            });
          }
        }
      }
    }
    if (images.length === 0) {
      logger5.error("No images in OpenRouter response", {
        context: "OpenRouterImageProvider.parseImageResponse",
        textContent: textContent.slice(0, 500),
        choiceCount: choices.length,
        messageKeys: choices[0]?.message ? Object.keys(choices[0].message) : []
      });
      if (textContent) {
        const summary = textContent.length > 200 ? textContent.slice(0, 200) + "..." : textContent;
        throw new ModerationRejectionError(
          `Model declined to generate an image: ${summary}`,
          void 0,
          summary,
          "qtap-plugin-openrouter"
        );
      }
      throw new Error("No images returned from OpenRouter API");
    }
    logger5.debug("Successfully parsed image response", {
      context: "OpenRouterImageProvider.parseImageResponse",
      imageCount: images.length
    });
    return {
      images,
      raw: data
    };
  }
  /**
   * Extract image data from a URL (data URI or external URL)
   */
  extractImageFromUrl(url, images) {
    const dataUriMatch = url.match(/^data:(image\/[^;]+);base64,(.+)$/);
    if (dataUriMatch) {
      images.push({
        data: dataUriMatch[2],
        mimeType: dataUriMatch[1]
      });
    } else {
      images.push({ url, mimeType: "image/png" });
    }
  }
  async validateApiKey(apiKey) {
    try {
      await listOpenRouterModels(apiKey);
      return true;
    } catch (error) {
      logger5.error("OpenRouter API key validation failed for image generation", {
        context: "OpenRouterImageProvider.validateApiKey"
      }, error instanceof Error ? error : void 0);
      return false;
    }
  }
  /**
   * Get available image generation models.
   * Dynamically discovers models via the OpenRouter models API by checking
   * each model's output_modalities for "image" support.
   * Returns the static list if no API key is provided; with a key, throws on
   * transport failure or an empty result so the caller can fall back to
   * `supportedModels` and label the list as built-in rather than live.
   */
  async getAvailableModels(apiKey) {
    if (!apiKey) {
      logger5.debug("No API key provided, returning fallback image models", {
        context: "OpenRouterImageProvider.getAvailableModels"
      });
      return [...FALLBACK_IMAGE_MODELS];
    }
    const models = await listOpenRouterModels(apiKey);
    const imageModels = [];
    for (const model of models) {
      const outputModalities = model.output_modalities || model.outputModalities;
      if (Array.isArray(outputModalities) && outputModalities.includes("image")) {
        imageModels.push(model.id);
        continue;
      }
      const outputModality = model.architecture?.outputModality;
      if (typeof outputModality === "string" && outputModality.includes("image")) {
        imageModels.push(model.id);
        continue;
      }
      const genMethods = model.supported_generation_methods;
      if (Array.isArray(genMethods) && genMethods.includes("image")) {
        imageModels.push(model.id);
        continue;
      }
    }
    if (imageModels.length === 0) {
      throw new Error("OpenRouter listed no image-output models for this API key");
    }
    logger5.info("Discovered image generation models from OpenRouter API", {
      context: "OpenRouterImageProvider.getAvailableModels",
      count: imageModels.length,
      models: imageModels.slice(0, 10)
    });
    return imageModels;
  }
};

// plugins/dist/qtap-plugin-openrouter/index.ts
var logger6 = createPluginLogger("qtap-plugin-openrouter");
var metadata = {
  providerName: "OPENROUTER",
  displayName: "OpenRouter",
  description: "OpenRouter provides access to 100+ models including GPT-4, Claude, Gemini, Llama and more with unified pricing",
  colors: {
    bg: "bg-orange-100",
    text: "text-orange-800",
    icon: "text-orange-600"
  },
  abbreviation: "ORT"
};
var config = {
  requiresApiKey: true,
  requiresBaseUrl: false,
  apiKeyLabel: "OpenRouter API Key"
};
var capabilities = {
  chat: true,
  imageGeneration: true,
  embeddings: true,
  webSearch: true,
  toolUse: false
};
var attachmentSupport = {
  supportsAttachments: true,
  supportedMimeTypes: SUPPORTED_IMAGE_MIME_TYPES,
  description: "Images (JPEG, PNG, GIF, WebP) \u2014 requires a vision-capable routed model",
  notes: 'OpenRouter proxies to 100+ models with varying capabilities. The plugin forwards images for any model and lets the host decide: attachments only reach a profile whose "Supports image attachments" flag is set, and the describe-fallback substitutes text otherwise.'
};
var messageFormat = {
  supportsNameField: false,
  supportedRoles: []
};
var cheapModels = {
  defaultModel: "openai/gpt-4o-mini",
  recommendedModels: [
    "openai/gpt-4o-mini",
    "anthropic/claude-3-haiku",
    "google/gemini-2.0-flash",
    "mistralai/mistral-7b-instruct"
  ]
};
var optionsSchema = {
  groups: [
    {
      title: "OpenRouter Options",
      fields: [
        {
          key: "enableZDR",
          label: "Enable Zero Data Retention (ZDR)",
          helpText: "Providers will not store or log your prompts and responses.",
          type: "boolean",
          default: false
        },
        {
          key: "useCustomModel",
          label: "Use Custom Model ID",
          helpText: "Enter an arbitrary model ID not in the fetched list.",
          type: "boolean",
          default: false,
          affects: "modelInput"
        },
        {
          key: "fallbackModels",
          label: "Fallback Models (max 2)",
          type: "multi-enum",
          multiEnumSource: "fetchedModels",
          max: 2,
          default: []
        }
      ]
    },
    {
      title: "Prompt Caching",
      helpText: "OpenAI, Gemini, DeepSeek, Grok, Moonshot and their kin cache repeated context on their own, and Quilltap keeps each character on the same upstream so the shelf stays warm. Claude wants asking: switch this on and OpenRouter places the cache checkpoint itself, advancing it as the conversation grows, so a long-running chat re-reads its history at a tenth the price. The ledger's honest caveat: writing the cache costs a premium over plain input (1.25x for the five-minute shelf, 2x for the hour), so the savings arrive from the second turn onward. Pinning a provider order in the profile also switches off OpenRouter's cache-keeping stickiness.",
      fields: [
        {
          key: "enablePromptCaching",
          label: "Enable Prompt Caching",
          type: "boolean",
          default: false,
          helpText: "Applies to Anthropic (Claude) models; other models ignore it and carry on with their own automatic caching."
        },
        {
          key: "cacheTTL",
          label: "Cache Duration",
          type: "enum",
          default: "5m",
          enumValues: [
            { value: "5m", label: "5 minutes (1.25x write cost)" },
            { value: "1h", label: "1 hour (2x write cost)" }
          ],
          showIf: { field: "enablePromptCaching", equals: true }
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
      { d: "M12 2L2 12l10 10 10-10L12 2zm0 3.5L19.5 12 12 19.5 4.5 12 12 5.5z", fill: "currentColor", fillRule: "evenodd" }
    ]
  },
  config,
  capabilities,
  attachmentSupport,
  // Runtime configuration
  messageFormat,
  charsPerToken: 3.5,
  toolFormat: "openai",
  // OpenRouter uses OpenAI format
  cheapModels,
  defaultContextWindow: 128e3,
  /**
   * Connection-profile options schema rendered by the host's profile editor.
   */
  getProviderOptionsSchema: () => optionsSchema,
  /**
   * Factory method to create an OpenRouter LLM provider instance
   */
  createProvider: (baseUrl) => {
    return new OpenRouterProvider();
  },
  /**
   * Factory method to create an OpenRouter image generation provider instance
   */
  createImageProvider: (baseUrl) => {
    return new OpenRouterImageProvider();
  },
  /**
   * Factory method to create an OpenRouter embedding provider instance
   */
  createEmbeddingProvider: (baseUrl) => {
    return new OpenRouterEmbeddingProvider();
  },
  /**
   * Get list of available models from OpenRouter API
   * Requires a valid API key
   * Returns 100+ models from various providers
   */
  getAvailableModels: async (apiKey, baseUrl) => {
    try {
      const provider = new OpenRouterProvider();
      const models = await provider.getAvailableModels(apiKey);
      return models;
    } catch (error) {
      logger6.error(
        "Failed to fetch OpenRouter models",
        { context: "plugin.getAvailableModels" },
        error instanceof Error ? error : void 0
      );
      return [];
    }
  },
  /**
   * Live, detailed text-model catalog (context, output cap, tools, images,
   * reasoning) as OpenRouter serves it. Throws on failure; the host caches.
   */
  getModelCatalog: async (apiKey, _baseUrl) => {
    logger6.debug("Fetching OpenRouter model catalog", { context: "plugin.getModelCatalog" });
    const catalog = await fetchOpenRouterModelCatalog(apiKey);
    logger6.debug("OpenRouter model catalog ready", {
      context: "plugin.getModelCatalog",
      count: catalog.length
    });
    return catalog;
  },
  /**
   * Validate an OpenRouter API key
   */
  validateApiKey: async (apiKey, baseUrl) => {
    try {
      const provider = new OpenRouterProvider();
      const isValid = await provider.validateApiKey(apiKey);
      return isValid;
    } catch (error) {
      logger6.error(
        "Error validating OpenRouter API key",
        { context: "plugin.validateApiKey" },
        error instanceof Error ? error : void 0
      );
      return false;
    }
  },
  /**
   * Get static model information
   * Returns cached information about popular OpenRouter models
   */
  getModelInfo: () => {
    return [
      {
        id: "openai/gpt-4-turbo",
        name: "OpenAI GPT-4 Turbo",
        contextWindow: 128e3,
        maxOutputTokens: 4096,
        supportsImages: true,
        supportsTools: true
      },
      {
        id: "anthropic/claude-3-opus",
        name: "Anthropic Claude 3 Opus",
        contextWindow: 2e5,
        maxOutputTokens: 4096,
        supportsImages: true,
        supportsTools: true
      },
      {
        id: "anthropic/claude-3-sonnet",
        name: "Anthropic Claude 3 Sonnet",
        contextWindow: 2e5,
        maxOutputTokens: 4096,
        supportsImages: true,
        supportsTools: true
      },
      {
        id: "google/gemini-pro-1.5",
        name: "Google Gemini 1.5 Pro",
        contextWindow: 1e6,
        maxOutputTokens: 8192,
        supportsImages: true,
        supportsTools: true
      },
      {
        id: "meta-llama/llama-2-70b-chat",
        name: "Meta Llama 2 70B Chat",
        contextWindow: 4096,
        maxOutputTokens: 2048,
        supportsImages: false,
        supportsTools: false
      },
      {
        id: "mistralai/mistral-7b-instruct",
        name: "Mistral 7B Instruct",
        contextWindow: 8192,
        maxOutputTokens: 4096,
        supportsImages: false,
        supportsTools: false
      }
    ];
  },
  /**
   * Get static embedding model information
   * Returns cached information about popular OpenRouter embedding models
   */
  getEmbeddingModels: () => {
    return [
      {
        id: "openai/text-embedding-3-small",
        name: "OpenAI Text Embedding 3 Small",
        dimensions: 1536,
        description: "OpenAI small embedding model, efficient for most use cases"
      },
      {
        id: "openai/text-embedding-3-large",
        name: "OpenAI Text Embedding 3 Large",
        dimensions: 3072,
        description: "OpenAI large embedding model for highest quality"
      },
      {
        id: "openai/text-embedding-ada-002",
        name: "OpenAI Ada 002",
        dimensions: 1536,
        description: "OpenAI legacy embedding model"
      },
      {
        id: "cohere/embed-english-v3.0",
        name: "Cohere Embed English v3",
        dimensions: 1024,
        description: "Cohere English embedding model"
      },
      {
        id: "cohere/embed-multilingual-v3.0",
        name: "Cohere Embed Multilingual v3",
        dimensions: 1024,
        description: "Cohere multilingual embedding model"
      },
      {
        id: "voyage/voyage-large-2",
        name: "Voyage Large 2",
        dimensions: 1536,
        description: "Voyage AI large embedding model"
      },
      {
        id: "voyage/voyage-code-2",
        name: "Voyage Code 2",
        dimensions: 1536,
        description: "Voyage AI embedding model optimized for code"
      }
    ];
  },
  /**
   * Get static image generation model information
   * Returns cached information about popular OpenRouter image generation models
   */
  getImageGenerationModels: () => {
    const aspectOrientation = {
      strategy: "aspectRatio",
      portrait: { aspectRatio: "3:4" },
      landscape: { aspectRatio: "16:9" },
      square: { aspectRatio: "1:1" }
    };
    return [
      {
        id: "google/gemini-2.0-flash-exp:free",
        name: "Gemini 2.0 Flash Experimental (Free)",
        supportedAspectRatios: ["1:1", "3:4", "4:3", "9:16", "16:9"],
        orientationSupport: aspectOrientation,
        description: "Free experimental Gemini 2.0 model with image generation capabilities"
      },
      {
        id: "google/gemini-2.5-flash-preview-05-20",
        name: "Gemini 2.5 Flash Preview",
        supportedAspectRatios: ["1:1", "3:4", "4:3", "9:16", "16:9"],
        orientationSupport: aspectOrientation,
        description: "Fast preview model with state-of-the-art image generation"
      },
      {
        id: "google/gemini-2.5-flash-preview-native-image",
        name: "Gemini 2.5 Flash Native Image",
        supportedAspectRatios: ["1:1", "3:4", "4:3", "9:16", "16:9"],
        orientationSupport: aspectOrientation,
        description: "Native image generation variant of Gemini 2.5 Flash"
      },
      {
        id: "google/gemini-3-pro-image-preview",
        name: "Nano Banana Pro (Gemini 3 Pro Image)",
        supportedAspectRatios: ["1:1", "3:4", "4:3", "9:16", "16:9", "21:9"],
        orientationSupport: aspectOrientation,
        description: "Advanced image generation with fine-grained creative controls, 2K/4K output support"
      }
    ];
  },
  /**
   * Render the OpenRouter icon
   */
  /**
   * Format tools from OpenAI format to OpenAI format
   * OpenRouter uses OpenAI format, with Grok constraints applied if needed
   *
   * @param tools Array of tools in OpenAI format
   * @returns Array of tools in OpenAI format
   */
  formatTools: (tools) => {
    try {
      const formattedTools = [];
      for (const tool of tools) {
        if (!("function" in tool)) {
          logger6.warn("Skipping tool with invalid format", {
            context: "plugin.formatTools"
          });
          continue;
        }
        formattedTools.push(tool);
      }
      return formattedTools;
    } catch (error) {
      logger6.error(
        "Error formatting tools for OpenRouter",
        { context: "plugin.formatTools" },
        error instanceof Error ? error : void 0
      );
      return [];
    }
  },
  /**
   * Parse tool calls from OpenRouter response format
   * Extracts tool calls from OpenRouter API responses (OpenAI format)
   *
   * @param response OpenRouter API response object
   * @returns Array of tool call requests
   */
  parseToolCalls: (response) => {
    try {
      const toolCalls = parseOpenAIToolCalls(response);
      return toolCalls;
    } catch (error) {
      logger6.error(
        "Error parsing tool calls from OpenRouter response",
        { context: "plugin.parseToolCalls" },
        error instanceof Error ? error : void 0
      );
      return [];
    }
  },
  /**
   * Detect spontaneous XML tool call markers in OpenRouter text responses
   * Checks all XML formats since OpenRouter routes to any model
   */
  hasTextToolMarkers(text) {
    return hasAnyXMLToolMarkers(text);
  },
  /**
   * Parse spontaneous XML tool calls from OpenRouter text responses
   */
  parseTextToolCalls(text) {
    try {
      const results = parseAllXMLAsToolCalls(text);
      return results;
    } catch (error) {
      logger6.error(
        "Error parsing text tool calls",
        { context: "openrouter.parseTextToolCalls" },
        error instanceof Error ? error : void 0
      );
      return [];
    }
  },
  /**
   * Strip spontaneous XML tool call markers from OpenRouter text responses
   */
  stripTextToolMarkers(text) {
    return stripAllXMLToolMarkers(text);
  }
};
var qtap_plugin_openrouter_default = plugin;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  plugin
});
