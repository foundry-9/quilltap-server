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

// plugins/dist/qtap-plugin-search-serper/index.ts
var qtap_plugin_search_serper_exports = {};
__export(qtap_plugin_search_serper_exports, {
  plugin: () => plugin
});
module.exports = __toCommonJS(qtap_plugin_search_serper_exports);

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

// plugins/dist/qtap-plugin-search-serper/index.ts
var SERPER_API_URL = "https://google.serper.dev/search";
function formatPublishedDate(publishedDate) {
  const published = new Date(publishedDate);
  return Number.isNaN(published.getTime()) ? publishedDate : published.toLocaleDateString();
}
var plugin = {
  metadata: {
    providerName: "SERPER",
    displayName: "Serper Web Search",
    description: "Google search results via the Serper.dev API",
    abbreviation: "SRP",
    colors: {
      bg: "bg-orange-100",
      text: "text-orange-800",
      icon: "text-orange-600"
    }
  },
  config: {
    requiresApiKey: true,
    apiKeyLabel: "Serper API Key",
    requiresBaseUrl: false
  },
  /**
   * Execute a web search using the Serper.dev API
   */
  async executeSearch(query, maxResults, apiKey, _baseUrl) {
    try {
      const response = await fetch(SERPER_API_URL, {
        method: "POST",
        headers: {
          "X-API-KEY": apiKey,
          "Content-Type": "application/json",
          "User-Agent": getQuilltapUserAgent()
        },
        body: JSON.stringify({
          q: query,
          num: maxResults
        }),
        signal: buildRequestAbortSignal({})
      });
      if (!response.ok) {
        const errorText = await response.text();
        if (response.status === 401 || response.status === 403) {
          return {
            success: false,
            error: "Invalid Serper API key. Please check your API key in Settings > API Keys.",
            totalFound: 0,
            query
          };
        }
        if (response.status === 429) {
          return {
            success: false,
            error: "Serper API rate limit exceeded. Please try again later or upgrade your plan at serper.dev.",
            totalFound: 0,
            query
          };
        }
        return {
          success: false,
          error: `Serper API error: ${response.status} ${response.statusText} - ${errorText}`,
          totalFound: 0,
          query
        };
      }
      const data = await response.json();
      const results = (data.organic ?? []).map((result) => ({
        title: result.title,
        url: result.link,
        snippet: result.snippet,
        publishedDate: result.date
      }));
      const kg = data.knowledgeGraph;
      if (kg?.description && results.length < maxResults) {
        results.unshift({
          title: kg.title ?? "Knowledge Graph",
          url: kg.source?.link ?? "",
          snippet: kg.description
        });
      }
      return {
        success: true,
        results,
        totalFound: results.length,
        query
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error during Serper web search",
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
      const dateStr = result.publishedDate ? ` (Published: ${formatPublishedDate(result.publishedDate)})` : "";
      return `[Result ${index + 1}]${dateStr}
Title: ${result.title}
URL: ${result.url}
Summary: ${result.snippet}`;
    });
    return `Found ${results.length} search results:

${formatted.join("\n\n")}`;
  },
  /**
   * Validate a Serper API key by making a minimal search request
   */
  async validateApiKey(apiKey, _baseUrl) {
    try {
      const response = await fetch(SERPER_API_URL, {
        method: "POST",
        headers: {
          "X-API-KEY": apiKey,
          "Content-Type": "application/json",
          "User-Agent": getQuilltapUserAgent()
        },
        body: JSON.stringify({
          q: "test",
          num: 1
        }),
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
