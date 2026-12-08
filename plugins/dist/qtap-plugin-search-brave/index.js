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

// plugins/dist/qtap-plugin-search-brave/index.ts
var qtap_plugin_search_brave_exports = {};
__export(qtap_plugin_search_brave_exports, {
  plugin: () => plugin
});
module.exports = __toCommonJS(qtap_plugin_search_brave_exports);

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

// packages/plugin-utils/src/host-rewrite.ts
var rewriteLogger = createPluginLogger("host-rewrite");

// packages/plugin-utils/src/version.ts
function getQuilltapVersion() {
  return readHostServices().appVersion ?? "unknown";
}
function getQuilltapUserAgent() {
  return `Quilltap/${getQuilltapVersion()}`;
}

// plugins/dist/qtap-plugin-search-brave/index.ts
var BRAVE_API_URL = "https://api.search.brave.com/res/v1/web/search";
var BRAVE_MAX_COUNT = 20;
function buildSearchUrl(query, count) {
  const params = new URLSearchParams({
    q: query,
    count: String(Math.min(Math.max(Math.trunc(count) || 1, 1), BRAVE_MAX_COUNT)),
    text_decorations: "false",
    result_filter: "web"
  });
  return `${BRAVE_API_URL}?${params.toString()}`;
}
function buildHeaders(apiKey) {
  return {
    "X-Subscription-Token": apiKey,
    Accept: "application/json",
    "User-Agent": getQuilltapUserAgent()
  };
}
function parseErrorCode(errorText) {
  try {
    const body = JSON.parse(errorText);
    return typeof body.error?.code === "string" ? body.error.code : void 0;
  } catch {
    return void 0;
  }
}
var plugin = {
  metadata: {
    providerName: "BRAVE",
    displayName: "Brave Web Search",
    description: "Web search results via the Brave Search API",
    abbreviation: "BRV",
    colors: {
      bg: "bg-sky-100",
      text: "text-sky-800",
      icon: "text-sky-600"
    }
  },
  config: {
    requiresApiKey: true,
    apiKeyLabel: "Brave Search API Key",
    requiresBaseUrl: false
  },
  /**
   * Execute a web search using the Brave Search API
   */
  async executeSearch(query, maxResults, apiKey, _baseUrl) {
    try {
      const response = await fetch(buildSearchUrl(query, maxResults), {
        method: "GET",
        headers: buildHeaders(apiKey),
        signal: buildRequestAbortSignal({})
      });
      if (!response.ok) {
        const errorText = await response.text();
        const errorCode = parseErrorCode(errorText);
        if (response.status === 401 || response.status === 403 || errorCode === "SUBSCRIPTION_TOKEN_INVALID") {
          return {
            success: false,
            error: "Invalid Brave Search API key. Please check your API key in Settings > API Keys.",
            totalFound: 0,
            query
          };
        }
        if (errorCode === "SUBSCRIPTION_NOT_FOUND") {
          return {
            success: false,
            error: "No Brave Search API plan was found for this API key. Please subscribe to a Search plan at brave.com/search/api.",
            totalFound: 0,
            query
          };
        }
        if (response.status === 429) {
          return {
            success: false,
            error: errorCode === "QUOTA_LIMITED" ? "Brave Search API quota exceeded for this billing period. Please check your plan and usage limits at brave.com/search/api." : "Brave Search API rate limit exceeded. Please try again later.",
            totalFound: 0,
            query
          };
        }
        return {
          success: false,
          error: `Brave Search API error: ${response.status} ${response.statusText} - ${errorText}`,
          totalFound: 0,
          query
        };
      }
      const data = await response.json();
      const results = (data.web?.results ?? []).slice(0, maxResults).map((result) => ({
        title: result.title,
        url: result.url,
        snippet: result.description ?? "",
        publishedDate: result.page_age
      }));
      return {
        success: true,
        results,
        totalFound: results.length,
        query
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error during Brave web search",
        totalFound: 0,
        query
      };
    }
  },
  /**
   * Format search results for LLM context
   */
  formatResults(results) {
    if (results.length === 0) {
      return "No search results found.";
    }
    const formatted = results.map((result, index) => {
      const published = result.publishedDate ? new Date(result.publishedDate) : null;
      const dateStr = published && !Number.isNaN(published.getTime()) ? ` (Published: ${published.toLocaleDateString()})` : "";
      return `[Result ${index + 1}]${dateStr}
Title: ${result.title}
URL: ${result.url}
Summary: ${result.snippet}`;
    });
    return `Found ${results.length} search results:

${formatted.join("\n\n")}`;
  },
  /**
   * Validate a Brave Search API key by making a minimal search request
   */
  async validateApiKey(apiKey, _baseUrl) {
    try {
      const response = await fetch(buildSearchUrl("test", 1), {
        method: "GET",
        headers: buildHeaders(apiKey),
        signal: buildRequestAbortSignal({})
      });
      return response.ok;
    } catch {
      return false;
    }
  },
  icon: {
    viewBox: "0 0 24 24",
    paths: [
      {
        d: "M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z",
        fill: "currentColor"
      }
    ]
  }
};
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  plugin
});
