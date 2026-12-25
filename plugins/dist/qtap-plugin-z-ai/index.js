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

// plugins/dist/qtap-plugin-z-ai/index.ts
var qtap_plugin_z_ai_exports = {};
__export(qtap_plugin_z_ai_exports, {
  default: () => qtap_plugin_z_ai_default,
  plugin: () => plugin
});
module.exports = __toCommonJS(qtap_plugin_z_ai_exports);
var import_runtime3 = require("@quilltap/plugin-sdk/runtime");

// plugins/dist/qtap-plugin-z-ai/provider.ts
var import_runtime = require("@quilltap/plugin-sdk/runtime");
var import_openai_compatible = require("@quilltap/plugin-sdk/openai-compatible");

// plugins/dist/qtap-plugin-z-ai/models.ts
var IMAGE_GEN_MODEL_PATTERN = /^(cogview|glm-image)/i;
var STATIC_MODELS = [
  {
    id: "glm-4.6",
    name: "GLM-4.6",
    contextWindow: 2e5,
    maxOutputTokens: 128e3,
    supportsImages: false,
    supportsTools: true,
    thinksByDefault: true
  },
  {
    id: "glm-4.5",
    name: "GLM-4.5",
    contextWindow: 131072,
    maxOutputTokens: 98304,
    supportsImages: false,
    supportsTools: true,
    thinksByDefault: true
  },
  {
    id: "glm-4.5-x",
    name: "GLM-4.5-X",
    contextWindow: 131072,
    maxOutputTokens: 98304,
    supportsImages: false,
    supportsTools: true,
    thinksByDefault: true
  },
  {
    id: "glm-4.5-air",
    name: "GLM-4.5-Air",
    contextWindow: 131072,
    maxOutputTokens: 98304,
    supportsImages: false,
    supportsTools: true,
    thinksByDefault: true
  },
  {
    id: "glm-4.5-airx",
    name: "GLM-4.5-AirX",
    contextWindow: 131072,
    maxOutputTokens: 98304,
    supportsImages: false,
    supportsTools: true,
    thinksByDefault: true
  },
  {
    id: "glm-4.5-flash",
    name: "GLM-4.5-Flash",
    contextWindow: 131072,
    maxOutputTokens: 98304,
    supportsImages: false,
    supportsTools: true,
    thinksByDefault: true
  },
  {
    id: "glm-4-32b-0414-128k",
    name: "GLM-4-32B (128K)",
    contextWindow: 131072,
    maxOutputTokens: 16384,
    supportsImages: false,
    supportsTools: true
  },
  {
    id: "glm-4.6v",
    name: "GLM-4.6V (Vision)",
    contextWindow: 131072,
    maxOutputTokens: 32768,
    supportsImages: true,
    supportsTools: true
  },
  {
    id: "glm-4.6v-flashx",
    name: "GLM-4.6V-FlashX (Vision)",
    contextWindow: 131072,
    maxOutputTokens: 32768,
    supportsImages: true,
    supportsTools: true
  },
  {
    id: "glm-4.6v-flash",
    name: "GLM-4.6V-Flash (Vision)",
    contextWindow: 131072,
    maxOutputTokens: 32768,
    supportsImages: true,
    supportsTools: true
  },
  {
    id: "glm-5v-turbo",
    name: "GLM-5V-Turbo (Vision)",
    contextWindow: 2e5,
    maxOutputTokens: 128e3,
    supportsImages: true,
    supportsTools: true
  },
  {
    id: "glm-4.5v",
    name: "GLM-4.5V (Vision)",
    contextWindow: 65536,
    maxOutputTokens: 16384,
    supportsImages: true,
    supportsTools: true
  },
  {
    id: "cogview-4-250304",
    name: "CogView-4",
    contextWindow: 4096,
    maxOutputTokens: 1024,
    supportsImages: false,
    supportsTools: false
  },
  {
    id: "glm-image",
    name: "GLM-Image",
    contextWindow: 4096,
    maxOutputTokens: 1024,
    supportsImages: false,
    supportsTools: false
  }
];
var STATIC_CHAT_MODEL_IDS = STATIC_MODELS.map((m) => m.id).filter((id) => !IMAGE_GEN_MODEL_PATTERN.test(id));

// plugins/dist/qtap-plugin-z-ai/manifest.json
var manifest_default = {
  $schema: "../../../public/schemas/plugin-manifest.schema.json",
  name: "qtap-plugin-z-ai",
  title: "Z.AI (GLM)",
  description: "Z.AI GLM models and CogView image generation for Quilltap",
  version: "5.0.2",
  author: {
    name: "Foundry-9 LLC",
    email: "charles.sebold@foundry-9.com",
    url: "https://foundry-9.com"
  },
  license: "MIT",
  capabilities: [
    "LLM_PROVIDER",
    "IMAGE_PROVIDER"
  ],
  category: "PROVIDER",
  main: "index.js",
  enabledByDefault: true,
  status: "STABLE",
  keywords: [
    "quilltap",
    "plugin",
    "z.ai",
    "zai",
    "glm",
    "cogview",
    "llm",
    "chat",
    "image-generation"
  ],
  providerConfig: {
    providerName: "Z_AI",
    displayName: "Z.AI (GLM)",
    description: "Z.AI GLM models including GLM-4.6, GLM-4.5 series, vision models, and CogView image generation",
    abbreviation: "ZAI",
    requiresApiKey: true,
    requiresBaseUrl: false,
    maxOutputTokens: 131072,
    apiKeyLabel: "Z.AI API Key",
    capabilities: {
      chat: true,
      imageGeneration: true,
      embeddings: false,
      webSearch: true
    },
    attachmentSupport: {
      supported: true,
      mimeTypes: [
        "image/jpeg",
        "image/png",
        "image/gif",
        "image/webp"
      ],
      description: "Images only (JPEG, PNG, GIF, WebP) \u2014 vision-capable models required"
    }
  },
  permissions: {
    network: [
      "api.z.ai"
    ],
    userData: false,
    database: false
  },
  contract: 1,
  sdkVersion: "1.2.2"
};

// plugins/dist/qtap-plugin-z-ai/provider.ts
var logger = (0, import_runtime.createPluginLogger)("qtap-plugin-z-ai");
var MAX_OUTPUT_TOKENS = manifest_default.providerConfig.maxOutputTokens;
function clampMaxTokens(requested, model) {
  const wanted = requested ?? 4096;
  if (wanted <= MAX_OUTPUT_TOKENS) return wanted;
  logger.debug("Clamped max_tokens to the Z.AI ceiling", {
    context: "ZAIProvider.clampMaxTokens",
    model,
    requested: wanted,
    ceiling: MAX_OUTPUT_TOKENS
  });
  return MAX_OUTPUT_TOKENS;
}
var Z_AI_SUPPORTED_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp"
];
var Z_AI_PROFILE_PARAM_ALLOWLIST = ["thinking", "do_sample", "reasoning_effort"];
function supportsReasoningEffort(model) {
  const m = /^glm-(\d+)(?:\.(\d+))?/i.exec(model.trim().toLowerCase());
  if (!m) return false;
  if (/^glm-\d+v/i.test(model.trim())) return false;
  const major = Number(m[1]);
  const minor = m[2] !== void 0 ? Number(m[2]) : 0;
  if (major > 5) return true;
  if (major < 5) return false;
  return minor >= 2;
}
var ALWAYS_THINKING_MODEL_PATTERN = /^glm-5\.3-flash(?:-|$)/i;
function alwaysThinks(model) {
  return ALWAYS_THINKING_MODEL_PATTERN.test(model.trim());
}
function coerceAlwaysThinking(body, model) {
  if (!alwaysThinks(model)) return;
  const thinking = body.thinking;
  if (thinking?.type === "disabled") {
    delete body.thinking;
    logger.debug("Dropped thinking: disabled for a model that always thinks", {
      context: "ZAIProvider.coerceAlwaysThinking",
      model
    });
  }
  if (body.reasoning_effort === "minimal") {
    body.reasoning_effort = "low";
    logger.debug("Raised reasoning_effort minimal to low for a model that always thinks", {
      context: "ZAIProvider.coerceAlwaysThinking",
      model
    });
  }
}
function zaiUserId(cacheKey) {
  if (typeof cacheKey !== "string") return void 0;
  if (cacheKey.length < 6 || cacheKey.length > 128) return void 0;
  return cacheKey;
}
function webSearchTool() {
  return {
    type: "web_search",
    web_search: {
      enable: "True",
      search_engine: "search-prime",
      search_result: "True"
    }
  };
}
var ZAIProvider = class extends import_openai_compatible.OpenAICompatibleProvider {
  constructor() {
    super({
      baseUrl: "https://api.z.ai/api/paas/v4",
      providerName: "Z.AI",
      requireApiKey: true,
      attachmentErrorMessage: `Z.AI accepts image attachments only (${Z_AI_SUPPORTED_MIME_TYPES.join(", ")})`
    });
    this.supportsFileAttachments = true;
    this.supportedMimeTypes = Z_AI_SUPPORTED_MIME_TYPES;
    this.supportsWebSearch = true;
    /**
     * GLM reasoning streams as `reasoning_content` (the same field name as
     * DeepSeek) when thinking is on. The host treats it as DISPLAY-ONLY.
     */
    this.reasoningFields = ["reasoning_content"];
    /**
     * The final stream chunk always carries usage, the raw usage and a raw
     * response with the finish reason, as this plugin's own loop did.
     */
    this.completeFinalChunk = true;
    this.profileParamAllowlist = Z_AI_PROFILE_PARAM_ALLOWLIST;
  }
  normalizeProfileParam(key, value, params) {
    if (key === "reasoning_effort" && !supportsReasoningEffort(params.model)) {
      return void 0;
    }
    if (key === "thinking" && typeof value === "string") {
      return { type: value };
    }
    return value;
  }
  /**
   * GLM thinking-mode parity with DeepSeek: when an assistant turn carries
   * tool calls, echo the model's own current-turn `reasoning_content` back so
   * the continuation call keeps a coherent chain. Harmless when thinking is
   * off (the field is simply absent).
   */
  assistantWireMessage(msg, wire) {
    return msg.reasoningContent ? { ...wire, reasoning_content: msg.reasoningContent } : wire;
  }
  /**
   * A user message's content with any image attachments.
   *
   * The plugin deliberately does NOT keep its own list of which GLM models
   * read pictures. It kept one until 1.1.24, matching only ids with a `v`
   * immediately after the generation (`glm-4.6v`, `glm-5v`) — and `glm-5.3-flash`
   * reads images without one, so every attachment sent to it was dropped with
   * "does not support image input" while the host had already asserted the
   * opposite. That is bug 91's shape exactly, and the fix is bug 91's fix: one
   * question, one answer. The host has already made the call — a connection
   * profile only carries image attachments this far when its
   * `supportsImageUpload` flag is set, and when it isn't, the describe-fallback
   * has replaced the bytes with text long before the request is built. So an
   * attachment arriving here means the operator has asserted this model reads
   * images, and the plugin's job is to send it. The bytes win over a URL, and
   * only an absolute http(s) URL is sent (bug 174).
   */
  userWireContent(msg, results) {
    return this.imageContentParts(
      msg,
      results,
      this.supportedMimeTypes,
      (mimeType) => `Unsupported file type: ${mimeType}. Z.AI supports: ${this.supportedMimeTypes.join(", ")}`
    );
  }
  /** The request body, streaming or not, and what became of the attachments. */
  buildRequest(params, stream) {
    const attachmentResults = { sent: [], failed: [] };
    const body = {
      model: params.model,
      messages: this.wireMessages(params.messages, attachmentResults),
      temperature: params.temperature ?? 0.7,
      max_tokens: clampMaxTokens(params.maxTokens, params.model),
      top_p: params.topP ?? 1,
      stream
    };
    if (stream) body.stream_options = { include_usage: true };
    if (params.stop) {
      body.stop = params.stop;
    }
    const tools = [];
    if (params.webSearchEnabled) {
      tools.push(webSearchTool());
    }
    if (params.tools && params.tools.length > 0) {
      tools.push(...params.tools);
    }
    if (tools.length > 0) {
      body.tools = tools;
      if (params.toolChoice) body.tool_choice = params.toolChoice;
    }
    this.applyResponseFormat(body, params);
    const userId = zaiUserId(params.cacheKey);
    if (userId) body.user_id = userId;
    this.applyProfileParams(body, params);
    coerceAlwaysThinking(body, params.model);
    if (supportsReasoningEffort(params.model) && body.reasoning_effort === void 0) {
      const thinkingDisabled = body.thinking?.type === "disabled";
      if (!thinkingDisabled) {
        body.reasoning_effort = "high";
      }
    }
    logger.debug("Z.AI request body built", {
      context: "ZAIProvider.buildRequest",
      model: params.model,
      stream,
      webSearch: params.webSearchEnabled === true,
      reasoningEffort: body.reasoning_effort
    });
    return { body, attachmentResults };
  }
  /**
   * Z.AI's /models endpoint doesn't always list vision-capable models
   * (e.g. glm-4.5v, glm-4.6v family). Union the API list with our static
   * chat-model catalog, filtering image-generation IDs, which are owned by
   * the image provider.
   *
   * The base class answers `[]` when the list cannot be fetched, and so does
   * this: the host saves a list as all that Z.AI offers, so the catalog alone
   * would remove the saved models it does not name (#1086).
   */
  async getAvailableModels(apiKey) {
    const listed = await super.getAvailableModels(apiKey);
    if (listed.length === 0) {
      logger.debug("Z.AI listed no models; static catalog not added", {
        context: "ZAIProvider.getAvailableModels"
      });
      return [];
    }
    const merged = new Set(listed.filter((id) => !IMAGE_GEN_MODEL_PATTERN.test(id)));
    for (const id of STATIC_CHAT_MODEL_IDS) merged.add(id);
    return Array.from(merged).sort();
  }
};

// plugins/dist/qtap-plugin-z-ai/image-provider.ts
var import_runtime2 = require("@quilltap/plugin-sdk/runtime");
var import_openai_compatible2 = require("@quilltap/plugin-sdk/openai-compatible");
var logger2 = (0, import_runtime2.createPluginLogger)("qtap-plugin-z-ai");
function toZaiImageModerationError(error) {
  return (0, import_runtime2.toModerationRejection)(error, {
    pluginName: "qtap-plugin-z-ai",
    providerName: "Z.AI",
    message: "Z.AI refused this image request as sensitive content",
    codes: ["1301"],
    phrases: ["sensitive content", "unsafe or sensitive"],
    defaultReason: "1301"
  });
}
var SUPPORTED_MODELS = ["cogview-4-250304", "glm-image"];
var ZAIImageProvider = class {
  constructor() {
    this.provider = "Z_AI";
    this.supportedModels = SUPPORTED_MODELS;
    this.baseUrl = "https://api.z.ai/api/paas/v4";
  }
  async generateImage(params, apiKey) {
    if (!apiKey) {
      throw new Error("Z.AI provider requires an API key");
    }
    const client = (0, import_openai_compatible2.openAIClient)({ apiKey, baseURL: this.baseUrl, call: "image" });
    const model = params.model ?? "cogview-4-250304";
    const requestParams = {
      model,
      prompt: params.prompt,
      n: params.n ?? 1
    };
    if (params.size) {
      requestParams.size = params.size;
    } else if (model === "glm-image") {
      requestParams.size = "1280x1280";
    } else {
      requestParams.size = "1024x1024";
    }
    if (params.quality) {
      requestParams.quality = params.quality;
    }
    let response;
    try {
      response = await client.images.generate(requestParams);
    } catch (error) {
      const mapped = toZaiImageModerationError(error);
      if (mapped !== error) {
        logger2.info("Z.AI Images API refused the request as sensitive content", {
          context: "ZAIImageProvider.generateImage",
          model
        });
      }
      throw mapped;
    }
    if (!("data" in response) || !response.data || !Array.isArray(response.data)) {
      logger2.error("Invalid response from Z.AI Images API", {
        context: "ZAIImageProvider.generateImage"
      });
      throw new Error("Invalid response from Z.AI Images API");
    }
    const images = await Promise.all(
      response.data.map(async (img) => {
        let data = img.b64_json;
        let mimeType = "image/png";
        if (!data && img.url) {
          const downloaded = await (0, import_runtime2.downloadImage)(img.url, { label: "Z.AI" });
          data = downloaded.data;
          mimeType = downloaded.mimeType;
        }
        if (!data) {
          throw new Error("Z.AI image entry carried neither base64 data nor a URL");
        }
        return {
          data,
          url: img.url,
          mimeType,
          revisedPrompt: img.revised_prompt
        };
      })
    );
    return {
      images,
      raw: response
    };
  }
  async validateApiKey(apiKey) {
    if (!apiKey) return false;
    return true;
  }
  /**
   * List image-generation models.
   *
   * Without an API key this is the curated static list. With a key, Z.AI's
   * /models endpoint is queried and filtered to the image-generation families
   * (cogview-*, glm-image*) via IMAGE_GEN_MODEL_PATTERN — the exact inverse
   * of the text provider's filter, so the two lists can never overlap. The
   * endpoint under-reports (the text side unions with a static catalog for
   * the same reason), so the documented image models are unioned in rather
   * than trusted to appear. Throws on transport failure so the caller can
   * fall back to `supportedModels` and label the list as built-in.
   */
  async getAvailableModels(apiKey) {
    if (!apiKey) {
      return [...this.supportedModels];
    }
    const client = (0, import_openai_compatible2.openAIClient)({ apiKey, baseURL: this.baseUrl, call: "modelList" });
    const response = await client.models.list();
    const merged = new Set(
      response.data.map((m) => m.id).filter((id) => IMAGE_GEN_MODEL_PATTERN.test(id))
    );
    for (const id of SUPPORTED_MODELS) merged.add(id);
    const imageModels = Array.from(merged).sort();
    logger2.debug("Discovered Z.AI image-generation models", {
      context: "ZAIImageProvider.getAvailableModels",
      count: imageModels.length
    });
    return imageModels;
  }
};

// plugins/dist/qtap-plugin-z-ai/index.ts
var Z_AI_IMAGE_CONSTRAINTS = {
  maxPromptBytes: 4e3,
  promptConstraintWarning: "Z.AI image prompts should stay under ~4000 characters for reliable results.",
  maxImagesPerRequest: 1,
  supportedSizes: [
    "1024x1024",
    "1280x1280",
    "1568x1056",
    "1056x1568",
    "1664x928",
    "928x1664",
    "1472x1104",
    "1104x1472"
  ],
  // Z.AI takes a concrete size (OpenAI-shaped HTTP). Portrait/landscape use the
  // 1056x1568 / 1568x1056 pair from the advertised set; square is 1024x1024.
  orientationSupport: {
    strategy: "size",
    portrait: { size: "1056x1568", nominalWidth: 1056, nominalHeight: 1568 },
    landscape: { size: "1568x1056", nominalWidth: 1568, nominalHeight: 1056 },
    square: { size: "1024x1024", nominalWidth: 1024, nominalHeight: 1024 }
  }
};
var metadata = {
  providerName: "Z_AI",
  displayName: "Z.AI (GLM)",
  description: "Z.AI GLM models with chat, vision, tool use, web search, and CogView image generation",
  abbreviation: "ZAI"
};
var config = {
  requiresApiKey: true,
  requiresBaseUrl: false,
  apiKeyLabel: "Z.AI API Key"
};
var capabilities = {
  webSearch: true,
  toolUse: true
};
var attachmentSupport = {
  supportsAttachments: true,
  supportedMimeTypes: ["image/jpeg", "image/png", "image/gif", "image/webp"],
  description: "Images (JPEG, PNG, GIF, WebP) \u2014 requires a vision model (e.g. glm-4.5v, glm-4.6v)",
  notes: "Z.AI vision models accept image URLs or base64; limit 5MB per image, max 6000\xD76000 pixels.",
  maxBase64Size: 5 * 1024 * 1024
};
var messageFormat = {
  supportsNameField: true,
  supportedRoles: ["user", "assistant"],
  maxNameLength: 64
};
var cheapModels = {
  defaultModel: "glm-4.5-flash",
  recommendedModels: ["glm-4.5-flash", "glm-4.5-air"]
};
var optionsSchema = {
  groups: [
    {
      title: "Z.AI Options",
      helpText: "Thinking mode enables the GLM reasoning models' extended chain-of-thought, shown in the Salon (display only; never re-fed to the model). Only the hybrid-reasoning GLM models (glm-4.5/4.6 family, glm-5.x) produce it; with thinking off, nothing appears.",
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
          helpText: "A dial for how hard glm-5.2 cogitates before it speaks (thinking must be lit; lesser models pay it no heed). Minimal all but silences the rumination; High and Max open the throttle \u2014 and mind that low and medium quietly fold up to High, xhigh up to Max. Leave it at (model default) and glm-5.2 still sets to High of its own accord, sparing you the API's spendthrift Max. glm-5.3-flash will not be talked out of thinking at all: Disabled thinking is quietly ignored for it, and Minimal is raised to Low.",
          enumValues: [
            { value: "", label: "(model default)" },
            { value: "minimal", label: "Minimal" },
            { value: "high", label: "High" },
            { value: "max", label: "Max" }
          ]
        }
      ]
    }
  ]
};
var imageOptionsSchema = {
  groups: [
    {
      title: "Z.AI Image Options",
      fields: [
        {
          key: "size",
          label: "Default Size",
          type: "enum",
          default: "1024x1024",
          helpText: "Z.AI's recommended sizes for CogView and GLM-Image",
          enumValues: [
            { value: "1024x1024", label: "Square (1024x1024)" },
            { value: "1280x1280", label: "Square (1280x1280)" },
            { value: "1568x1056", label: "Landscape (1568x1056)" },
            { value: "1664x928", label: "Wide (1664x928)" },
            { value: "1472x1104", label: "Landscape (1472x1104)" },
            { value: "1056x1568", label: "Portrait (1056x1568)" },
            { value: "928x1664", label: "Tall (928x1664)" },
            { value: "1104x1472", label: "Portrait (1104x1472)" }
          ]
        }
      ]
    }
  ]
};
var plugin = (0, import_runtime3.defineProvider)({
  pluginName: "qtap-plugin-z-ai",
  metadata,
  config,
  icon: {
    viewBox: "0 0 24 24",
    paths: [
      // Stylized "Z" glyph
      { d: "M5 4h14v3l-9 10h9v3H5v-3l9-10H5V4z", fill: "currentColor" }
    ]
  },
  // The provider unions a live list with the static chat catalog itself, and
  // answers nothing when there is none; `staticModelIds` then stands in where
  // a list is only shown, never saved.
  provider: () => new ZAIProvider(),
  staticModelIds: STATIC_CHAT_MODEL_IDS,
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
     * Static model info. Context windows below are per Z.AI's published
     * specifications where available; vision models have a reduced context
     * window relative to text-only siblings.
     */
    getModelInfo: () => STATIC_MODELS,
    /**
     * Which profile option decides whether a turn will be a thinking turn, so
     * the profile editor can warn that a reasoning model handles the
     * multi-character `[Name]` prefill badly (#483). `(model default)` — the
     * empty string — leaves the answer to the model's `thinksByDefault` flag.
     */
    thinkingTurnRule: {
      optionKey: "thinking",
      enabledValues: ["enabled"],
      disabledValues: ["disabled"]
    },
    /**
     * Z.AI uses the OpenAI function-tool format. Its native web_search tool is
     * attached separately at send time when params.webSearchEnabled is true.
     */
    tools: { format: "openai" }
  },
  image: {
    createProvider: () => new ZAIImageProvider(),
    getConstraints: () => Z_AI_IMAGE_CONSTRAINTS,
    getOptionsSchema: () => imageOptionsSchema
  }
});
var qtap_plugin_z_ai_default = plugin;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  plugin
});
