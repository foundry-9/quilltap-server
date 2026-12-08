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

// plugins/dist/qtap-plugin-llamacpp/index.ts
var qtap_plugin_llamacpp_exports = {};
__export(qtap_plugin_llamacpp_exports, {
  default: () => qtap_plugin_llamacpp_default,
  plugin: () => plugin
});
module.exports = __toCommonJS(qtap_plugin_llamacpp_exports);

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

// plugins/dist/qtap-plugin-llamacpp/profile-options.ts
var LLAMA_CPP_PROFILE_PARAM_ALLOWLIST = [
  "chat_template_kwargs",
  "top_k",
  "min_p",
  "typical_p",
  "top_n_sigma",
  "repeat_penalty",
  "repeat_last_n",
  "presence_penalty",
  "frequency_penalty",
  "dry_multiplier",
  "dry_base",
  "dry_allowed_length",
  "dry_penalty_last_n",
  "xtc_probability",
  "xtc_threshold",
  "dynatemp_range",
  "dynatemp_exponent",
  "mirostat",
  "mirostat_tau",
  "mirostat_eta",
  "seed",
  "cache_prompt",
  "id_slot"
];
var NUMERIC_PARAMS = /* @__PURE__ */ new Set([
  "top_k",
  "min_p",
  "typical_p",
  "top_n_sigma",
  "repeat_penalty",
  "repeat_last_n",
  "presence_penalty",
  "frequency_penalty",
  "dry_multiplier",
  "dry_base",
  "dry_allowed_length",
  "dry_penalty_last_n",
  "xtc_probability",
  "xtc_threshold",
  "dynatemp_range",
  "dynatemp_exponent",
  "mirostat",
  "mirostat_tau",
  "mirostat_eta",
  "seed",
  "id_slot"
]);
var LLAMA_CPP_REASONING_EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"];
var DEFAULT_REQUEST_TIMEOUT_SECONDS = DEFAULT_REQUEST_TIMEOUT_MS / 1e3;
function toFiniteNumber(value) {
  const n = typeof value === "number" ? value : typeof value === "string" && value !== "" ? Number(value) : NaN;
  return Number.isFinite(n) ? n : void 0;
}
function isThinkingEnabled(params) {
  const value = params.profileParameters?.enable_thinking;
  return value === true || value === "true";
}
function normalizeParam(key, value) {
  if (key === "chat_template_kwargs") {
    if (typeof value === "string") {
      try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : void 0;
      } catch {
        return void 0;
      }
    }
    return value && typeof value === "object" && !Array.isArray(value) ? value : void 0;
  }
  if (NUMERIC_PARAMS.has(key)) return toFiniteNumber(value);
  if (key === "cache_prompt") {
    if (value === true || value === "true") return true;
    if (value === false || value === "false") return false;
    return void 0;
  }
  return value;
}
function applyThinking(body, params) {
  const existing = body.chat_template_kwargs;
  const kwargs = existing && typeof existing === "object" ? { ...existing } : {};
  if (!isThinkingEnabled(params)) {
    kwargs.enable_thinking = false;
    body.chat_template_kwargs = kwargs;
    body.thinking_budget_tokens = 0;
    return;
  }
  kwargs.enable_thinking = true;
  const effort = params.profileParameters?.reasoning_effort;
  if (typeof effort === "string" && LLAMA_CPP_REASONING_EFFORTS.includes(effort)) {
    kwargs.reasoning_effort = effort;
    body.reasoning_effort = effort;
  }
  const budget = toFiniteNumber(params.profileParameters?.thinking_budget_tokens);
  if (budget !== void 0 && budget > 0) {
    body.thinking_budget_tokens = Math.floor(budget);
  }
  body.chat_template_kwargs = kwargs;
}
function applyLlamaCppProfileParameters(body, params) {
  applyProfileParameters(
    body,
    params,
    LLAMA_CPP_PROFILE_PARAM_ALLOWLIST,
    (key, value) => normalizeParam(key, value)
  );
  applyThinking(body, params);
}

// plugins/dist/qtap-plugin-llamacpp/server-info.ts
var logger = createPluginLogger("qtap-plugin-llamacpp");
var LLAMA_CPP_DEFAULT_BASE_URL = "http://localhost:9931";
var METADATA_TIMEOUT_MS = 1e4;
function normalizeBaseUrl(baseUrl) {
  const url = (baseUrl || LLAMA_CPP_DEFAULT_BASE_URL).trim().replace(/\/+$/, "");
  return url.replace(/\/v1$/i, "");
}
function buildHeaders(apiKey, json = false) {
  const headers = { "User-Agent": getQuilltapUserAgent() };
  if (json) headers["Content-Type"] = "application/json";
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}
function readErrorBody(parsed) {
  if (!parsed || typeof parsed !== "object") return null;
  const error = parsed.error;
  if (typeof error === "string") return { message: error };
  if (!error || typeof error !== "object") return null;
  const e = error;
  return {
    message: typeof e.message === "string" ? e.message : JSON.stringify(e),
    type: typeof e.type === "string" ? e.type : void 0,
    code: typeof e.code === "number" ? e.code : void 0,
    nPromptTokens: typeof e.n_prompt_tokens === "number" ? e.n_prompt_tokens : void 0,
    nCtx: typeof e.n_ctx === "number" ? e.n_ctx : void 0
  };
}
function describeHttpError(status, bodyText) {
  let parsed = null;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
  }
  const body = readErrorBody(parsed);
  if (body?.type === "exceed_context_size_error") {
    const sizes = body.nPromptTokens && body.nCtx ? ` (${body.nPromptTokens} tokens sent, ${body.nCtx} available)` : "";
    return new Error(
      `llama.cpp API error: ${status} the prompt exceeds the context size the server was started with${sizes}. Lower Max Context on the connection profile to match, or restart llama-server with a larger --ctx-size.`
    );
  }
  if (body?.type === "unavailable_error") {
    return new Error(`llama.cpp API error: ${status} ${body.message} (the server is still starting; try again shortly)`);
  }
  const detail = body?.message ?? bodyText.slice(0, 500);
  return new Error(`llama.cpp API error: ${status} ${detail}`);
}
async function llamaCppRequest(baseUrl, path, options = {}) {
  const { method = "GET", apiKey, body, timeoutMs = METADATA_TIMEOUT_MS, signal, allowErrorStatus = false } = options;
  let response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: buildHeaders(apiKey, body !== void 0),
      ...body !== void 0 ? { body: JSON.stringify(body) } : {},
      signal: signal ?? AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logger.debug("llama-server request failed before an answer", { context: "llamaCppRequest", baseUrl, method, path, reason });
    const wrapped = new Error(
      `No llama-server answered at ${baseUrl} (${reason}). Check that it is running and that the port matches its --port.`,
      { cause: error }
    );
    if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
      wrapped.name = error.name;
    }
    throw wrapped;
  }
  if (!response.ok && !allowErrorStatus) {
    logger.debug("llama-server answered with an error status", { context: "llamaCppRequest", baseUrl, method, path, status: response.status });
    throw describeHttpError(response.status, await response.text());
  }
  return response;
}
async function getJson(baseUrl, path, apiKey) {
  const response = await llamaCppRequest(baseUrl, path, { apiKey });
  return await response.json();
}
function fetchProps(baseUrl, apiKey) {
  return getJson(baseUrl, "/props", apiKey);
}
async function fetchModelEntries(baseUrl, apiKey) {
  const body = await getJson(baseUrl, "/v1/models", apiKey);
  return Array.isArray(body.data) ? body.data : [];
}
async function listModelIds(baseUrl, apiKey) {
  try {
    const entries = await fetchModelEntries(baseUrl, apiKey);
    const ids = entries.map((e) => e.id).filter((id) => !!id);
    logger.debug("Listed llama.cpp models", { context: "listModelIds", baseUrl, count: ids.length });
    return ids;
  } catch (error) {
    logger.error("Failed to fetch llama.cpp models", { context: "listModelIds", baseUrl }, error instanceof Error ? error : void 0);
    return [];
  }
}
async function checkConnection(baseUrl, apiKey) {
  const health = await llamaCppRequest(baseUrl, "/health", { apiKey, allowErrorStatus: true });
  if (health.status === 503) {
    throw new Error(
      `llama-server at ${baseUrl} is still loading its model. Give it a moment and try again.`
    );
  }
  if (!health.ok) {
    throw new Error(
      `${baseUrl} answered, but not as a llama-server (GET /health returned ${health.status}). Check the address.`
    );
  }
  const models = await llamaCppRequest(baseUrl, "/v1/models", { apiKey, allowErrorStatus: true });
  if (models.status === 401 || models.status === 403) return false;
  if (!models.ok) {
    throw describeHttpError(models.status, await models.text());
  }
  return true;
}

// plugins/dist/qtap-plugin-llamacpp/provider.ts
var logger2 = createPluginLogger("qtap-plugin-llamacpp");
var LLAMA_CPP_SUPPORTED_MIME_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"];
var PROGRESS_HEARTBEAT_MS = 5e3;
function normalizeLlamaCppUsage(usage, timings) {
  const rawPrompt = usage?.prompt_tokens ?? (timings ? (timings.prompt_n ?? 0) + (timings.cache_n ?? 0) : 0);
  const completionTokens = usage?.completion_tokens ?? timings?.predicted_n ?? 0;
  const cached = usage?.prompt_tokens_details?.cached_tokens ?? timings?.cache_n ?? 0;
  const promptTokens = Math.max(0, rawPrompt - cached);
  return {
    usage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens },
    ...cached > 0 ? { cacheUsage: { cachedTokens: cached, cacheReadInputTokens: cached } } : {}
  };
}
function toResponseFormat(params) {
  const format = params.responseFormat;
  if (!format || format.type === "text") return void 0;
  if (format.type === "json_schema" && format.jsonSchema) {
    return {
      type: "json_schema",
      json_schema: {
        name: format.jsonSchema.name,
        strict: format.jsonSchema.strict,
        schema: format.jsonSchema.schema
      }
    };
  }
  return { type: "json_object" };
}
var LlamaCppProvider = class {
  constructor(baseUrl) {
    this.supportsFileAttachments = true;
    this.supportedMimeTypes = LLAMA_CPP_SUPPORTED_MIME_TYPES;
    this.supportsWebSearch = false;
    this.baseUrl = normalizeBaseUrl(baseUrl);
  }
  /**
   * Map one message to the wire shape, serialising image attachments as
   * `image_url` parts. Whether the loaded model can *read* a picture is the
   * profile's Image Upload tick (seeded from `/props` by Auto-Configure); a
   * server with no vision projector answers with an error of its own.
   */
  mapMessage(m, results) {
    if (m.role === "tool") {
      return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
    }
    if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
      return {
        role: "assistant",
        content: m.content || null,
        tool_calls: m.toolCalls.map((tc) => ({ id: tc.id, type: tc.type, function: tc.function }))
      };
    }
    const imageParts = [];
    for (const attachment of m.attachments ?? []) {
      if (!this.supportedMimeTypes.includes(attachment.mimeType)) {
        results.failed.push({
          id: attachment.id,
          error: `Unsupported file type: ${attachment.mimeType}. llama.cpp accepts: ${this.supportedMimeTypes.join(", ")}`
        });
        continue;
      }
      if (!attachment.data) {
        results.failed.push({ id: attachment.id, error: "Attachment data was not loaded" });
        continue;
      }
      imageParts.push({
        type: "image_url",
        image_url: { url: `data:${attachment.mimeType};base64,${attachment.data}` }
      });
      results.sent.push(attachment.id);
    }
    if (imageParts.length === 0) {
      return { role: m.role, content: m.content };
    }
    return {
      role: m.role,
      content: [...m.content ? [{ type: "text", text: m.content }] : [], ...imageParts]
    };
  }
  /**
   * Build the `/v1/chat/completions` request body — the ONE build both
   * sendMessage and streamMessage call, so the streaming and non-streaming
   * shapes cannot drift apart.
   */
  buildRequestBody(params, stream) {
    const attachmentResults = { sent: [], failed: [] };
    const mapped = params.messages.filter((m) => !(m.role === "tool" && !m.toolCallId)).map((m) => this.mapMessage(m, attachmentResults));
    const messages = collapseLeadingSystemMessages(
      mapped
    );
    const body = {
      model: params.model,
      messages,
      max_tokens: params.maxTokens ?? 4096
    };
    if (params.temperature !== void 0) body.temperature = params.temperature;
    if (params.topP !== void 0) body.top_p = params.topP;
    if (params.stop !== void 0) body.stop = params.stop;
    if (params.seed !== void 0) body.seed = params.seed;
    const responseFormat = toResponseFormat(params);
    if (responseFormat) body.response_format = responseFormat;
    if (stream) {
      body.stream = true;
      body.stream_options = { include_usage: true };
      body.return_progress = true;
    }
    applyLlamaCppProfileParameters(body, params);
    if (params.tools && params.tools.length > 0) {
      body.tools = params.tools;
      if (params.toolChoice !== void 0) body.tool_choice = params.toolChoice;
    }
    return { body, attachmentResults };
  }
  describeBody(body) {
    const { messages, tools, ...rest } = body;
    return {
      ...rest,
      messageCount: Array.isArray(messages) ? messages.length : 0,
      toolCount: Array.isArray(tools) ? tools.length : 0
    };
  }
  logTimings(context, model, timings) {
    if (!timings) return;
    logger2.debug("llama.cpp timings", {
      context,
      model,
      promptTokens: timings.prompt_n,
      cachedTokens: timings.cache_n,
      promptTokensPerSecond: timings.prompt_per_second,
      predictedTokens: timings.predicted_n,
      predictedTokensPerSecond: timings.predicted_per_second
    });
  }
  async sendMessage(params, apiKey) {
    const context = "LlamaCppProvider.sendMessage";
    const { body, attachmentResults } = this.buildRequestBody(params, false);
    logger2.debug("llama.cpp chat completion", { context, baseUrl: this.baseUrl, ...this.describeBody(body) });
    try {
      const response = await llamaCppRequest(this.baseUrl, "/v1/chat/completions", {
        method: "POST",
        apiKey,
        body,
        // Non-streaming: the whole exchange is one JSON blob, so bounding the
        // entire request is right. A server that stops answering fails
        // instead of hanging.
        signal: buildRequestAbortSignal(params, resolveProfileTimeoutMs(params))
      });
      const data = await response.json();
      const choice = data.choices?.[0];
      const message = choice?.message ?? {};
      const content = typeof message.content === "string" ? message.content : "";
      const reasoningContent = typeof message.reasoning_content === "string" ? message.reasoning_content : "";
      const toolCalls = Array.isArray(message.tool_calls) && message.tool_calls.length > 0 ? message.tool_calls : void 0;
      const normalized = normalizeLlamaCppUsage(data.usage, data.timings);
      this.logTimings(context, params.model, data.timings);
      return {
        content,
        finishReason: toolCalls ? "tool_calls" : choice?.finish_reason ?? "stop",
        usage: normalized.usage,
        raw: data,
        attachmentResults,
        ...toolCalls ? { toolCalls } : {},
        ...reasoningContent ? { reasoningContent } : {},
        ...normalized.cacheUsage ? { cacheUsage: normalized.cacheUsage } : {}
      };
    } catch (error) {
      logger2.error("llama.cpp sendMessage failed", { context, baseUrl: this.baseUrl }, error instanceof Error ? error : void 0);
      throw error;
    }
  }
  async *streamMessage(params, apiKey) {
    const context = "LlamaCppProvider.streamMessage";
    const { body, attachmentResults } = this.buildRequestBody(params, true);
    logger2.debug("llama.cpp chat completion stream", {
      context,
      baseUrl: this.baseUrl,
      thinking: isThinkingEnabled(params),
      hasImages: attachmentResults.sent.length > 0,
      ...this.describeBody(body)
    });
    try {
      const controller = new AbortController();
      const response = await openWithFirstByteTimeout(
        resolveRequestTimeoutMs(params, resolveProfileTimeoutMs(params)),
        (signal) => llamaCppRequest(this.baseUrl, "/v1/chat/completions", { method: "POST", apiKey, body, signal }),
        controller
      );
      const reader = response.body?.getReader();
      if (!reader) {
        throw new Error("llama.cpp API error: the server sent no response body");
      }
      const decoder = new TextDecoder();
      let buffer = "";
      let totalContent = "";
      let reasoningSoFar = "";
      const toolCalls = [];
      let finishReason = null;
      let wireUsage;
      let timings;
      let lastModel = params.model;
      let lastHeartbeat = Date.now();
      let streamEnded = false;
      try {
        while (true) {
          const { done, value } = await reader.read();
          buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = done ? "" : lines.pop() ?? "";
          for (const line of lines) {
            if (!line.startsWith("data:")) continue;
            const data = line.slice(5).trim();
            if (!data || data === "[DONE]") continue;
            let chunk;
            try {
              chunk = JSON.parse(data);
            } catch (e) {
              logger2.warn("Failed to parse llama.cpp stream line", {
                context,
                line: data.substring(0, 100),
                error: e instanceof Error ? e.message : String(e)
              });
              continue;
            }
            const streamError = readErrorBody(chunk);
            if (streamError) {
              throw describeHttpError(streamError.code ?? 500, JSON.stringify(chunk));
            }
            if (typeof chunk.model === "string" && chunk.model) lastModel = chunk.model;
            if (chunk.usage) wireUsage = chunk.usage;
            if (chunk.timings) timings = chunk.timings;
            if (chunk.prompt_progress) {
              const now = Date.now();
              if (now - lastHeartbeat >= PROGRESS_HEARTBEAT_MS) {
                lastHeartbeat = now;
                logger2.debug("llama.cpp prompt progress", { context, model: lastModel, ...chunk.prompt_progress });
                yield { content: "", done: false };
              }
              continue;
            }
            const choice = chunk.choices?.[0];
            if (!choice) continue;
            if (typeof choice.finish_reason === "string" && choice.finish_reason) {
              finishReason = choice.finish_reason;
            }
            const delta = choice.delta ?? {};
            if (typeof delta.reasoning_content === "string" && delta.reasoning_content) {
              reasoningSoFar += delta.reasoning_content;
              yield { content: "", done: false, reasoningContent: reasoningSoFar };
            }
            if (typeof delta.content === "string" && delta.content) {
              totalContent += delta.content;
              yield { content: delta.content, done: false };
            }
            if (Array.isArray(delta.tool_calls)) {
              for (const tc of delta.tool_calls) {
                const idx = typeof tc.index === "number" ? tc.index : 0;
                if (!toolCalls[idx]) {
                  toolCalls[idx] = { id: "", type: "function", function: { name: "", arguments: "" } };
                }
                if (tc.id) toolCalls[idx].id = tc.id;
                if (tc.function?.name) toolCalls[idx].function.name += tc.function.name;
                if (tc.function?.arguments) toolCalls[idx].function.arguments += tc.function.arguments;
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
          logger2.debug("llama.cpp stream left before it ended; cancelling the request", { context, model: lastModel });
          controller.abort();
          try {
            await reader.cancel();
          } catch {
          }
        }
        reader.releaseLock();
      }
      const finalToolCalls = toolCalls.filter(Boolean);
      const finalFinishReason = finalToolCalls.length > 0 ? "tool_calls" : finishReason ?? "stop";
      const normalized = normalizeLlamaCppUsage(wireUsage, timings);
      this.logTimings(context, lastModel, timings);
      logger2.debug("llama.cpp stream finished", {
        context,
        model: lastModel,
        finishReason: finalFinishReason,
        toolCallCount: finalToolCalls.length,
        contentChars: totalContent.length,
        reasoningChars: reasoningSoFar.length,
        usage: normalized.usage,
        cacheUsage: normalized.cacheUsage
      });
      const rawResponse = {
        model: lastModel,
        choices: [
          {
            finish_reason: finalFinishReason,
            message: {
              role: "assistant",
              content: totalContent,
              ...finalToolCalls.length > 0 ? { tool_calls: finalToolCalls } : {}
            }
          }
        ],
        usage: wireUsage,
        timings
      };
      yield {
        content: "",
        done: true,
        usage: normalized.usage,
        attachmentResults,
        rawResponse,
        rawProviderUsage: wireUsage || timings ? { ...wireUsage ?? {}, ...timings ? { timings } : {} } : null,
        ...normalized.cacheUsage ? { cacheUsage: normalized.cacheUsage } : {},
        ...reasoningSoFar ? { reasoningContent: reasoningSoFar } : {}
      };
    } catch (error) {
      logger2.error("llama.cpp streamMessage failed", { context, baseUrl: this.baseUrl }, error instanceof Error ? error : void 0);
      throw error;
    }
  }
  /**
   * Check the server is reachable and accepts the key. Returns false for a
   * refused key; throws, with a sentence worth showing, for everything else.
   */
  async validateApiKey(apiKey) {
    return checkConnection(this.baseUrl, apiKey);
  }
  getAvailableModels(apiKey) {
    return listModelIds(this.baseUrl, apiKey);
  }
};

// plugins/dist/qtap-plugin-llamacpp/model-catalog.ts
var logger3 = createPluginLogger("qtap-plugin-llamacpp");
function templateSupportsThinking(template) {
  if (!template) return void 0;
  return /enable_thinking|reasoning_content|<think>|<\|channel\|>/.test(template) ? true : void 0;
}
function positive(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : void 0;
}
function acceptsImages(entry) {
  const inputs = entry.architecture?.input_modalities;
  return Array.isArray(inputs) ? inputs.includes("image") : void 0;
}
function describeLoadedModel(props, entry) {
  const id = entry?.id || props.model_alias || "default";
  const caps = props.chat_template_caps;
  const info = {
    id,
    name: id,
    // The per-slot context the server allocated at launch. `meta.n_ctx_train`
    // is the model's ceiling, which the server will not honour unless it was
    // started that large — budgeting against it is how prompts get refused.
    contextWindow: positive(props.default_generation_settings?.n_ctx) ?? positive(entry?.meta?.n_ctx)
  };
  if (caps) {
    info.supportsTools = caps.supports_tools === true || caps.supports_tool_calls === true;
  }
  if (props.modalities) {
    info.supportsImages = props.modalities.vision === true;
  }
  if (templateSupportsThinking(props.chat_template)) {
    info.supportsThinking = true;
  }
  return info;
}
function describeRouterModel(entry) {
  if (!entry.id) return null;
  const info = {
    id: entry.id,
    name: entry.id,
    // Present only once the router has the model loaded.
    contextWindow: positive(entry.meta?.n_ctx)
  };
  const images = acceptsImages(entry);
  if (images !== void 0) info.supportsImages = images;
  return info;
}
async function fetchLlamaCppModelCatalog(baseUrl, apiKey) {
  const [props, entries] = await Promise.all([
    fetchProps(baseUrl, apiKey),
    fetchModelEntries(baseUrl, apiKey)
  ]);
  const isRouter = props.role === "router";
  const catalog = isRouter ? entries.map(describeRouterModel).filter((m) => m !== null) : [describeLoadedModel(props, entries[0])];
  logger3.debug("Fetched llama.cpp model catalog", {
    context: "getModelCatalog",
    baseUrl,
    role: isRouter ? "router" : "single",
    build: props.build_info,
    count: catalog.length,
    contextWindow: catalog[0]?.contextWindow
  });
  return catalog;
}

// plugins/dist/qtap-plugin-llamacpp/embedding-provider.ts
var logger4 = createPluginLogger("qtap-plugin-llamacpp");
var EMBEDDING_TIMEOUT_MS = 12e4;
var MAX_TRUNCATION_ATTEMPTS = 4;
var TRUNCATION_SAFETY = 0.9;
function parseInputTooLarge(message) {
  if (!message) return null;
  const match = /input \((\d+) tokens\) is too large[\s\S]*?batch size: (\d+)/i.exec(message);
  if (!match) return null;
  const tokens = Number(match[1]);
  const limit = Number(match[2]);
  return tokens > 0 && limit > 0 ? { tokens, limit } : null;
}
var LlamaCppEmbeddingProvider = class {
  constructor(baseUrl) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
  }
  /**
   * One embedding request. A non-OK answer comes back rather than throwing:
   * the caller reads its body to tell an over-long input from a real failure.
   */
  post(text, model, apiKey) {
    return llamaCppRequest(this.baseUrl, "/v1/embeddings", {
      method: "POST",
      apiKey,
      body: { model, input: text },
      timeoutMs: EMBEDDING_TIMEOUT_MS,
      allowErrorStatus: true
    });
  }
  /**
   * Generate an embedding for the given text.
   *
   * `options.dimensions` is not sent: llama-server ignores it and returns the
   * model's full vector (measured), and the host shortens vectors itself when
   * the profile asks for fewer dimensions.
   *
   * An input longer than the server can take in one batch is shortened and
   * retried, so a long passage is embedded by its opening rather than not at
   * all — the same result Ollama's `truncate: true` gives.
   */
  async generateEmbedding(text, model, apiKey, options) {
    void options;
    if (!text || text.trim().length === 0) {
      throw new Error("Cannot embed empty input");
    }
    let input = text;
    for (let attempt = 0; ; attempt++) {
      const response = await this.post(input, model, apiKey);
      if (!response.ok) {
        const bodyText = await response.text();
        let parsed = null;
        try {
          parsed = JSON.parse(bodyText);
        } catch {
        }
        const tooLarge = parseInputTooLarge(readErrorBody(parsed)?.message);
        if (tooLarge && attempt < MAX_TRUNCATION_ATTEMPTS) {
          const keep = Math.max(1, Math.floor(input.length * (tooLarge.limit / tooLarge.tokens) * TRUNCATION_SAFETY));
          logger4.warn("llama.cpp embedding input exceeds the server batch size; truncating and retrying", {
            context: "LlamaCppEmbeddingProvider.generateEmbedding",
            model,
            inputTokens: tooLarge.tokens,
            batchSize: tooLarge.limit,
            fromChars: input.length,
            toChars: keep,
            hint: "start llama-server with a larger --ubatch-size to embed longer passages whole"
          });
          input = input.slice(0, keep);
          continue;
        }
        const error = describeHttpError(response.status, bodyText);
        logger4.error("llama.cpp embedding failed", {
          context: "LlamaCppEmbeddingProvider.generateEmbedding",
          baseUrl: this.baseUrl,
          status: response.status,
          model,
          error: error.message
        });
        throw error;
      }
      const data = await response.json();
      const embedding = Array.isArray(data.data) ? data.data[0]?.embedding : void 0;
      assertFiniteEmbedding(embedding, "llama.cpp");
      const promptTokens = typeof data.usage?.prompt_tokens === "number" ? data.usage.prompt_tokens : void 0;
      logger4.debug("llama.cpp embedding generated", {
        context: "LlamaCppEmbeddingProvider.generateEmbedding",
        model,
        dimensions: embedding.length,
        promptTokens,
        truncated: input.length < text.length
      });
      return {
        embedding,
        model,
        dimensions: embedding.length,
        ...promptTokens !== void 0 ? { usage: { promptTokens, totalTokens: data.usage.total_tokens ?? promptTokens } } : {}
      };
    }
  }
  /**
   * Embed several texts. One request each: a batched request fails whole when
   * any one input is over the server's limit, which would lose the per-input
   * truncation above.
   */
  async generateBatchEmbeddings(texts, model, apiKey, options) {
    const results = [];
    for (const text of texts) {
      results.push(await this.generateEmbedding(text, model, apiKey, options));
    }
    return results;
  }
  /** The models the server offers: one for a single-model server. */
  getAvailableModels(apiKey) {
    return listModelIds(this.baseUrl, apiKey);
  }
  /** Whether the server is up and has finished loading its model. */
  async isAvailable(apiKey) {
    try {
      const response = await llamaCppRequest(this.baseUrl, "/health", {
        apiKey,
        timeoutMs: METADATA_TIMEOUT_MS,
        allowErrorStatus: true
      });
      logger4.debug("llama.cpp embedding server health", {
        context: "LlamaCppEmbeddingProvider.isAvailable",
        baseUrl: this.baseUrl,
        status: response.status
      });
      return response.ok;
    } catch {
      return false;
    }
  }
};

// plugins/dist/qtap-plugin-llamacpp/model-management.ts
var logger5 = createPluginLogger("qtap-plugin-llamacpp");
var MANAGEMENT_TIMEOUT_MS = 3e4;
var PROGRESS_SAMPLE_MS = 1200;
var KNOWN_STATUSES = ["downloading", "incomplete", "unloaded", "loading", "loaded", "sleeping"];
var HF_MODEL_NAME = /^[\w.-]+\/[\w.-]+(:[\w.-]+)?$/;
var SINGLE_MODEL_REASON = "This llama-server was started with one model, so it has nothing to manage. Start llama-server with no -m (router mode) to download, load and unload models from here.";
function positive2(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : void 0;
}
function toManagedModel(entry) {
  if (!entry.id) return null;
  const raw = entry.status?.value;
  const status = KNOWN_STATUSES.includes(raw ?? "") ? raw : "unknown";
  const inputs = entry.architecture?.input_modalities;
  const model = {
    id: entry.id,
    status,
    canRemove: entry.can_remove === true
  };
  const contextLength = positive2(entry.context_length);
  if (contextLength) model.contextLength = contextLength;
  const sizeBytes = positive2(entry.meta?.size);
  if (sizeBytes) model.sizeBytes = sizeBytes;
  if (Array.isArray(inputs)) model.supportsImages = inputs.includes("image");
  return model;
}
function sumDownloadProgress(progress) {
  if (!progress || typeof progress !== "object") return null;
  let doneBytes = 0;
  let totalBytes = 0;
  for (const file of Object.values(progress)) {
    if (!file || typeof file !== "object") continue;
    const { done, total } = file;
    if (typeof done === "number" && done > 0) doneBytes += done;
    if (typeof total === "number" && total > 0) totalBytes += total;
  }
  return totalBytes > 0 ? { doneBytes, totalBytes } : null;
}
async function sampleDownloadProgress(baseUrl, apiKey, modelIds, sampleMs = PROGRESS_SAMPLE_MS) {
  const heard = /* @__PURE__ */ new Map();
  if (modelIds.length === 0) return heard;
  const wanted = new Set(modelIds);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), sampleMs);
  try {
    const response = await fetch(`${baseUrl}/models/sse`, {
      headers: buildHeaders(apiKey),
      signal: controller.signal
    });
    const reader = response.ok ? response.body?.getReader() : void 0;
    if (!reader) return heard;
    const decoder = new TextDecoder();
    let buffer = "";
    while (heard.size < wanted.size) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        let event;
        try {
          event = JSON.parse(line.slice(5).trim());
        } catch {
          continue;
        }
        if (event.event !== "download_progress" || !event.model || !wanted.has(event.model)) continue;
        const progress = sumDownloadProgress(event.data?.progress);
        if (progress) heard.set(event.model, progress);
      }
    }
  } catch {
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
  return heard;
}
async function send(method, baseUrl, path, apiKey, body) {
  logger5.debug("llama.cpp management call", { context: "modelManagement.send", baseUrl, method, path });
  const response = await llamaCppRequest(baseUrl, path, { method, apiKey, body, timeoutMs: MANAGEMENT_TIMEOUT_MS });
  return response.json().catch(() => null);
}
async function requireRouter(baseUrl, apiKey) {
  const props = await fetchProps(baseUrl, apiKey);
  if (props.role !== "router") {
    throw new Error(SINGLE_MODEL_REASON);
  }
  return props;
}
function requireModelName(model) {
  const name = typeof model === "string" ? model.trim() : "";
  if (!name) throw new Error("A model name is required.");
  return name;
}
var modelManagement = {
  /**
   * What the server holds and what each model is doing. A single-model server
   * answers `manageable: false` with the reason, rather than an error — the
   * address is right, there is simply nothing here to manage.
   */
  async describe(apiKey, baseUrl) {
    const url = normalizeBaseUrl(baseUrl);
    const props = await fetchProps(url, apiKey);
    if (props.role !== "router") {
      logger5.debug("llama.cpp server is not a router; nothing to manage", { context: "modelManagement.describe", baseUrl: url });
      return { manageable: false, reason: SINGLE_MODEL_REASON, models: [] };
    }
    const listing = await send("GET", url, "/models", apiKey);
    const models = (Array.isArray(listing?.data) ? listing.data : []).map(toManagedModel).filter((m) => m !== null);
    const downloading = models.filter((m) => m.status === "downloading");
    const progress = await sampleDownloadProgress(url, apiKey, downloading.map((m) => m.id));
    for (const model of downloading) {
      const heard = progress.get(model.id);
      if (heard) model.download = heard;
    }
    logger5.debug("Read llama.cpp router models", {
      context: "modelManagement.describe",
      baseUrl: url,
      count: models.length,
      downloading: downloading.length,
      maxLoaded: props.max_instances
    });
    return {
      manageable: true,
      maxLoaded: typeof props.max_instances === "number" ? props.max_instances : void 0,
      autoload: typeof props.models_autoload === "boolean" ? props.models_autoload : void 0,
      models
    };
  },
  async load(apiKey, baseUrl, model) {
    const url = normalizeBaseUrl(baseUrl);
    const name = requireModelName(model);
    await requireRouter(url, apiKey);
    logger5.info("Loading llama.cpp model", { context: "modelManagement.load", baseUrl: url, model: name });
    await send("POST", url, "/models/load", apiKey, { model: name });
  },
  /** Unload a model from memory. On a model that is downloading, this pauses the download. */
  async unload(apiKey, baseUrl, model) {
    const url = normalizeBaseUrl(baseUrl);
    const name = requireModelName(model);
    await requireRouter(url, apiKey);
    logger5.info("Unloading llama.cpp model", { context: "modelManagement.unload", baseUrl: url, model: name });
    await send("POST", url, "/models/unload", apiKey, { model: name });
  },
  /**
   * Ask the server to fetch a model from Hugging Face. Returns once the server
   * has accepted the request; the download itself runs on the server, and its
   * progress shows up in `describe`. Asking again for a paused download
   * resumes it.
   */
  async download(apiKey, baseUrl, model) {
    const url = normalizeBaseUrl(baseUrl);
    const name = requireModelName(model);
    if (!HF_MODEL_NAME.test(name)) {
      throw new Error(
        `"${name}" is not a Hugging Face model name. Use the form user/model, or user/model:quant to pick a size \u2014 for example ggml-org/gemma-3-4b-it-GGUF:Q4_K_M.`
      );
    }
    await requireRouter(url, apiKey);
    logger5.info("Asking llama.cpp to download a model", { context: "modelManagement.download", baseUrl: url, model: name });
    await send("POST", url, "/models", apiKey, { model: name });
  },
  async remove(apiKey, baseUrl, model) {
    const url = normalizeBaseUrl(baseUrl);
    const name = requireModelName(model);
    await requireRouter(url, apiKey);
    logger5.info("Deleting llama.cpp model", { context: "modelManagement.remove", baseUrl: url, model: name });
    await send("DELETE", url, `/models?model=${encodeURIComponent(name)}`, apiKey);
  }
};

// plugins/dist/qtap-plugin-llamacpp/index.ts
var logger6 = createPluginLogger("qtap-plugin-llamacpp");
var metadata = {
  providerName: "LLAMA_CPP",
  displayName: "llama.cpp",
  description: "Local models served by llama.cpp's llama-server",
  colors: {
    bg: "bg-orange-100",
    text: "text-orange-800",
    icon: "text-orange-600"
  },
  abbreviation: "LCP"
};
var config = {
  requiresApiKey: false,
  acceptsApiKey: true,
  requiresBaseUrl: true,
  apiKeyLabel: "API Key (optional)",
  baseUrlLabel: "llama-server Base URL",
  baseUrlPlaceholder: LLAMA_CPP_DEFAULT_BASE_URL,
  baseUrlDefault: LLAMA_CPP_DEFAULT_BASE_URL
};
var capabilities = {
  chat: true,
  imageGeneration: false,
  embeddings: true,
  webSearch: false,
  // llama-server applies the model's Jinja chat template by default and parses
  // native tool calls out of it. The per-profile "Allow tool use" checkbox
  // remains the gate; a model whose template has no tool support can use the
  // pseudo-tool format instead.
  toolUse: true
};
var attachmentSupport = {
  supportsAttachments: true,
  supportedMimeTypes: LLAMA_CPP_SUPPORTED_MIME_TYPES,
  description: "Images (JPEG, PNG, GIF, WebP)",
  notes: "Requires a model loaded with a vision projector (--mmproj, or a -hf model that ships one)"
};
var messageFormat = {
  supportsNameField: false,
  supportedRoles: []
};
var cheapModels = {
  defaultModel: "default",
  recommendedModels: []
};
var optionsSchema = {
  groups: [
    {
      title: "llama.cpp Options",
      fields: [
        {
          key: "enable_thinking",
          label: "Enable Thinking",
          type: "boolean",
          default: false,
          helpText: "Let thinking-capable models (Qwen3, DeepSeek-R1, gpt-oss and kin) reason before answering. Reasoning streams into the thinking display rather than the reply. When off (the default), the model is told to answer directly \u2014 quicker, and safer for short background work, since reasoning is spent out of the same token allowance as the answer."
        },
        {
          key: "reasoning_effort",
          label: "Reasoning Effort",
          type: "enum",
          default: "",
          showIf: { field: "enable_thinking", equals: true },
          enumValues: [
            { value: "", label: "Model default", description: "Send nothing; the model decides" },
            { value: "minimal", label: "Minimal", description: "Shortest reasoning, quickest replies" },
            { value: "low", label: "Low" },
            { value: "medium", label: "Medium" },
            { value: "high", label: "High" },
            { value: "xhigh", label: "Extra high" },
            { value: "max", label: "Maximum", description: "Longest reasoning, slowest replies" }
          ],
          helpText: "How long the model may reason before answering. Only models whose chat template understands reasoning levels act on it; the rest ignore it. For those, use the Thinking Budget instead."
        },
        {
          key: "thinking_budget_tokens",
          label: "Thinking Budget (tokens)",
          type: "number",
          showIf: { field: "enable_thinking", equals: true },
          helpText: "The most tokens the model may spend reasoning before the server closes the thought and makes it answer. Works on any thinking model. On a local machine every reasoning token is wall-clock time, so this is the surest speed control you have. Leave blank for no limit."
        },
        {
          key: "request_timeout_seconds",
          label: "Request Timeout (seconds)",
          type: "number",
          default: DEFAULT_REQUEST_TIMEOUT_SECONDS,
          helpText: `How long to wait for the server to take up a request before giving up (default ${DEFAULT_REQUEST_TIMEOUT_SECONDS}). This covers waiting behind another request and, on a router, loading the model off disk. Reading a long prompt does not count against it \u2014 the server reports its progress while it reads \u2014 and a long answer is never cut off. Leave blank for the default.`
        }
      ]
    },
    {
      title: "Sampling",
      helpText: "Sent only when filled in; blank leaves the server\u2019s own setting in charge. Model publishers usually name the values they want \u2014 Qwen3 asks for Top K 20 and Min P 0.",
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
          helpText: "Discourages tokens that have appeared at all."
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
    },
    {
      title: "Advanced Sampling",
      helpText: "The samplers llama.cpp offers beyond the usual set. All are off until you fill them in, and most stories never need them.",
      fields: [
        {
          key: "dry_multiplier",
          label: "DRY Multiplier",
          type: "number",
          helpText: "Strength of the DRY sampler, which penalises repeating whole phrases rather than single tokens \u2014 the usual cure for a roleplay model stuck in a loop. 0 is off; 0.8 is a common start."
        },
        {
          key: "xtc_probability",
          label: "XTC Probability",
          type: "number",
          helpText: "Chance, per token, that the XTC sampler removes the most likely choices to push the model toward less predictable prose. 0 is off; 0.5 is a common start."
        },
        {
          key: "xtc_threshold",
          label: "XTC Threshold",
          type: "number",
          helpText: "How likely a token must be before XTC may remove it. The server default is 0.1."
        },
        {
          key: "typical_p",
          label: "Typical P",
          type: "number",
          helpText: "Locally typical sampling. 1 is off."
        },
        {
          key: "top_n_sigma",
          label: "Top N Sigma",
          type: "number",
          helpText: "Keep only tokens within N standard deviations of the best one. -1 is off."
        },
        {
          key: "mirostat",
          label: "Mirostat",
          type: "enum",
          default: "",
          enumValues: [
            { value: "", label: "Server default" },
            { value: "0", label: "Off" },
            { value: "1", label: "Mirostat" },
            { value: "2", label: "Mirostat 2.0" }
          ],
          helpText: "Steers the text toward a target level of surprise instead of a fixed cut-off. While it is on, Top K, Typical P and Top P are ignored."
        }
      ]
    }
  ]
};
var plugin = {
  metadata,
  /**
   * Download, load, unload and delete models on a router. Its presence is
   * what gives the connection-profile editor its Manage Models window.
   */
  modelManagement,
  icon: {
    viewBox: "0 0 24 24",
    paths: [
      {
        d: "M9 2v2H7a3 3 0 00-3 3v2H2v2h2v2H2v2h2v2a3 3 0 003 3h2v2h2v-2h2v2h2v-2h2a3 3 0 003-3v-2h2v-2h-2v-2h2V9h-2V7a3 3 0 00-3-3h-2V2h-2v2h-2V2H9zM8 8h8v8H8V8z",
        fill: "currentColor",
        fillRule: "evenodd"
      }
    ]
  },
  config,
  capabilities,
  attachmentSupport,
  // Runtime configuration
  messageFormat,
  charsPerToken: 3.5,
  toolFormat: "openai",
  cheapModels,
  defaultContextWindow: 8192,
  // Conservative until the catalog reports the real one
  /**
   * Connection-profile options schema rendered by the host's profile editor.
   */
  getProviderOptionsSchema: () => optionsSchema,
  /**
   * Which profile option decides whether a turn will be a thinking turn.
   * The host needs the answer to pick the multi-character turn anchor:
   * llama-server continues a trailing assistant message as a prefill, and a
   * prefilled turn never opens the reasoning block (measured on b12774 — the
   * reply comes back with no `reasoning_content` at all). No `thinksByDefault`
   * fallback applies, because an unticked box here means thinking is switched
   * off on the wire, not left to the model.
   */
  thinkingTurnRule: {
    optionKey: "enable_thinking",
    enabledValues: [true],
    disabledValues: [false]
  },
  /**
   * Factory method to create a llama.cpp provider instance
   */
  createProvider: (baseUrl) => new LlamaCppProvider(baseUrl),
  /**
   * Factory method to create a llama.cpp embedding provider instance. The
   * address is that of a server started with `--embeddings`, which is a
   * different server from the one a chat profile uses.
   */
  createEmbeddingProvider: (baseUrl) => new LlamaCppEmbeddingProvider(baseUrl),
  /**
   * No static list: an embedding server serves the one model it was started
   * with, which the profile editor reads with Fetch Installed Models.
   */
  getEmbeddingModels: () => [],
  /**
   * Get the list of models the server offers: one for a single-model server,
   * every configured model for a router.
   */
  getAvailableModels: async (apiKey, baseUrl) => {
    return new LlamaCppProvider(baseUrl).getAvailableModels(apiKey);
  },
  /**
   * Live, detailed model list (context window, tools, vision, thinking).
   * Throws on failure so the host does not cache a partial list.
   */
  getModelCatalog: async (apiKey, baseUrl) => {
    const url = normalizeBaseUrl(baseUrl);
    logger6.debug("Fetching llama.cpp model catalog", { context: "plugin.getModelCatalog", baseUrl: url });
    return fetchLlamaCppModelCatalog(url, apiKey);
  },
  /**
   * Validate the connection. Returns false when the server refuses the key
   * and throws — with a message the profile editor shows — when the server
   * is unreachable or still loading its model.
   */
  validateApiKey: async (apiKey, baseUrl) => {
    return new LlamaCppProvider(baseUrl).validateApiKey(apiKey);
  },
  /**
   * Tools arrive in OpenAI format, which is what llama-server takes.
   */
  formatTools: (tools) => {
    const formattedTools = [];
    for (const tool of tools) {
      if (!("function" in tool)) {
        logger6.warn("Skipping tool with invalid format", { context: "plugin.formatTools" });
        continue;
      }
      formattedTools.push(tool);
    }
    return formattedTools;
  },
  /**
   * Parse tool calls from a llama-server response (OpenAI format)
   */
  parseToolCalls: (response) => {
    try {
      return parseOpenAIToolCalls(response);
    } catch (error) {
      logger6.error(
        "Error parsing tool calls from llama.cpp response",
        { context: "plugin.parseToolCalls" },
        error instanceof Error ? error : void 0
      );
      return [];
    }
  },
  /**
   * Detect spontaneous XML tool call markers in text responses. Checks all
   * XML formats, since a model whose template lacks tool support will often
   * write the call out as text instead.
   */
  hasTextToolMarkers(text) {
    return hasAnyXMLToolMarkers(text);
  },
  /**
   * Parse spontaneous XML tool calls from text responses
   */
  parseTextToolCalls(text) {
    try {
      return parseAllXMLAsToolCalls(text);
    } catch (error) {
      logger6.error(
        "Error parsing text tool calls",
        { context: "llamacpp.parseTextToolCalls" },
        error instanceof Error ? error : void 0
      );
      return [];
    }
  },
  /**
   * Strip spontaneous XML tool call markers from text responses
   */
  stripTextToolMarkers(text) {
    return stripAllXMLToolMarkers(text);
  }
};
var qtap_plugin_llamacpp_default = plugin;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  plugin
});
