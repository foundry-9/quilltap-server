// GENERATED FILE — DO NOT EDIT BY HAND.
// The host's copy of @quilltap/plugin-sdk/runtime, lent to every plugin Quilltap loads,
// bundled from packages/plugin-sdk/src/runtime/index.ts by scripts/build-plugin-sdk-host-copy.mjs.
// Regenerate with `npm run build:plugin-sdk-host-copy`.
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

// packages/plugin-sdk/src/runtime/index.ts
var runtime_exports = {};
__export(runtime_exports, {
  CALL_BUDGETS_MS: () => CALL_BUDGETS_MS,
  DEFAULT_REQUEST_TIMEOUT_MS: () => DEFAULT_REQUEST_TIMEOUT_MS,
  ModerationRejectionError: () => ModerationRejectionError,
  SDK_RUNTIME_MARKER: () => SDK_RUNTIME_MARKER,
  SSE_INCOMPLETE_EVENT: () => SSE_INCOMPLETE_EVENT,
  applyDescriptionLimit: () => applyDescriptionLimit,
  applyProfileParameters: () => applyProfileParameters,
  assertFiniteEmbedding: () => assertFiniteEmbedding,
  buildRequestAbortSignal: () => buildRequestAbortSignal,
  buildSdkClientOptions: () => buildSdkClientOptions,
  buildSdkRequestOptions: () => buildSdkRequestOptions,
  callBudgetMs: () => callBudgetMs,
  callSignal: () => callSignal,
  collapseLeadingSystemMessages: () => collapseLeadingSystemMessages,
  convertFromAnthropicFormat: () => convertFromAnthropicFormat,
  convertFromGoogleFormat: () => convertFromGoogleFormat,
  convertTextToolToRequest: () => convertToToolCallRequest,
  convertToAnthropicFormat: () => convertToAnthropicFormat,
  convertToGoogleFormat: () => convertToGoogleFormat,
  convertToolTo: () => convertToolTo,
  convertToolsTo: () => convertToolsTo,
  createConsoleLogger: () => createConsoleLogger,
  createNoopLogger: () => createNoopLogger,
  createOpenAIStyleEmbeddingProvider: () => createOpenAIStyleEmbeddingProvider,
  createPluginLogger: () => createPluginLogger,
  createSystemPromptPlugin: () => createSystemPromptPlugin,
  decodeBase64Text: () => decodeBase64Text,
  defineProvider: () => defineProvider,
  defineSearchProvider: () => defineSearchProvider,
  detectToolCallFormat: () => detectToolCallFormat,
  downloadImage: () => downloadImage,
  errorCodeForStatus: () => errorCodeForStatus,
  formatSearchResults: () => formatSearchResults,
  getLogLevelFromEnv: () => getLogLevelFromEnv,
  getQuilltapUserAgent: () => getQuilltapUserAgent,
  getQuilltapVersion: () => getQuilltapVersion,
  hasAnyXMLToolMarkers: () => hasAnyXMLToolMarkers,
  hasCoreLogger: () => hasCoreLogger,
  hasFunctionCallMarkers: () => hasFunctionCallMarkers,
  hasFunctionCallsMarkers: () => hasFunctionCallsMarkers,
  hasInvokeMarkers: () => hasInvokeMarkers,
  hasToolCallMarkers: () => hasToolCallMarkers,
  hasToolCalls: () => hasToolCalls,
  hasToolUseMarkers: () => hasToolUseMarkers,
  hostFetch: () => hostFetch,
  isReservedToolName: () => isReservedToolName,
  isVMEnvironment: () => isVMEnvironment,
  normalizeCacheUsage: () => normalizeCacheUsage,
  normalizeToolName: () => normalizeToolName,
  openWithFirstByteTimeout: () => openWithFirstByteTimeout,
  parseAllXMLAsToolCalls: () => parseAllXMLAsToolCalls,
  parseAllXMLFormats: () => parseAllXMLFormats,
  parseAnthropicToolCalls: () => parseAnthropicToolCalls,
  parseFunctionCallFormat: () => parseFunctionCallFormat,
  parseFunctionCallsFormat: () => parseFunctionCallsFormat,
  parseGoogleToolCalls: () => parseGoogleToolCalls,
  parseInvokeFormat: () => parseInvokeFormat,
  parseOpenAIToolCalls: () => parseOpenAIToolCalls,
  parseToolCallFormat: () => parseToolCallFormat,
  parseToolCalls: () => parseToolCalls,
  parseToolUseFormat: () => parseToolUseFormat,
  pluginError: () => pluginError,
  readServerSentEvents: () => readServerSentEvents,
  resolveHostGateway: () => resolveHostGateway,
  resolveProfileTimeoutMs: () => resolveProfileTimeoutMs,
  resolveRequestTimeoutMs: () => resolveRequestTimeoutMs,
  retryAfterMsFrom: () => retryAfterMsFrom,
  rewriteLocalhostUrl: () => rewriteLocalhostUrl,
  sdkCallOptions: () => sdkCallOptions,
  stripAllXMLToolMarkers: () => stripAllXMLToolMarkers,
  stripFunctionCallMarkers: () => stripFunctionCallMarkers,
  stripFunctionCallsMarkers: () => stripFunctionCallsMarkers,
  stripInvokeMarkers: () => stripInvokeMarkers,
  stripToolCallMarkers: () => stripToolCallMarkers,
  stripToolUseMarkers: () => stripToolUseMarkers,
  toModerationRejection: () => toModerationRejection,
  validateSystemPromptPlugin: () => validateSystemPromptPlugin
});
module.exports = __toCommonJS(runtime_exports);

// packages/plugin-sdk/src/runtime/marker.ts
var SDK_RUNTIME_MARKER = "quilltap-plugin-sdk-runtime:a7c3e1f9";
var MARKER_GLOBAL = /* @__PURE__ */ Symbol.for("quilltap.plugin-sdk.runtime-marker");
function carryRuntimeMarker() {
  globalThis[MARKER_GLOBAL] = SDK_RUNTIME_MARKER;
}

// packages/plugin-sdk/src/runtime/logging/plugin-logger.ts
var import_plugin_sdk = require("@quilltap/plugin-sdk");
function getCoreLoggerFactory() {
  return (0, import_plugin_sdk.readHostServices)().createLogger ?? null;
}
function hasCoreLogger() {
  return getCoreLoggerFactory() !== null;
}
function createConsoleLoggerWithChild(prefix, minLevel = "debug", baseContext = {}) {
  const levels = ["debug", "info", "warn", "error"];
  const shouldLog = (level) => levels.indexOf(level) >= levels.indexOf(minLevel);
  const formatContext = (context) => {
    const merged = { ...baseContext, ...context };
    const entries = Object.entries(merged).filter(([key]) => key !== "context").map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(" ");
    return entries ? ` ${entries}` : "";
  };
  const logger = {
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
  return logger;
}
function createPluginLogger(pluginName, minLevel = "debug") {
  carryRuntimeMarker();
  const coreFactory = getCoreLoggerFactory();
  if (coreFactory) {
    return coreFactory(pluginName);
  }
  return createConsoleLoggerWithChild(pluginName, minLevel);
}
function getLogLevelFromEnv() {
  if (typeof process !== "undefined" && process.env) {
    const envLevel = process.env.LOG_LEVEL || process.env.QUILLTAP_LOG_LEVEL;
    if (envLevel && ["debug", "info", "warn", "error"].includes(envLevel)) {
      return envLevel;
    }
  }
  return "info";
}

// packages/plugin-sdk/src/runtime/logging/console.ts
function createConsoleLogger(prefix, minLevel = "info") {
  const levels = ["debug", "info", "warn", "error"];
  const shouldLog = (level) => levels.indexOf(level) >= levels.indexOf(minLevel);
  const formatContext = (context) => {
    if (!context) return "";
    const entries = Object.entries(context).filter(([key]) => key !== "context").map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(" ");
    return entries ? ` ${entries}` : "";
  };
  return {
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
    }
  };
}
function createNoopLogger() {
  const noop = () => {
  };
  return {
    debug: noop,
    info: noop,
    warn: noop,
    error: noop
  };
}

// packages/plugin-sdk/src/runtime/version.ts
var import_plugin_sdk2 = require("@quilltap/plugin-sdk");
function getQuilltapVersion() {
  return (0, import_plugin_sdk2.readHostServices)().appVersion ?? "unknown";
}
function getQuilltapUserAgent() {
  return `Quilltap/${getQuilltapVersion()}`;
}

// packages/plugin-sdk/src/runtime/reserved-names.ts
var import_plugin_sdk3 = require("@quilltap/plugin-sdk");
function isReservedToolName(name) {
  const check = (0, import_plugin_sdk3.readHostServices)().isReservedToolName;
  return check ? check(name) === true : false;
}

// packages/plugin-sdk/src/runtime/host-fetch.ts
var import_plugin_sdk4 = require("@quilltap/plugin-sdk");
function hostFetch(url, options) {
  const service = (0, import_plugin_sdk4.readHostServices)().safeFetch;
  if (!service) {
    const error = new Error("The Quilltap host provides no safeFetch service here");
    error.code = "HOST_SERVICE_MISSING";
    return Promise.reject(error);
  }
  return service(url, options);
}

// packages/plugin-sdk/src/runtime/providers/request-budget.ts
var DEFAULT_REQUEST_TIMEOUT_MS = 3e5;
function resolveRequestTimeoutMs(params, defaultMs = DEFAULT_REQUEST_TIMEOUT_MS) {
  const requested = params.requestTimeoutMs;
  return typeof requested === "number" && requested > 0 ? requested : defaultMs;
}
function buildSdkRequestOptions(params) {
  const requested = params.requestTimeoutMs;
  if (typeof requested !== "number" || requested <= 0) return void 0;
  return { timeout: requested, maxRetries: 0 };
}
function buildSdkClientOptions(params, defaultMs = DEFAULT_REQUEST_TIMEOUT_MS) {
  const capped = typeof params.requestTimeoutMs === "number" && params.requestTimeoutMs > 0;
  return {
    timeout: resolveRequestTimeoutMs(params, defaultMs),
    maxRetries: capped ? 0 : 2
  };
}
function buildRequestAbortSignal(params, defaultMs = DEFAULT_REQUEST_TIMEOUT_MS) {
  return AbortSignal.timeout(resolveRequestTimeoutMs(params, defaultMs));
}

// packages/plugin-sdk/src/runtime/providers/call-budget.ts
var CALL_BUDGETS_MS = Object.freeze({
  keyCheck: 15e3,
  modelList: 15e3,
  embedding: 12e4,
  image: 3e5,
  search: 3e4,
  imageDownload: 6e4,
  moderation: 15e3
});
function callBudgetMs(kind, overrideMs) {
  const budget = CALL_BUDGETS_MS[kind];
  if (budget === void 0) {
    throw new Error(`Unknown call kind: ${String(kind)}`);
  }
  if (typeof overrideMs === "number" && Number.isFinite(overrideMs) && overrideMs > 0) {
    return Math.min(overrideMs, budget);
  }
  return budget;
}
function anySignal(signals) {
  const withAny = AbortSignal;
  if (typeof withAny.any === "function") return withAny.any(signals);
  const controller = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      return controller.signal;
    }
  }
  const onAbort = (event) => {
    const source = event.target;
    controller.abort(source.reason);
    for (const signal of signals) signal.removeEventListener("abort", onAbort);
  };
  for (const signal of signals) signal.addEventListener("abort", onAbort);
  return controller.signal;
}
function callSignal(kind, outer, overrideMs) {
  const timeout = AbortSignal.timeout(callBudgetMs(kind, overrideMs));
  return outer ? anySignal([outer, timeout]) : timeout;
}
function sdkCallOptions(kind) {
  return { timeout: callBudgetMs(kind), maxRetries: 0 };
}

// packages/plugin-sdk/src/runtime/providers/transport.ts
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

// packages/plugin-sdk/src/runtime/providers/profile-parameters.ts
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

// packages/plugin-sdk/src/runtime/providers/cache-usage.ts
function count(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
function normalizeCacheUsage(counts) {
  const reads = Math.max(0, count(counts.cacheReads));
  const writes = Math.max(0, count(counts.cacheWrites));
  const usage = {
    promptTokens: Math.max(0, count(counts.prompt) - reads),
    completionTokens: count(counts.completion),
    totalTokens: Math.max(0, count(counts.total) - reads)
  };
  if (reads <= 0 && writes <= 0) return { usage };
  return {
    usage,
    cacheUsage: {
      ...reads > 0 ? { cacheReadInputTokens: reads, cachedTokens: reads } : {},
      ...writes > 0 ? { cacheCreationInputTokens: writes } : {}
    }
  };
}

// packages/plugin-sdk/src/runtime/providers/embedding-client.ts
var import_plugin_sdk6 = require("@quilltap/plugin-sdk");

// packages/plugin-sdk/src/runtime/errors.ts
var import_plugin_sdk5 = require("@quilltap/plugin-sdk");
function pluginError(code, message, options = {}) {
  carryRuntimeMarker();
  const error = new Error(message, options.cause === void 0 ? void 0 : { cause: options.cause });
  error.name = "PluginError";
  error.code = code;
  if (options.retryAfterMs !== void 0) error.retryAfterMs = options.retryAfterMs;
  return error;
}
function errorCodeForStatus(status) {
  switch (status) {
    case 401:
    case 403:
      return import_plugin_sdk5.PLUGIN_ERROR_CODES.AUTH;
    case 404:
      return import_plugin_sdk5.PLUGIN_ERROR_CODES.MODEL_NOT_FOUND;
    case 429:
      return import_plugin_sdk5.PLUGIN_ERROR_CODES.RATE_LIMIT;
    default:
      return void 0;
  }
}
function retryAfterMsFrom(headers, now = Date.now()) {
  if (!headers) return void 0;
  const inMs = headers.get("retry-after-ms")?.trim();
  if (inMs && Number.isFinite(Number(inMs)) && Number(inMs) >= 0) return Number(inMs);
  const after = headers.get("retry-after")?.trim();
  if (!after) return void 0;
  if (/^\d+(\.\d+)?$/.test(after)) return Math.round(Number(after) * 1e3);
  const date = Date.parse(after);
  return Number.isNaN(date) ? void 0 : Math.max(0, date - now);
}
var ModerationRejectionError = class extends Error {
  constructor(message, statusCode, providerReason, pluginName) {
    super(message);
    this.statusCode = statusCode;
    this.providerReason = providerReason;
    this.pluginName = pluginName;
    this.code = import_plugin_sdk5.PLUGIN_ERROR_CODES.MODERATION_REJECTED;
    this.name = "ModerationRejectionError";
  }
};

// packages/plugin-sdk/src/runtime/providers/embedding-client.ts
function noAnswerReason(error) {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause;
  if (!cause || typeof cause !== "object") return error.message;
  const details = [cause.code, cause.message].filter((part) => typeof part === "string" && part !== "");
  return details.length > 0 ? `${error.message} (${details.join(": ")})` : error.message;
}
function errorInAnswer(error) {
  const { message, code } = typeof error === "object" && error ? error : { message: error };
  return {
    reason: typeof message === "string" && message.trim() || "the service reported an error and gave no details",
    status: /^\d{3}$/.test(String(code)) ? Number(code) : void 0
  };
}
function retryAfterMs(response) {
  const header = response.headers.get("retry-after");
  if (!header) return void 0;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1e3;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : void 0;
}
function createOpenAIStyleEmbeddingProvider(config) {
  const { providerName, baseUrl } = config;
  const log = createPluginLogger(config.pluginName);
  const embeddingsUrl = `${baseUrl}${config.embeddingsPath ?? "/embeddings"}`;
  const headers = (apiKey, json) => ({
    ...json ? { "Content-Type": "application/json" } : {},
    Authorization: `Bearer ${apiKey}`,
    "User-Agent": getQuilltapUserAgent(),
    ...config.extraHeaders ?? {}
  });
  async function embed(input, model, apiKey, options, what) {
    const payload = { model, input };
    if (options?.dimensions) payload.dimensions = options.dimensions;
    const context = `${providerName}Embeddings.${Array.isArray(input) ? "generateBatchEmbeddings" : "generateEmbedding"}`;
    log.debug(`${providerName} ${what} request`, { context, model, inputs: Array.isArray(input) ? input.length : 1 });
    let response;
    try {
      response = await fetch(embeddingsUrl, {
        method: "POST",
        headers: headers(apiKey, true),
        body: JSON.stringify(payload),
        signal: callSignal("embedding")
      });
    } catch (error) {
      const reason = noAnswerReason(error);
      log.error(`${providerName} ${what} failed`, { context, error: reason });
      throw pluginError(import_plugin_sdk6.PLUGIN_ERROR_CODES.NETWORK, `${providerName} ${what} failed: ${reason}`, { cause: error });
    }
    const fail = (reason, status) => {
      log.error(`${providerName} ${what} failed`, { context, status: response.status, reportedStatus: status, error: reason });
      const message = `${providerName} ${what} failed: ${reason}`;
      const code = status === void 0 ? void 0 : errorCodeForStatus(status);
      if (!code) return new Error(message);
      return pluginError(code, message, code === import_plugin_sdk6.PLUGIN_ERROR_CODES.RATE_LIMIT ? { retryAfterMs: retryAfterMs(response) } : {});
    };
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw fail(body.error?.message || response.statusText, response.status);
    }
    const answer = await response.json();
    if (answer?.error) {
      const { reason, status } = errorInAnswer(answer.error);
      throw fail(reason, status);
    }
    if (!Array.isArray(answer?.data)) throw fail("the answer held no embeddings");
    if (Array.isArray(input) && answer.data.length !== input.length) {
      throw fail(`${input.length} texts were sent and ${answer.data.length} embeddings came back`);
    }
    return answer;
  }
  function result(embedding, model, answer) {
    assertFiniteEmbedding(embedding, providerName);
    return {
      embedding,
      model,
      dimensions: embedding.length,
      usage: answer.usage ? { promptTokens: answer.usage.prompt_tokens ?? 0, totalTokens: answer.usage.total_tokens ?? 0 } : void 0
    };
  }
  const provider = {
    async generateEmbedding(text, model, apiKey, options) {
      const answer = await embed(text, model, apiKey, options, "embedding");
      return result(answer.data[0]?.embedding, model, answer);
    },
    async generateBatchEmbeddings(texts, model, apiKey, options) {
      const answer = await embed(texts, model, apiKey, options, "batch embedding");
      return answer.data.map((item) => result(item.embedding, model, answer));
    }
  };
  const listing = config.listModels;
  if (listing) {
    const fallback = (reason) => {
      if (!listing.fallbackModelIds) throw new Error(`${providerName} embedding model listing failed: ${reason}`);
      log.debug(`${providerName} embedding models: answering the built-in list`, {
        context: `${providerName}Embeddings.getAvailableModels`,
        reason
      });
      return [...listing.fallbackModelIds];
    };
    provider.getAvailableModels = async (apiKey) => {
      const context = `${providerName}Embeddings.getAvailableModels`;
      try {
        const response = await fetch(`${baseUrl}${listing.path}`, {
          headers: headers(apiKey, false),
          signal: callSignal("modelList")
        });
        if (!response.ok) return fallback(`HTTP ${response.status}`);
        const data = await response.json();
        const ids = Array.isArray(data.data) ? data.data.map((m) => m.id).filter((id) => typeof id === "string") : [];
        const models = listing.filter ? ids.filter(listing.filter) : ids;
        log.debug(`Listed ${providerName} embedding models`, { context, count: models.length });
        return models.length > 0 ? models : fallback("none listed");
      } catch (error) {
        if (!listing.fallbackModelIds) throw error;
        log.error(`Failed to fetch ${providerName} embedding models`, { context }, error instanceof Error ? error : void 0);
        return [...listing.fallbackModelIds];
      }
    };
    provider.isAvailable = async (apiKey) => {
      if (!apiKey) return false;
      try {
        const models = await provider.getAvailableModels(apiKey);
        return models.length > 0;
      } catch {
        return false;
      }
    };
  }
  return provider;
}

// packages/plugin-sdk/src/runtime/providers/download-image.ts
var DEFAULT_IMAGE_DOWNLOAD_MAX_BYTES = 25 * 1024 * 1024;
function sniffImageType(bytes) {
  const ascii = (start, end) => String.fromCharCode(...bytes.subarray(start, end));
  if (bytes.length >= 8 && bytes[0] === 137 && ascii(1, 4) === "PNG" && bytes[4] === 13 && bytes[5] === 10 && bytes[6] === 26 && bytes[7] === 10) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (bytes.length >= 6 && (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a")) return "image/gif";
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}
function failure(message, code) {
  const error = new Error(message);
  if (code !== void 0) error.code = code;
  return error;
}
function messageFor(code, hostMessage, label) {
  switch (code) {
    case "BAD_SCHEME":
      return "Image URL must use https";
    case "BAD_URL":
      return /credential/i.test(hostMessage) ? "Image URL must not carry credentials" : "Image URL is not valid";
    case "BLOCKED_ADDRESS":
      return "Image URL points at a non-public address";
    case "TOO_MANY_REDIRECTS":
      return `Failed to download ${label} image: too many redirects`;
    case "TOO_LARGE":
      return `${label} image exceeds the size limit`;
    default:
      return `Failed to download ${label} image: ${hostMessage}`;
  }
}
async function downloadImage(url, options) {
  const { label } = options;
  const maxBytes = options.maxBytes ?? DEFAULT_IMAGE_DOWNLOAD_MAX_BYTES;
  const log = createPluginLogger("plugin-sdk:download-image");
  log.debug("Downloading a provider image", { context: "downloadImage", label, maxBytes });
  let response;
  try {
    response = await hostFetch(url, {
      maxBytes,
      schemes: ["https:"],
      maxRedirects: options.maxRedirects ?? 3,
      timeoutMs: options.timeoutMs ?? callBudgetMs("imageDownload")
    });
  } catch (error) {
    const code = error.code;
    const hostMessage = error instanceof Error ? error.message : String(error);
    const message = messageFor(typeof code === "string" ? code : void 0, hostMessage, label);
    log.debug("Provider image download refused or failed", { context: "downloadImage", label, code, message });
    throw failure(message, typeof code === "string" ? code : void 0);
  }
  if (!response.ok) {
    log.debug("Provider image download answered with an error", { context: "downloadImage", label, status: response.status });
    throw failure(`Failed to download ${label} image: HTTP ${response.status}`);
  }
  if (response.body.length === 0) {
    throw failure(`Failed to download ${label} image: empty body`);
  }
  const sniffed = sniffImageType(response.body);
  if (!sniffed) {
    log.debug("Provider image download is not an image", {
      context: "downloadImage",
      label,
      bytes: response.body.length,
      contentType: response.headers.get("content-type"),
      contentEncoding: response.headers.get("content-encoding")
    });
    throw failure(`Failed to download ${label} image: the server did not send a PNG, JPEG, GIF or WebP image`);
  }
  const contentType = response.headers.get("content-type");
  const mimeType = contentType && contentType.startsWith("image/") ? contentType.split(";")[0] : sniffed;
  log.debug("Downloaded a provider image", { context: "downloadImage", label, bytes: response.body.length, mimeType });
  return { data: Buffer.from(response.body).toString("base64"), mimeType };
}

// packages/plugin-sdk/src/runtime/providers/moderation-rejection.ts
function toModerationRejection(error, rule) {
  if (!error || typeof error !== "object") return error;
  const err = error;
  const rawCode = err.code ?? err.error?.code;
  const code = typeof rawCode === "number" || typeof rawCode === "string" ? String(rawCode) : void 0;
  const message = typeof err.message === "string" ? err.message : "";
  const lowered = message.toLowerCase();
  const byCode = code !== void 0 && (rule.codes ?? []).includes(code);
  const byPhrase = (rule.phrases ?? []).some((phrase) => lowered.includes(phrase.toLowerCase()));
  const byPattern = (rule.patterns ?? []).some((pattern) => pattern.test(message));
  if (!byCode && !byPhrase && !byPattern) return error;
  createPluginLogger(rule.pluginName).debug("Provider refused the request on content grounds", {
    context: "toModerationRejection",
    provider: rule.providerName,
    code,
    matchedBy: byCode ? "code" : byPhrase ? "phrase" : "pattern"
  });
  return new ModerationRejectionError(
    message || rule.message || `${rule.providerName} refused this request on content grounds`,
    typeof err.status === "number" ? err.status : void 0,
    code ?? rule.defaultReason,
    rule.pluginName
  );
}

// packages/plugin-sdk/src/runtime/providers/base64-text.ts
function decodeBase64Text(data) {
  const normalize = (s) => s.replace(/\s+/g, "").replace(/=+$/, "");
  const decoded = Buffer.from(data, "base64");
  if (normalize(decoded.toString("base64")) === normalize(data)) {
    return decoded.toString("utf-8");
  }
  return data;
}

// packages/plugin-sdk/src/runtime/providers/server-sent-events.ts
var SSE_INCOMPLETE_EVENT = "SSE_INCOMPLETE_EVENT";
async function* readServerSentEvents(body) {
  if (!body) {
    throw new Error("Response body is empty");
  }
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let skipLeadingLF = false;
  let data = [];
  let eventType = "";
  let lastId = "";
  let finished = false;
  function* takeLines(final) {
    let start = 0;
    if (skipLeadingLF && buffer.startsWith("\n")) start = 1;
    skipLeadingLF = false;
    for (let i = start; i < buffer.length; i++) {
      const ch = buffer[i];
      if (ch !== "\n" && ch !== "\r") continue;
      const line = buffer.slice(start, i);
      if (ch === "\r") {
        if (i + 1 < buffer.length) {
          if (buffer[i + 1] === "\n") i++;
        } else if (!final) {
          skipLeadingLF = true;
        }
      }
      start = i + 1;
      yield line;
    }
    buffer = buffer.slice(start);
  }
  function applyLine(line) {
    if (line === "") {
      const event = data.length > 0 ? { event: eventType || "message", data: data.join("\n"), id: lastId } : void 0;
      data = [];
      eventType = "";
      return event;
    }
    if (line.startsWith(":")) return void 0;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    switch (field) {
      case "data":
        data.push(value);
        break;
      case "event":
        eventType = value;
        break;
      case "id":
        if (!value.includes("\0")) lastId = value;
        break;
      default:
        break;
    }
    return void 0;
  }
  try {
    for (; ; ) {
      const { done, value } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        for (const line of takeLines(true)) {
          const event = applyLine(line);
          if (event) yield event;
        }
        finished = true;
        if (data.length > 0 || buffer.trim() !== "") {
          throw Object.assign(new Error("The event stream ended inside an event"), { code: SSE_INCOMPLETE_EVENT });
        }
        return;
      }
      buffer += decoder.decode(value, { stream: true });
      for (const line of takeLines(false)) {
        const event = applyLine(line);
        if (event) yield event;
      }
    }
  } finally {
    if (!finished) {
      await reader.cancel().catch(() => void 0);
    }
    reader.releaseLock();
  }
}

// packages/plugin-sdk/src/runtime/tools/parsers.ts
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
    console.error("[plugin-sdk] Error parsing OpenAI tool calls:", error);
  }
  return toolCalls;
}
function parseAnthropicToolCalls(response) {
  const toolCalls = [];
  try {
    const resp = response;
    if (!resp?.content || !Array.isArray(resp.content)) {
      return toolCalls;
    }
    for (const block of resp.content) {
      const b = block;
      if (b.type === "tool_use" && b.name) {
        toolCalls.push({
          name: b.name,
          arguments: b.input || {},
          callId: b.id || void 0
        });
      }
    }
  } catch (error) {
    console.error("[plugin-sdk] Error parsing Anthropic tool calls:", error);
  }
  return toolCalls;
}
function parseGoogleToolCalls(response) {
  const toolCalls = [];
  try {
    const resp = response;
    const candidates = resp?.candidates;
    const parts = candidates?.[0]?.content?.parts;
    if (!parts || !Array.isArray(parts)) {
      return toolCalls;
    }
    for (const part of parts) {
      const p = part;
      if (p.functionCall) {
        toolCalls.push({
          name: p.functionCall.name,
          arguments: p.functionCall.args || {}
        });
      }
    }
  } catch (error) {
    console.error("[plugin-sdk] Error parsing Google tool calls:", error);
  }
  return toolCalls;
}
function detectToolCallFormat(response) {
  if (!response || typeof response !== "object") {
    return null;
  }
  const resp = response;
  if (resp.tool_calls && Array.isArray(resp.tool_calls)) {
    return "openai";
  }
  if (resp.toolCalls && Array.isArray(resp.toolCalls)) {
    return "openai";
  }
  const choices = resp.choices;
  if (choices?.[0]?.message?.tool_calls || choices?.[0]?.message?.toolCalls) {
    return "openai";
  }
  if (choices?.[0]?.delta?.tool_calls || choices?.[0]?.delta?.toolCalls) {
    return "openai";
  }
  if (resp.content && Array.isArray(resp.content)) {
    const hasToolUse = resp.content.some(
      (block) => block.type === "tool_use"
    );
    if (hasToolUse) {
      return "anthropic";
    }
  }
  const candidates = resp.candidates;
  if (candidates?.[0]?.content?.parts) {
    const hasFunctionCall = candidates[0].content.parts.some((part) => part.functionCall);
    if (hasFunctionCall) {
      return "google";
    }
  }
  return null;
}
function parseToolCalls(response, format = "auto") {
  let actualFormat = format;
  if (format === "auto") {
    actualFormat = detectToolCallFormat(response);
    if (!actualFormat) {
      return [];
    }
  }
  switch (actualFormat) {
    case "openai":
      return parseOpenAIToolCalls(response);
    case "anthropic":
      return parseAnthropicToolCalls(response);
    case "google":
      return parseGoogleToolCalls(response);
    default:
      return [];
  }
}
function hasToolCalls(response) {
  const format = detectToolCallFormat(response);
  return format !== null;
}

// packages/plugin-sdk/src/runtime/tools/converters.ts
function convertToAnthropicFormat(tool) {
  return {
    name: tool.function.name,
    description: tool.function.description ?? "",
    input_schema: {
      type: "object",
      properties: tool.function.parameters?.properties ?? {},
      required: tool.function.parameters?.required ?? []
    }
  };
}
function convertToGoogleFormat(tool) {
  return {
    name: tool.function.name,
    description: tool.function.description ?? "",
    parameters: {
      type: "object",
      properties: tool.function.parameters?.properties ?? {},
      required: tool.function.parameters?.required ?? []
    }
  };
}
function convertFromAnthropicFormat(tool) {
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description ?? "",
      parameters: {
        type: "object",
        properties: tool.input_schema.properties,
        required: tool.input_schema.required ?? []
      }
    }
  };
}
function convertFromGoogleFormat(tool) {
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: {
        type: "object",
        properties: tool.parameters.properties,
        required: tool.parameters.required
      }
    }
  };
}
function applyDescriptionLimit(tool, maxBytes) {
  if (!tool || !tool.description) {
    return tool;
  }
  const warningText = " [Note: description truncated due to length limit]";
  const maxDescBytes = maxBytes - Buffer.byteLength(warningText);
  if (maxDescBytes <= 0) {
    console.warn("[plugin-sdk] Length limit too small for warning text:", maxBytes);
    return tool;
  }
  const descBytes = Buffer.byteLength(tool.description);
  if (descBytes > maxBytes) {
    let truncated = tool.description;
    while (Buffer.byteLength(truncated) > maxDescBytes && truncated.length > 0) {
      truncated = truncated.slice(0, -1);
    }
    return {
      ...tool,
      description: truncated + warningText
    };
  }
  return tool;
}
function convertToolTo(tool, target) {
  switch (target) {
    case "anthropic":
      return convertToAnthropicFormat(tool);
    case "google":
      return convertToGoogleFormat(tool);
    case "openai":
    default:
      return tool;
  }
}
function convertToolsTo(tools, target) {
  return tools.map((tool) => convertToolTo(tool, target));
}

// packages/plugin-sdk/src/runtime/tools/text-parsers.ts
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
function hasFunctionCallsMarkers(response) {
  return /<function_calls>/i.test(response);
}
function hasToolCallMarkers(response) {
  return /<tool_call>/i.test(response);
}
function hasFunctionCallMarkers(response) {
  return /<function_call\s+/i.test(response);
}
function hasToolUseMarkers(response) {
  return /<tool_use[\s>]/i.test(response);
}
function hasInvokeMarkers(response) {
  return /<invoke\s+name=/i.test(response);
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
function stripFunctionCallsMarkers(response) {
  return response.replace(/<function_calls>[\s\S]*?<\/function_calls>/gi, "");
}
function stripToolCallMarkers(response) {
  return response.replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "");
}
function stripFunctionCallMarkers(response) {
  return response.replace(/<function_call\s+[^>]*>[\s\S]*?<\/function_call>/gi, "");
}
function stripToolUseMarkers(response) {
  return response.replace(/<tool_use[\s>][\s\S]*?<\/tool_use>/gi, "");
}
function stripInvokeMarkers(response) {
  return response.replace(/<invoke\s+name=["'][^"']*["']>[\s\S]*?<\/invoke>/gi, "");
}

// packages/plugin-sdk/src/runtime/providers/define-provider.ts
function asError(error) {
  return error instanceof Error ? error : void 0;
}
function openAITools(tools, log) {
  const formatted = [];
  for (const tool of tools) {
    if (!("function" in tool)) {
      log().warn("Skipping tool with invalid format", { context: "plugin.formatTools" });
      continue;
    }
    formatted.push(tool);
  }
  return formatted;
}
function universalTool(tool) {
  return {
    type: "function",
    function: {
      name: tool.function.name,
      description: tool.function.description ?? "",
      parameters: {
        type: "object",
        properties: tool.function.parameters?.properties ?? {},
        required: tool.function.parameters?.required ?? []
      }
    }
  };
}
function deriveFormatTools(format, log) {
  const convert = format === "anthropic" ? (tool) => convertToAnthropicFormat(universalTool(tool)) : format === "google" ? (tool) => convertToGoogleFormat(tool) : (tool) => tool;
  return (tools) => {
    try {
      return openAITools(tools, log).map(convert);
    } catch (error) {
      log().error(`Error formatting tools in the ${format} format`, { context: "plugin.formatTools" }, asError(error));
      return [];
    }
  };
}
function parseGoogleResponse(response) {
  const pre = response?.functionCalls;
  if (Array.isArray(pre)) {
    return pre.map((fc) => ({ name: fc.name, arguments: fc.args || {} }));
  }
  return parseGoogleToolCalls(response);
}
function deriveParseToolCalls(format, log) {
  const parse = format === "anthropic" ? parseAnthropicToolCalls : format === "google" ? parseGoogleResponse : parseOpenAIToolCalls;
  return (response) => {
    try {
      return parse(response);
    } catch (error) {
      log().error(`Error parsing tool calls in the ${format} format`, { context: "plugin.parseToolCalls" }, asError(error));
      return [];
    }
  };
}
function deriveTextMarkerHooks(markers, log) {
  const parse = markers === "tool-use" ? (text) => parseToolUseFormat(text).map(convertToToolCallRequest) : (text) => parseAllXMLAsToolCalls(text);
  return {
    hasTextToolMarkers: markers === "tool-use" ? hasToolUseMarkers : hasAnyXMLToolMarkers,
    parseTextToolCalls: (text) => {
      try {
        return parse(text);
      } catch (error) {
        log().error("Error parsing text tool calls", { context: "plugin.parseTextToolCalls" }, asError(error));
        return [];
      }
    },
    stripTextToolMarkers: markers === "tool-use" ? (text) => stripToolUseMarkers(text).replace(/\n{3,}/g, "\n\n").replace(/  +/g, " ").trim() : stripAllXMLToolMarkers
  };
}
function defined(value) {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== void 0));
}
function defineProvider(spec) {
  const log = () => createPluginLogger(spec.pluginName);
  const { tools, getAvailableModels, ...textRest } = spec.text;
  const { format, textMarkers = "xml", ...toolOverrides } = tools;
  const staticModelIds = [...spec.staticModelIds ?? []];
  const validateApiKey = spec.validateApiKey ?? (async (apiKey, baseUrl) => {
    try {
      const valid = await spec.provider(baseUrl).validateApiKey(apiKey);
      log().debug("API key checked", { context: "plugin.validateApiKey", provider: spec.metadata.providerName, valid });
      return valid;
    } catch (error) {
      log().error(
        "API key check failed",
        { context: "plugin.validateApiKey", provider: spec.metadata.providerName, baseUrl },
        asError(error)
      );
      return false;
    }
  });
  const listModels = getAvailableModels ?? (async (apiKey, baseUrl) => {
    try {
      const listed = await spec.provider(baseUrl).getAvailableModels(apiKey);
      const seen = new Set(listed);
      const models = [...listed, ...staticModelIds.filter((id) => !seen.has(id))];
      log().debug("Listed models", {
        context: "plugin.getAvailableModels",
        provider: spec.metadata.providerName,
        listed: listed.length,
        count: models.length
      });
      return models;
    } catch (error) {
      log().error(
        "Failed to fetch models; answering the static list",
        { context: "plugin.getAvailableModels", provider: spec.metadata.providerName, baseUrl, fallback: staticModelIds.length },
        asError(error)
      );
      return [...staticModelIds];
    }
  });
  const plugin = {
    metadata: spec.metadata,
    config: spec.config,
    validateApiKey,
    text: {
      ...textRest,
      createProvider: spec.provider,
      getAvailableModels: listModels,
      tools: {
        format,
        formatTools: deriveFormatTools(format, log),
        parseToolCalls: deriveParseToolCalls(format, log),
        ...deriveTextMarkerHooks(textMarkers, log),
        ...defined(toolOverrides)
      }
    }
  };
  if (spec.icon !== void 0) plugin.icon = spec.icon;
  if (spec.dispose !== void 0) plugin.dispose = spec.dispose;
  if (spec.image !== void 0) plugin.image = spec.image;
  if (spec.embedding !== void 0) plugin.embedding = spec.embedding;
  return plugin;
}

// packages/plugin-sdk/src/runtime/providers/system-messages.ts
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

// packages/plugin-sdk/src/runtime/system-prompts/builder.ts
function createSystemPromptPlugin(options) {
  const { metadata, prompts, initialize, dispose } = options;
  if (prompts.length === 0) {
    throw new Error("At least one system prompt is required");
  }
  const names = /* @__PURE__ */ new Set();
  for (const prompt of prompts) {
    if (!prompt.name || prompt.name.trim() === "") {
      throw new Error("Prompt name is required");
    }
    if (!prompt.content || prompt.content.trim() === "") {
      throw new Error(`Prompt "${prompt.name}" requires content`);
    }
    if (!prompt.modelHint || prompt.modelHint.trim() === "") {
      throw new Error(`Prompt "${prompt.name}" requires a modelHint`);
    }
    if (!prompt.category || prompt.category.trim() === "") {
      throw new Error(`Prompt "${prompt.name}" requires a category`);
    }
    if (names.has(prompt.name)) {
      throw new Error(`Duplicate prompt name: "${prompt.name}"`);
    }
    names.add(prompt.name);
  }
  const plugin = {
    metadata,
    prompts
  };
  if (initialize) {
    plugin.initialize = async () => {
      await initialize();
    };
  }
  if (dispose) {
    plugin.dispose = dispose;
  }
  return plugin;
}
function validateSystemPromptPlugin(plugin) {
  if (!plugin.metadata) {
    throw new Error("Plugin metadata is required");
  }
  if (!plugin.metadata.pluginId || plugin.metadata.pluginId.trim() === "") {
    throw new Error("Plugin metadata.pluginId is required");
  }
  if (!/^[a-z0-9-]+$/.test(plugin.metadata.pluginId)) {
    throw new Error("Plugin pluginId must be lowercase alphanumeric with hyphens only");
  }
  if (!plugin.metadata.displayName || plugin.metadata.displayName.trim() === "") {
    throw new Error("Plugin metadata.displayName is required");
  }
  if (!plugin.prompts || !Array.isArray(plugin.prompts) || plugin.prompts.length === 0) {
    throw new Error("Plugin must have at least one prompt");
  }
  const names = /* @__PURE__ */ new Set();
  for (const prompt of plugin.prompts) {
    if (!prompt.name || prompt.name.trim() === "") {
      throw new Error("Prompt name is required");
    }
    if (!prompt.content || prompt.content.trim() === "") {
      throw new Error(`Prompt "${prompt.name}" requires content`);
    }
    if (!prompt.modelHint || prompt.modelHint.trim() === "") {
      throw new Error(`Prompt "${prompt.name}" requires a modelHint`);
    }
    if (!prompt.category || prompt.category.trim() === "") {
      throw new Error(`Prompt "${prompt.name}" requires a category`);
    }
    if (names.has(prompt.name)) {
      throw new Error(`Duplicate prompt name: "${prompt.name}"`);
    }
    names.add(prompt.name);
  }
  return true;
}

// packages/plugin-sdk/src/runtime/search/define-search-provider.ts
function formatPublishedDate(publishedDate) {
  const text = publishedDate?.trim();
  if (!text) return null;
  const published = new Date(text);
  return Number.isNaN(published.getTime()) ? text : published.toLocaleDateString();
}
function formatSearchResults(results) {
  if (results.length === 0) {
    return "No search results found.";
  }
  const formatted = results.map((result, index) => {
    const date = formatPublishedDate(result.publishedDate);
    const dateStr = date === null ? "" : ` (Published: ${date})`;
    return `[Result ${index + 1}]${dateStr}
Title: ${result.title}
URL: ${result.url}
Summary: ${result.snippet}`;
  });
  return `Found ${results.length} search results:

${formatted.join("\n\n")}`;
}
function messageOf(error) {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null) {
    const message = error.message;
    if (typeof message === "string") return message;
  }
  return void 0;
}
function toFetchInit(request, signal) {
  const headers = { ...request.headers };
  if (!Object.keys(headers).some((name) => name.toLowerCase() === "user-agent")) {
    headers["User-Agent"] = getQuilltapUserAgent();
  }
  const init = { method: request.method, headers, signal };
  if (request.body !== void 0) init.body = request.body;
  return init;
}
function defineSearchProvider(spec) {
  const log = () => createPluginLogger(spec.pluginName);
  const failure2 = (query, error) => ({
    success: false,
    error,
    totalFound: 0,
    query
  });
  const plugin = {
    metadata: spec.metadata,
    config: spec.config,
    async executeSearch(query, maxResults, apiKey, baseUrl) {
      log().debug("Web search requested", {
        provider: spec.metadata.providerName,
        queryLength: query.length,
        maxResults,
        hasBaseUrl: baseUrl !== void 0
      });
      try {
        const request = spec.request(query, maxResults, apiKey, baseUrl);
        const response = await fetch(request.url, toFetchInit(request, callSignal("search")));
        if (!response.ok) {
          const errorText = await response.text();
          const message = spec.errorMessage?.(response.status, errorText) ?? spec.statusMessages[response.status] ?? `${spec.apiName} error: ${response.status} ${response.statusText} - ${errorText}`;
          log().debug("Web search refused", { provider: spec.metadata.providerName, status: response.status });
          return failure2(query, message);
        }
        const results = spec.parse(await response.json(), maxResults);
        log().debug("Web search answered", { provider: spec.metadata.providerName, results: results.length });
        return { success: true, results, totalFound: results.length, query };
      } catch (error) {
        const message = messageOf(error) ?? `Unknown error during ${spec.apiName} search`;
        log().debug("Web search failed", { provider: spec.metadata.providerName, error: message });
        return failure2(query, message);
      }
    },
    formatResults: formatSearchResults,
    async validateApiKey(apiKey, baseUrl) {
      try {
        const request = spec.request("test", 1, apiKey, baseUrl);
        const response = await fetch(request.url, toFetchInit(request, callSignal("keyCheck")));
        log().debug("Search API key checked", { provider: spec.metadata.providerName, status: response.status });
        return response.ok;
      } catch (error) {
        log().debug("Search API key check failed", {
          provider: spec.metadata.providerName,
          error: messageOf(error) ?? String(error)
        });
        return false;
      }
    }
  };
  if (spec.icon !== void 0) plugin.icon = spec.icon;
  return plugin;
}

// packages/plugin-sdk/src/runtime/host-rewrite.ts
var import_node_fs = require("node:fs");
var LOCALHOST_HOSTS = /* @__PURE__ */ new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
  "::1"
]);
var cachedGatewayHost;
var rewriteLogger = createPluginLogger("host-rewrite");
function isDockerEnvironment() {
  if (process.env.DOCKER_CONTAINER === "true") {
    return true;
  }
  try {
    return (0, import_node_fs.existsSync)("/.dockerenv");
  } catch {
    return false;
  }
}
function isVMEnvironment() {
  return isDockerEnvironment() || !!process.env.QUILLTAP_HOST_IP;
}
function resolveHostGateway() {
  if (cachedGatewayHost !== void 0) {
    return cachedGatewayHost;
  }
  const envIP = process.env.QUILLTAP_HOST_IP;
  if (envIP) {
    rewriteLogger.info("Host gateway from QUILLTAP_HOST_IP", { host: envIP });
    cachedGatewayHost = envIP;
    return cachedGatewayHost;
  }
  if (isDockerEnvironment()) {
    rewriteLogger.info("Docker environment detected — using host.docker.internal as gateway hostname");
    cachedGatewayHost = "host.docker.internal";
    return cachedGatewayHost;
  }
  rewriteLogger.warn("Could not resolve host gateway — localhost URLs will not be rewritten");
  cachedGatewayHost = null;
  return cachedGatewayHost;
}
function rewriteLocalhostUrl(url) {
  if (!isVMEnvironment()) {
    return url;
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (!LOCALHOST_HOSTS.has(parsed.hostname)) {
    return url;
  }
  const gatewayHost = resolveHostGateway();
  if (!gatewayHost) {
    return url;
  }
  parsed.hostname = gatewayHost;
  const rewritten = parsed.toString();
  rewriteLogger.debug("Rewrote localhost URL", {
    original: url,
    rewritten,
    gatewayHost
  });
  return rewritten;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  CALL_BUDGETS_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  ModerationRejectionError,
  SDK_RUNTIME_MARKER,
  SSE_INCOMPLETE_EVENT,
  applyDescriptionLimit,
  applyProfileParameters,
  assertFiniteEmbedding,
  buildRequestAbortSignal,
  buildSdkClientOptions,
  buildSdkRequestOptions,
  callBudgetMs,
  callSignal,
  collapseLeadingSystemMessages,
  convertFromAnthropicFormat,
  convertFromGoogleFormat,
  convertTextToolToRequest,
  convertToAnthropicFormat,
  convertToGoogleFormat,
  convertToolTo,
  convertToolsTo,
  createConsoleLogger,
  createNoopLogger,
  createOpenAIStyleEmbeddingProvider,
  createPluginLogger,
  createSystemPromptPlugin,
  decodeBase64Text,
  defineProvider,
  defineSearchProvider,
  detectToolCallFormat,
  downloadImage,
  errorCodeForStatus,
  formatSearchResults,
  getLogLevelFromEnv,
  getQuilltapUserAgent,
  getQuilltapVersion,
  hasAnyXMLToolMarkers,
  hasCoreLogger,
  hasFunctionCallMarkers,
  hasFunctionCallsMarkers,
  hasInvokeMarkers,
  hasToolCallMarkers,
  hasToolCalls,
  hasToolUseMarkers,
  hostFetch,
  isReservedToolName,
  isVMEnvironment,
  normalizeCacheUsage,
  normalizeToolName,
  openWithFirstByteTimeout,
  parseAllXMLAsToolCalls,
  parseAllXMLFormats,
  parseAnthropicToolCalls,
  parseFunctionCallFormat,
  parseFunctionCallsFormat,
  parseGoogleToolCalls,
  parseInvokeFormat,
  parseOpenAIToolCalls,
  parseToolCallFormat,
  parseToolCalls,
  parseToolUseFormat,
  pluginError,
  readServerSentEvents,
  resolveHostGateway,
  resolveProfileTimeoutMs,
  resolveRequestTimeoutMs,
  retryAfterMsFrom,
  rewriteLocalhostUrl,
  sdkCallOptions,
  stripAllXMLToolMarkers,
  stripFunctionCallMarkers,
  stripFunctionCallsMarkers,
  stripInvokeMarkers,
  stripToolCallMarkers,
  stripToolUseMarkers,
  toModerationRejection,
  validateSystemPromptPlugin
});
