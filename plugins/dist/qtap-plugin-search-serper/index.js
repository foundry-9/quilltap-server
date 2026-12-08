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
var import_runtime = require("@quilltap/plugin-sdk/runtime");
var SERPER_API_URL = "https://google.serper.dev/search";
var INVALID_KEY = "Invalid Serper API key. Please check your API key in Settings > API Keys.";
var plugin = (0, import_runtime.defineSearchProvider)({
  pluginName: "qtap-plugin-search-serper",
  apiName: "Serper API",
  metadata: {
    providerName: "SERPER",
    displayName: "Serper Web Search",
    description: "Google search results via the Serper.dev API",
    abbreviation: "SRP"
  },
  config: {
    requiresApiKey: true,
    apiKeyLabel: "Serper API Key",
    requiresBaseUrl: false
  },
  request: (query, maxResults, apiKey) => ({
    url: SERPER_API_URL,
    method: "POST",
    headers: {
      "X-API-KEY": apiKey,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ q: query, num: maxResults })
  }),
  parse: (json, maxResults) => {
    const data = json;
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
    return results;
  },
  statusMessages: {
    401: INVALID_KEY,
    403: INVALID_KEY,
    429: "Serper API rate limit exceeded. Please try again later or upgrade your plan at serper.dev."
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
