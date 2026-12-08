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
var import_runtime = require("@quilltap/plugin-sdk/runtime");
var BRAVE_API_URL = "https://api.search.brave.com/res/v1/web/search";
var BRAVE_MAX_COUNT = 20;
var INVALID_KEY = "Invalid Brave Search API key. Please check your API key in Settings > API Keys.";
var NO_PLAN = "No Brave Search API plan was found for this API key. Please subscribe to a Search plan at brave.com/search/api.";
var QUOTA_EXCEEDED = "Brave Search API quota exceeded for this billing period. Please check your plan and usage limits at brave.com/search/api.";
var RATE_LIMITED = "Brave Search API rate limit exceeded. Please try again later.";
function buildSearchUrl(query, count) {
  const params = new URLSearchParams({
    q: query,
    count: String(Math.min(Math.max(Math.trunc(count) || 1, 1), BRAVE_MAX_COUNT)),
    text_decorations: "false",
    result_filter: "web"
  });
  return `${BRAVE_API_URL}?${params.toString()}`;
}
function parseErrorCode(errorText) {
  try {
    const body = JSON.parse(errorText);
    return typeof body.error?.code === "string" ? body.error.code : void 0;
  } catch {
    return void 0;
  }
}
var plugin = (0, import_runtime.defineSearchProvider)({
  pluginName: "qtap-plugin-search-brave",
  apiName: "Brave Search API",
  metadata: {
    providerName: "BRAVE",
    displayName: "Brave Web Search",
    description: "Web search results via the Brave Search API",
    abbreviation: "BRV"
  },
  config: {
    requiresApiKey: true,
    apiKeyLabel: "Brave Search API Key",
    requiresBaseUrl: false
  },
  request: (query, maxResults, apiKey) => ({
    url: buildSearchUrl(query, maxResults),
    method: "GET",
    headers: {
      "X-Subscription-Token": apiKey,
      Accept: "application/json"
    }
  }),
  parse: (json, maxResults) => (json.web?.results ?? []).slice(0, maxResults).map((result) => ({
    title: result.title,
    url: result.url,
    snippet: result.description ?? "",
    publishedDate: result.page_age
  })),
  // Brave answers a bad key with 422 SUBSCRIPTION_TOKEN_INVALID, and tells a
  // missing plan, a spent quota and a rate limit apart only by the body's code.
  errorMessage: (status, bodyText) => {
    const errorCode = parseErrorCode(bodyText);
    if (status === 401 || status === 403 || errorCode === "SUBSCRIPTION_TOKEN_INVALID") return INVALID_KEY;
    if (errorCode === "SUBSCRIPTION_NOT_FOUND") return NO_PLAN;
    if (status === 429) return errorCode === "QUOTA_LIMITED" ? QUOTA_EXCEEDED : RATE_LIMITED;
    return void 0;
  },
  statusMessages: {
    401: INVALID_KEY,
    403: INVALID_KEY,
    429: RATE_LIMITED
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
});
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  plugin
});
