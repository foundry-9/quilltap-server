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

// plugins/dist/qtap-plugin-deepseek/index.ts
var qtap_plugin_deepseek_exports = {};
__export(qtap_plugin_deepseek_exports, {
  default: () => qtap_plugin_deepseek_default,
  plugin: () => plugin
});
module.exports = __toCommonJS(qtap_plugin_deepseek_exports);
var import_runtime = require("@quilltap/plugin-sdk/runtime");

// plugins/dist/qtap-plugin-deepseek/provider.ts
var import_openai_compatible = require("@quilltap/plugin-sdk/openai-compatible");

// plugins/dist/qtap-plugin-deepseek/models.ts
var STATIC_MODELS = [
  {
    id: "deepseek-v4-flash",
    name: "DeepSeek V4 Flash",
    contextWindow: 1048576,
    maxOutputTokens: 393216,
    supportsImages: false,
    supportsTools: true,
    supportsThinking: true,
    thinksByDefault: true
  },
  {
    id: "deepseek-v4-pro",
    name: "DeepSeek V4 Pro",
    contextWindow: 1048576,
    maxOutputTokens: 393216,
    supportsImages: false,
    supportsTools: true,
    supportsThinking: true,
    thinksByDefault: true
  }
];
var STATIC_MODEL_IDS = STATIC_MODELS.map((m) => m.id);

// plugins/dist/qtap-plugin-deepseek/provider.ts
var DEEPSEEK_BASE_URL = "https://api.deepseek.com";
var DEEPSEEK_PROFILE_PARAM_ALLOWLIST = [
  "frequency_penalty",
  "presence_penalty",
  "logprobs",
  "top_logprobs",
  "thinking",
  "reasoning_effort"
];
function willRunThinkingTurn(body) {
  const thinking = body.thinking;
  if (typeof thinking === "object" && thinking !== null) {
    const type = thinking.type;
    if (type === "enabled") return true;
    if (type === "disabled") return false;
  }
  const model = typeof body.model === "string" ? body.model : void 0;
  if (!model) return false;
  return STATIC_MODELS.find((m) => m.id === model)?.thinksByDefault === true;
}
function stripThinkingIncompatibleParams(body) {
  if (!willRunThinkingTurn(body)) return;
  delete body.temperature;
  delete body.top_p;
  delete body.frequency_penalty;
  delete body.presence_penalty;
}
var DeepSeekProvider = class extends import_openai_compatible.OpenAICompatibleProvider {
  constructor(config2) {
    super({
      baseUrl: config2?.baseUrl ?? DEEPSEEK_BASE_URL,
      providerName: config2?.providerName ?? "DeepSeek",
      requireApiKey: config2?.requireApiKey ?? true,
      attachmentErrorMessage: config2?.attachmentErrorMessage ?? "DeepSeek models do not accept file attachments. Send text-only messages."
    });
    /** DeepSeek streams its thinking as `reasoning_content`. */
    this.reasoningFields = ["reasoning_content"];
    /**
     * The final stream chunk always carries usage, the raw usage and a raw
     * response with the finish reason, as this plugin's own loop did.
     */
    this.completeFinalChunk = true;
    /**
     * The base class copies these off `params.profileParameters` (allow-listed;
     * undefined, null and the empty string omit the key).
     */
    this.profileParamAllowlist = DEEPSEEK_PROFILE_PARAM_ALLOWLIST;
  }
  /**
   * DeepSeek thinking-mode rule: when the assistant turn carries tool calls,
   * `reasoning_content` from the original response MUST be sent back on this
   * turn or the next request 400s. See
   * https://api-docs.deepseek.com/guides/thinking_mode#tool-calls
   */
  assistantWireMessage(msg, wire) {
    return msg.reasoningContent ? { ...wire, reasoning_content: msg.reasoningContent } : wire;
  }
  normalizeProfileParam(key, value) {
    if (key === "thinking" && typeof value === "string") {
      return { type: value };
    }
    return value;
  }
  /**
   * DeepSeek's prompt-cache hits (`prompt_cache_hit_tokens`; its
   * `prompt_tokens` = cache hit + cache miss). Kept as DeepSeek reports them
   * on the LLM log through `rawProviderUsage`.
   */
  cacheReadsFrom(usage) {
    const hit = usage.prompt_cache_hit_tokens;
    return typeof hit === "number" ? hit : 0;
  }
  /**
   * The request body, streaming or not. DeepSeek takes no attachments: they
   * are left out and reported as refused in the attachment results.
   */
  buildRequestBody(params, stream) {
    const body = {
      model: params.model,
      messages: this.wireMessages(params.messages, { sent: [], failed: [] }),
      temperature: params.temperature ?? 0.7,
      max_tokens: params.maxTokens ?? 4096,
      top_p: params.topP ?? 1,
      stream
    };
    if (stream) body.stream_options = { include_usage: true };
    if (params.stop) body.stop = params.stop;
    if (params.tools && params.tools.length > 0) {
      body.tools = params.tools;
      if (params.toolChoice) body.tool_choice = params.toolChoice;
    }
    this.applyResponseFormat(body, params);
    if (typeof params.cacheKey === "string" && params.cacheKey.length > 0) {
      body.user_id = params.cacheKey;
    }
    this.applyProfileParams(body, params);
    stripThinkingIncompatibleParams(body);
    this.logger.debug("DeepSeek request body built", {
      context: "DeepSeekProvider.buildRequestBody",
      model: params.model,
      stream,
      thinking: willRunThinkingTurn(body)
    });
    return body;
  }
};

// plugins/dist/qtap-plugin-deepseek/index.ts
var metadata = {
  providerName: "DEEPSEEK",
  displayName: "DeepSeek",
  description: "DeepSeek V4 chat and reasoning models",
  abbreviation: "DSK"
};
var config = {
  requiresApiKey: true,
  requiresBaseUrl: false,
  apiKeyLabel: "DeepSeek API Key"
};
var capabilities = {
  webSearch: false,
  toolUse: true
};
var attachmentSupport = {
  supportsAttachments: false,
  supportedMimeTypes: [],
  description: "DeepSeek models do not accept file attachments"
};
var messageFormat = {
  supportsNameField: true,
  supportedRoles: ["user", "assistant"],
  maxNameLength: 64
};
var cheapModels = {
  defaultModel: "deepseek-v4-flash",
  recommendedModels: ["deepseek-v4-flash"]
};
var optionsSchema = {
  groups: [
    {
      title: "DeepSeek Options",
      helpText: 'The V4 models reason before answering by default, so "(model default)" means thinking is ON \u2014 set Disabled to turn it off. While thinking, temperature, top_p, and frequency / presence penalties are ignored, and Quilltap anchors multi-character turns in prose rather than with a [Name] prefill, which DeepSeek rejects mid-thinking.',
      fields: [
        {
          key: "thinking",
          label: "Thinking Mode",
          type: "enum",
          default: "",
          enumValues: [
            { value: "", label: "(model default)" },
            { value: "enabled", label: "Enabled" },
            { value: "disabled", label: "Disabled" }
          ]
        },
        {
          key: "reasoning_effort",
          label: "Reasoning Effort",
          type: "enum",
          default: "",
          helpText: "DeepSeek's reasoning scale. low/medium fold to high; xhigh folds to max.",
          enumValues: [
            { value: "", label: "(model default)" },
            { value: "high", label: "High" },
            { value: "max", label: "Max" }
          ]
        }
      ]
    }
  ]
};
var plugin = (0, import_runtime.defineProvider)({
  pluginName: "qtap-plugin-deepseek",
  metadata,
  config,
  icon: {
    viewBox: "0 0 24 24",
    paths: [
      // Stylized whale silhouette, nodding at DeepSeek's mascot
      {
        d: "M3 13c0-3.5 3-6 7-6 2 0 3.5.6 5 1.6 1-.6 2.2-1 3-.6.6.3.9.9.9 1.5 0 .5-.2 1-.6 1.5 1.1 1 1.7 2.3 1.7 3.5 0 3-2.7 5.5-6 5.5H8c-2.8 0-5-2-5-4.5zm13-3.2a1 1 0 100 2 1 1 0 000-2z",
        fill: "currentColor"
      }
    ]
  },
  provider: () => new DeepSeekProvider(),
  /**
   * Added to the live /models list so the chat picker keeps working if
   * DeepSeek omits a flagship name, and answered alone if listing fails.
   */
  staticModelIds: STATIC_MODEL_IDS,
  text: {
    capabilities,
    attachmentSupport,
    messageFormat,
    charsPerToken: 3.5,
    cheapModels,
    defaultContextWindow: 131072,
    /**
     * Connection-profile options schema rendered by the host's profile editor.
     */
    getProviderOptionsSchema: () => optionsSchema,
    /**
     * Which profile option decides whether a turn will be a thinking turn.
     * The host needs the answer to pick the multi-character turn anchor:
     * DeepSeek's thinking mode reads a trailing assistant `[Name]` prefill as a
     * turn to continue and 400s demanding the `reasoning_content` that produced
     * it, which a synthetic prefill has none of (bug 85). `(model default)` —
     * the empty string — leaves the answer to the model's `thinksByDefault`
     * flag, and both V4 models reason unasked.
     */
    thinkingTurnRule: {
      optionKey: "thinking",
      enabledValues: ["enabled"],
      disabledValues: ["disabled"]
    },
    getModelInfo: () => STATIC_MODELS,
    // DeepSeek's API is OpenAI-compatible, so tools are passed through verbatim.
    tools: { format: "openai" }
  }
});
var qtap_plugin_deepseek_default = plugin;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  plugin
});
