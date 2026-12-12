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

// plugins/dist/qtap-plugin-openai-compatible/index.ts
var qtap_plugin_openai_compatible_exports = {};
__export(qtap_plugin_openai_compatible_exports, {
  default: () => qtap_plugin_openai_compatible_default,
  plugin: () => plugin
});
module.exports = __toCommonJS(qtap_plugin_openai_compatible_exports);
var import_runtime = require("@quilltap/plugin-sdk/runtime");

// plugins/dist/qtap-plugin-openai-compatible/provider.ts
var import_openai_compatible = require("@quilltap/plugin-sdk/openai-compatible");
var import_openai_compatible2 = require("@quilltap/plugin-sdk/openai-compatible");
var OPENAI_COMPATIBLE_PROFILE_PARAM_ALLOWLIST = [
  "chat_template_kwargs",
  "reasoning_effort",
  "top_k",
  "min_p",
  "repeat_penalty",
  "presence_penalty",
  "frequency_penalty",
  "seed",
  "cache_prompt"
];
var NUMERIC_PARAMS = /* @__PURE__ */ new Set([
  "top_k",
  "min_p",
  "repeat_penalty",
  "presence_penalty",
  "frequency_penalty",
  "seed"
]);
var OpenAICompatibleEndpointProvider = class extends import_openai_compatible.OpenAICompatibleProvider {
  constructor() {
    super(...arguments);
    this.profileParamAllowlist = OPENAI_COMPATIBLE_PROFILE_PARAM_ALLOWLIST;
    /**
     * LOAD-BEARING: this endpoint kind is a *local runtime* as often as not, and
     * a local runtime applies the model's own chat template. The Qwen family —
     * plus several Llama- and Gemma-derived templates — `raise_exception` on any
     * system message after index 0, and Quilltap's context builder deliberately
     * emits up to three leading system blocks so its cache breakpoints survive.
     * The result was that the opening greeting worked and every turn after it
     * died with a 500 (Bug 82). Folding the run is a request-shape concern that
     * belongs to whoever knows the endpoint, which is here.
     *
     * The hosted subclass of this base class (DeepSeek) leaves the default
     * `true` alone and is byte-identical on the wire.
     */
    this.acceptsRepeatedSystemMessages = false;
  }
  normalizeProfileParam(key, value, _params, body) {
    if (key === "reasoning_effort") {
      const existing = body.chat_template_kwargs;
      body.chat_template_kwargs = {
        ...typeof existing === "object" && existing !== null ? existing : {},
        reasoning_effort: value
      };
      return void 0;
    }
    if (key === "chat_template_kwargs" && typeof value === "string") {
      try {
        const parsed = JSON.parse(value);
        return typeof parsed === "object" && parsed !== null ? parsed : void 0;
      } catch {
        return void 0;
      }
    }
    if (NUMERIC_PARAMS.has(key) && typeof value === "string") {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : void 0;
    }
    return value;
  }
};

// plugins/dist/qtap-plugin-openai-compatible/index.ts
var logger = (0, import_runtime.createPluginLogger)("qtap-plugin-openai-compatible");
var DEFAULT_BASE_URL = "http://localhost:8080/v1";
var metadata = {
  providerName: "OPENAI_COMPATIBLE",
  displayName: "OpenAI-Compatible",
  description: "OpenAI-compatible API provider for local and remote LLM services",
  abbreviation: "OAC"
};
var config = {
  requiresApiKey: false,
  acceptsApiKey: true,
  requiresBaseUrl: true,
  apiKeyLabel: "API Key (optional)",
  baseUrlLabel: "Base URL",
  baseUrlPlaceholder: DEFAULT_BASE_URL,
  baseUrlDefault: DEFAULT_BASE_URL
};
var capabilities = {
  webSearch: false,
  // Deliberately false: this provider points at an arbitrary user-supplied
  // endpoint, and assuming tool support would break every endpoint that lacks
  // it. The capability seeds a NEW profile's "Allow tool use" checkbox and
  // nothing more — a user whose endpoint does support tools (llama-server
  // --jinja, vLLM, LM Studio) can tick it, and the provider then sends `tools`
  // and parses `tool_calls` back. It is a default, not a ceiling.
  toolUse: false
};
var attachmentSupport = {
  supportsAttachments: false,
  supportedMimeTypes: [],
  description: "File attachments are not supported. Attachment support varies by implementation.",
  notes: "Some compatible implementations may support attachments; this is a conservative default."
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
      title: "Endpoint Options",
      helpText: "These are sent only when you fill them in. An endpoint that does not recognise a setting generally ignores it, so leave anything your server does not support blank.",
      fields: [
        {
          key: "reasoning_effort",
          label: "Reasoning Effort",
          type: "enum",
          default: "",
          enumValues: [
            { value: "", label: "Model default", description: "Send nothing; the model decides" },
            { value: "none", label: "None", description: "Answer without reasoning" },
            { value: "low", label: "Low" },
            { value: "medium", label: "Medium" },
            { value: "high", label: "High" },
            { value: "xhigh", label: "Extra high", description: "Longest reasoning, slowest replies" }
          ],
          helpText: "How long a reasoning model may think before answering. On a machine where every token costs wall-clock time this is the largest speed control you have. Only models whose chat template understands reasoning levels will act on it."
        },
        {
          key: "top_k",
          label: "Top K",
          type: "number",
          helpText: "Keep only the K most likely next tokens. Qwen3 and kin ask for 20. Leave blank for the model default."
        },
        {
          key: "min_p",
          label: "Min P",
          type: "number",
          helpText: "Drop tokens less likely than this fraction of the best one. Qwen3 and kin ask for 0. Leave blank for the model default."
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
          helpText: "Discourages tokens that have appeared at all. Some publishers recommend a value here for non-thinking mode (Qwen3.8 asks for 1.5)."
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
          helpText: "Fixes the sampler so the same prompt gives the same answer. Leave blank for a fresh roll each turn."
        },
        {
          key: "cache_prompt",
          label: "Reuse Cached Prompt",
          type: "boolean",
          helpText: "Let the server reuse the part of the prompt it has already processed. llama-server does this by default \u2014 this is an escape hatch for servers that do not, and you can leave it alone."
        }
      ]
    }
  ]
};
var plugin = (0, import_runtime.defineProvider)({
  pluginName: "qtap-plugin-openai-compatible",
  metadata,
  config,
  icon: {
    viewBox: "0 0 24 24",
    paths: [
      { d: "M8 2v6H6v3c0 2.2 1.8 4 4 4v5h4v-5c2.2 0 4-1.8 4-4V8h-2V2h-2v6h-4V2H8z", fill: "currentColor" }
    ]
  },
  provider: (baseUrl) => {
    if (!baseUrl) {
      logger.warn("No baseUrl provided for OpenAI-compatible provider, using default", {
        context: "plugin.createProvider",
        defaultUrl: DEFAULT_BASE_URL
      });
    }
    return new OpenAICompatibleEndpointProvider(baseUrl || DEFAULT_BASE_URL);
  },
  text: {
    capabilities,
    attachmentSupport,
    messageFormat,
    charsPerToken: 3.5,
    cheapModels,
    defaultContextWindow: 8192,
    // Conservative default for unknown implementations
    /**
     * Connection-profile options schema rendered by the host's profile editor.
     */
    getProviderOptionsSchema: () => optionsSchema,
    /**
     * Static model information: generic, for most compatible implementations.
     */
    getModelInfo: () => [
      {
        id: "default",
        name: "Default Model",
        contextWindow: 4096,
        maxOutputTokens: 2048,
        supportsImages: false,
        supportsTools: false
      }
    ],
    tools: { format: "openai" }
  }
});
var qtap_plugin_openai_compatible_default = plugin;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  plugin
});
