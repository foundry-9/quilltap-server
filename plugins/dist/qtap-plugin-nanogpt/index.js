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

// plugins/dist/qtap-plugin-nanogpt/index.ts
var qtap_plugin_nanogpt_exports = {};
__export(qtap_plugin_nanogpt_exports, {
  default: () => qtap_plugin_nanogpt_default,
  moderationPlugin: () => moderationPlugin,
  plugin: () => plugin
});
module.exports = __toCommonJS(qtap_plugin_nanogpt_exports);
var import_runtime7 = require("@quilltap/plugin-sdk/runtime");

// plugins/dist/qtap-plugin-nanogpt/model-catalog.ts
var import_runtime2 = require("@quilltap/plugin-sdk/runtime");

// plugins/dist/qtap-plugin-nanogpt/image-loras.ts
var import_runtime = require("@quilltap/plugin-sdk/runtime");
var logger = (0, import_runtime.createPluginLogger)("qtap-plugin-nanogpt");
var INDEXED_SCALE = { min: 0, max: 4, default: 1, step: 0.1 };
var THREE_FROM_ANYWHERE = {
  dialect: "indexed",
  support: { maxLoras: 3, scale: INDEXED_SCALE, sourceKinds: ["url", "hf-repo"] }
};
var THREE_BY_URL = {
  dialect: "indexed",
  support: { maxLoras: 3, scale: INDEXED_SCALE, sourceKinds: ["url"] }
};
var NANOGPT_LORA_FAMILIES = [
  // ---- indexed: lora_url_N / lora_scale_N ---------------------------------
  {
    prefix: "flux-2-dev-lora",
    dialect: "indexed",
    support: { maxLoras: 4, scale: INDEXED_SCALE, sourceKinds: ["url", "hf-repo"] }
  },
  {
    prefix: "flux-2-klein-4b",
    dialect: "indexed",
    support: { maxLoras: 3, scale: INDEXED_SCALE, sourceKinds: ["url", "hf-repo"] }
  },
  {
    prefix: "flux-2-klein-9b",
    dialect: "indexed",
    support: { maxLoras: 3, scale: INDEXED_SCALE, sourceKinds: ["url", "hf-repo"] }
  },
  {
    prefix: "wavespeed-ai/flux-2-klein-base-4b",
    dialect: "indexed",
    support: { maxLoras: 3, scale: INDEXED_SCALE, sourceKinds: ["url", "hf-repo"] },
    retired: true
  },
  {
    prefix: "wavespeed-ai/flux-2-klein-base-9b",
    dialect: "indexed",
    support: { maxLoras: 3, scale: INDEXED_SCALE, sourceKinds: ["url", "hf-repo"] },
    retired: true
  },
  {
    prefix: "z-image-turbo-lora",
    dialect: "indexed",
    support: { maxLoras: 3, scale: INDEXED_SCALE, sourceKinds: ["url", "hf-repo"] }
  },
  {
    prefix: "wavespeed-ai/krea-v2/turbo-lora",
    dialect: "indexed",
    support: { maxLoras: 3, scale: INDEXED_SCALE, sourceKinds: ["url", "hf-repo"] },
    retired: true
  },
  { prefix: "flux-2-klein-base-4b/text-to-image-lora", ...THREE_FROM_ANYWHERE },
  { prefix: "flux-2-klein-base-4b/edit-lora", ...THREE_FROM_ANYWHERE },
  { prefix: "flux-2-klein-base-9b/text-to-image-lora", ...THREE_FROM_ANYWHERE },
  { prefix: "flux-2-klein-base-9b/edit-lora", ...THREE_FROM_ANYWHERE },
  { prefix: "krea-v2/turbo-lora", ...THREE_FROM_ANYWHERE },
  { prefix: "minimax-h3/text-to-image", ...THREE_BY_URL },
  { prefix: "minimax-h3/image-edit", ...THREE_BY_URL },
  { prefix: "krea/v3/lora", ...THREE_BY_URL },
  { prefix: "qwen-image-2.1/text-to-image-lora", ...THREE_BY_URL },
  { prefix: "qwen-image-2.1/edit-lora", ...THREE_BY_URL },
  { prefix: "anima/text-to-image-lora", ...THREE_BY_URL },
  { prefix: "moss-image/text-to-image-lora", ...THREE_BY_URL },
  { prefix: "p-h3-image", ...THREE_BY_URL },
  { prefix: "blackforestlabs/flux-3/klein/text-to-image", ...THREE_BY_URL },
  { prefix: "blackforestlabs/flux-3/klein/edit-image", ...THREE_BY_URL },
  { prefix: "blackforestlabs/flux-3/klein/base/text-to-image", ...THREE_BY_URL },
  { prefix: "blackforestlabs/flux-3/klein/base/edit-image", ...THREE_BY_URL },
  // ---- weights: lora_weights / lora_scale / hf_api_token ------------------
  {
    prefix: "pruna-ai/p-image/text-to-image-lora",
    dialect: "weights",
    support: {
      maxLoras: 1,
      scale: { min: 0, max: 4, default: 0.5, step: 0.05 },
      sourceKinds: ["url", "hf-repo"],
      supportsPrivateWeightsToken: true
    }
  },
  {
    prefix: "pruna-ai/p-image/edit-lora",
    dialect: "weights",
    support: {
      maxLoras: 1,
      scale: { min: 0, max: 4, default: 1, step: 0.05 },
      sourceKinds: ["url", "hf-repo"],
      supportsPrivateWeightsToken: true
    }
  },
  // ---- url: lora_url / lora_strength / lora_preset ------------------------
  {
    prefix: "flux-lora",
    // `flux-lora/inpainting` has no LoRA field in NanoGPT's own studio, only a
    // description that mentions adapters.
    exact: true,
    dialect: "url",
    support: {
      maxLoras: 1,
      // fal's lora_strength floor is 0.1, not 0 — a zero would be rejected
      // rather than read as "no adapter".
      scale: { min: 0.1, max: 4, default: 1, step: 0.05 },
      sourceKinds: ["url", "hf-repo"]
    }
  }
];
function matchLoraFamily(model) {
  if (!model) return void 0;
  return NANOGPT_LORA_FAMILIES.filter((family) => model === family.prefix || !family.exact && model.startsWith(family.prefix)).sort((a, b) => b.prefix.length - a.prefix.length)[0];
}
function listsLoras(entry) {
  return Boolean(entry?.tags?.includes("lora") || entry?.supported_parameters?.loras);
}
var NANOGPT_PASSTHROUGH_KEYS = ["strength"];
function applyPassthroughParameters(body, profileParameters) {
  if (!profileParameters) return [];
  const attached = [];
  for (const key of NANOGPT_PASSTHROUGH_KEYS) {
    const value = profileParameters[key];
    if (value === void 0 || value === null || value === "") continue;
    body[key] = value;
    attached.push(key);
  }
  return attached;
}
function applyLoras(body, model, loras, profileParameters) {
  const family = matchLoraFamily(model);
  const requested = loras ?? [];
  if (!family) {
    if (requested.length > 0) {
      logger.warn("LoRA family unknown for this model; dropping the adapters rather than guessing a dialect", {
        context: "NanoGPTImageProvider.applyLoras",
        model,
        dropped: requested.map((l) => l.source)
      });
      return { keys: [], dropped: requested.map((l) => l.source), dialect: null };
    }
    return { keys: [], dropped: [], dialect: null };
  }
  const max = family.support.maxLoras;
  const kept = requested.slice(0, max);
  const dropped = requested.slice(max).map((l) => l.source);
  if (dropped.length > 0) {
    logger.warn("Capping the LoRA list to this model's limit", {
      context: "NanoGPTImageProvider.applyLoras",
      model,
      dialect: family.dialect,
      maxLoras: max,
      kept: kept.map((l) => l.source),
      dropped
    });
  }
  const keys = [];
  if (family.dialect === "indexed") {
    kept.forEach((lora, index) => {
      const urlKey = `lora_url_${index + 1}`;
      body[urlKey] = lora.source;
      keys.push(urlKey);
      if (lora.scale !== void 0) {
        const scaleKey = `lora_scale_${index + 1}`;
        body[scaleKey] = lora.scale;
        keys.push(scaleKey);
      }
    });
  } else if (family.dialect === "weights") {
    if (kept.length > 0) {
      body.lora_weights = kept[0].source;
      keys.push("lora_weights");
      if (kept[0].scale !== void 0) {
        body.lora_scale = kept[0].scale;
        keys.push("lora_scale");
      }
      const token = profileParameters?.hf_api_token;
      if (typeof token === "string" && token.length > 0) {
        body.hf_api_token = token;
        keys.push("hf_api_token");
      }
    }
  } else {
    if (kept.length > 0) {
      body.lora_url = kept[0].source;
      keys.push("lora_url");
      if (kept[0].scale !== void 0) {
        body.lora_strength = kept[0].scale;
        keys.push("lora_strength");
      }
    }
    const preset = profileParameters?.lora_preset;
    if (typeof preset === "string" && preset.length > 0) {
      body.lora_preset = preset;
      keys.push("lora_preset");
    }
  }
  return { keys, dropped, dialect: family.dialect };
}
function adapterFailureHint(error, loraKeys) {
  const status = error?.status;
  if (status !== 400 && status !== 422) return null;
  if (!loraKeys.some((key) => /^lora_(url|weights)/.test(key))) return null;
  const message = error instanceof Error ? error.message : String(error);
  if (/lora/i.test(message)) return null;
  return ADAPTER_FAILURE_HINT;
}
var ADAPTER_FAILURE_HINT = "This request carried a LoRA adapter, and NanoGPT gives this very answer when it cannot fetch one. Pray check that each adapter is a public, direct link to its weights file (or a public repository, where the model takes one) before blaming the prompt.";

// plugins/dist/qtap-plugin-nanogpt/models.ts
var NANOGPT_BASE_URL = "https://api.nano-gpt.com/api/v1";
function nanogptUrl(path, baseUrl) {
  return `${(baseUrl || NANOGPT_BASE_URL).replace(/\/$/, "")}${path}`;
}
var STATIC_MODELS = [
  {
    id: "auto-model",
    name: "Auto Model (NanoGPT routing)",
    contextWindow: 131072,
    maxOutputTokens: 16384,
    supportsImages: false,
    supportsTools: true
  },
  {
    id: "auto-model-basic",
    name: "Auto Model \u2014 Basic",
    contextWindow: 131072,
    maxOutputTokens: 16384,
    supportsImages: false,
    supportsTools: true
  },
  {
    id: "auto-model-premium",
    name: "Auto Model \u2014 Premium",
    contextWindow: 131072,
    maxOutputTokens: 16384,
    supportsImages: false,
    supportsTools: true
  },
  {
    id: "openai/gpt-5.2",
    name: "GPT-5.2 (via NanoGPT)",
    contextWindow: 128e3,
    maxOutputTokens: 16384,
    supportsImages: false,
    supportsTools: true
  },
  {
    id: "openai/gpt-5-mini",
    name: "GPT-5 Mini (via NanoGPT)",
    contextWindow: 128e3,
    maxOutputTokens: 16384,
    supportsImages: false,
    supportsTools: true
  },
  {
    id: "openai/gpt-5-nano",
    name: "GPT-5 Nano (via NanoGPT)",
    contextWindow: 128e3,
    maxOutputTokens: 16384,
    supportsImages: false,
    supportsTools: true
  },
  {
    id: "anthropic/claude-sonnet-5",
    name: "Claude Sonnet 5 (via NanoGPT)",
    contextWindow: 2e5,
    maxOutputTokens: 64e3,
    supportsImages: false,
    supportsTools: true
  },
  // NanoGPT's `:thinking` model-id suffix selects a model's reasoning
  // variant, which reasons without being asked. `thinksByDefault` tells the
  // host so, keeping the multi-character `[Name]` prefill off such a profile
  // (bug 85's lesson). Only catalogued ids get this habit — an uncatalogued
  // `X:thinking` pick relies on the profile's explicit Reasoning Effort
  // option instead, which always outranks the habit.
  {
    id: "anthropic/claude-sonnet-5:thinking",
    name: "Claude Sonnet 5 \u2014 Thinking (via NanoGPT)",
    contextWindow: 2e5,
    maxOutputTokens: 64e3,
    supportsImages: false,
    supportsTools: true,
    supportsThinking: true,
    thinksByDefault: true
  },
  {
    id: "google/gemini-3.1-pro-preview",
    name: "Gemini 3.1 Pro Preview (via NanoGPT)",
    contextWindow: 1048576,
    maxOutputTokens: 65536,
    supportsImages: false,
    supportsTools: true
  },
  {
    id: "moonshotai/kimi-k3",
    name: "Kimi K3 (via NanoGPT)",
    contextWindow: 262144,
    maxOutputTokens: 32768,
    supportsImages: false,
    supportsTools: true
  }
];
var STATIC_MODEL_IDS = STATIC_MODELS.map((m) => m.id);
var FLAGSHIP_IMAGE_MODELS = [
  { id: "hidream", name: "HiDream (NanoGPT default)" },
  { id: "flux-2-flash", name: "FLUX.2 Flash" },
  { id: "flux-2-dev", name: "FLUX.2 Dev" },
  { id: "flux-2-pro", name: "FLUX.2 Pro" },
  { id: "recraft-v3", name: "Recraft V3" },
  { id: "gpt-image-2", name: "GPT Image 2" }
];
var LORA_FAMILY_NAMES = {
  "flux-2-dev-lora": "FLUX.2 Dev LoRA",
  "flux-2-klein-4b": "FLUX.2 Klein 4B",
  "flux-2-klein-9b": "FLUX.2 Klein 9B",
  "wavespeed-ai/flux-2-klein-base-4b": "FLUX.2 Klein Base 4B (WaveSpeed)",
  "wavespeed-ai/flux-2-klein-base-9b": "FLUX.2 Klein Base 9B (WaveSpeed)",
  "z-image-turbo-lora": "Z-Image Turbo LoRA",
  "wavespeed-ai/krea-v2/turbo-lora": "Krea V2 Turbo LoRA (WaveSpeed)",
  "flux-2-klein-base-4b/text-to-image-lora": "FLUX.2 Klein Base 4B LoRA",
  "flux-2-klein-base-4b/edit-lora": "FLUX.2 Klein Base 4B LoRA (edit)",
  "flux-2-klein-base-9b/text-to-image-lora": "FLUX.2 Klein Base 9B LoRA",
  "flux-2-klein-base-9b/edit-lora": "FLUX.2 Klein Base 9B LoRA (edit)",
  "krea-v2/turbo-lora": "Krea V2 Turbo LoRA",
  "krea/v3/lora": "Krea 3 LoRA",
  "qwen-image-2.1/text-to-image-lora": "Qwen Image 2.1 LoRA",
  "qwen-image-2.1/edit-lora": "Qwen Image 2.1 LoRA (edit)",
  "anima/text-to-image-lora": "Anima LoRA",
  "moss-image/text-to-image-lora": "MOSS Image LoRA",
  "p-h3-image": "P-H3 Image",
  "blackforestlabs/flux-3/klein/text-to-image": "FLUX.3 Klein",
  "blackforestlabs/flux-3/klein/edit-image": "FLUX.3 Klein (edit)",
  "blackforestlabs/flux-3/klein/base/text-to-image": "FLUX.3 Klein Base",
  "blackforestlabs/flux-3/klein/base/edit-image": "FLUX.3 Klein Base (edit)",
  "minimax-h3/text-to-image": "MiniMax H3 Image",
  "minimax-h3/image-edit": "MiniMax H3 Image (edit)",
  "pruna-ai/p-image/text-to-image-lora": "Pruna P-Image LoRA (text to image)",
  "pruna-ai/p-image/edit-lora": "Pruna P-Image LoRA (edit)",
  "flux-lora": "FLUX LoRA (fal)"
};
var STATIC_IMAGE_MODELS = [
  ...FLAGSHIP_IMAGE_MODELS,
  ...NANOGPT_LORA_FAMILIES.map((family) => ({
    id: family.prefix,
    name: LORA_FAMILY_NAMES[family.prefix] ?? family.prefix,
    description: `Takes up to ${family.support.maxLoras} LoRA ${family.support.maxLoras === 1 ? "adapter" : "adapters"}.`,
    loraSupport: family.support
  }))
];
var STATIC_IMAGE_MODEL_IDS = STATIC_IMAGE_MODELS.map((m) => m.id).filter((id) => !NANOGPT_LORA_FAMILIES.some((family) => family.retired && family.prefix === id));
var STATIC_EMBEDDING_MODELS = [
  {
    id: "text-embedding-3-small",
    name: "Text Embedding 3 Small",
    dimensions: 1536,
    description: "OpenAI, routed through NanoGPT. Cost-effective default; supports dimension reduction."
  },
  {
    id: "text-embedding-3-large",
    name: "Text Embedding 3 Large",
    dimensions: 3072,
    description: "OpenAI, routed through NanoGPT. Highest accuracy; supports dimension reduction."
  },
  {
    id: "BAAI/bge-m3",
    name: "BGE-M3",
    dimensions: 1024,
    description: "Multilingual BAAI model with an 8K-token input window."
  },
  {
    id: "Qwen/Qwen3-Embedding-0.6B",
    name: "Qwen3 Embedding 0.6B",
    dimensions: 1024,
    description: "Compact Qwen3 embedder with an 8K-token input window."
  },
  {
    id: "Qwen/Qwen3-Embedding-4B",
    name: "Qwen3 Embedding 4B",
    dimensions: 2560,
    description: "Mid-sized Qwen3 embedder."
  },
  {
    id: "qwen/qwen3-embedding-8b",
    name: "Qwen3 Embedding 8B",
    dimensions: 4096,
    description: "Large Qwen3 embedder with a 32K-token input window."
  },
  {
    id: "BAAI/bge-large-en-v1.5",
    name: "BGE Large (English) v1.5",
    dimensions: 1024,
    description: "English-only BAAI model with a 512-token input window."
  },
  {
    id: "text-embedding-ada-002",
    name: "Text Embedding Ada 002",
    dimensions: 1536,
    description: "OpenAI's older embedder, routed through NanoGPT. Kept for stores already embedded with it."
  },
  {
    id: "gemini-embedding-001",
    name: "Gemini Embedding 001",
    dimensions: 3072,
    description: "Google embedding model routed through NanoGPT."
  }
];

// plugins/dist/qtap-plugin-nanogpt/model-catalog.ts
var logger2 = (0, import_runtime2.createPluginLogger)("qtap-plugin-nanogpt");
function price(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : void 0;
}
function mapPricing(pricing) {
  if (!pricing || pricing.unit !== void 0 && pricing.unit !== "per_million_tokens") return void 0;
  const input = price(pricing.prompt);
  const output = price(pricing.completion);
  return input !== void 0 && output !== void 0 ? { input, output } : void 0;
}
function positiveNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : void 0;
}
function flag(value) {
  return typeof value === "boolean" ? value : void 0;
}
function mapNanoGPTEntry(entry) {
  const caps = entry.capabilities ?? void 0;
  return {
    id: entry.id,
    name: entry.name || entry.id,
    description: entry.description || void 0,
    contextWindow: positiveNumber(entry.context_length),
    maxOutputTokens: positiveNumber(entry.max_output_tokens),
    supportsImages: flag(caps?.vision),
    supportsTools: flag(caps?.tool_calling),
    supportsThinking: flag(caps?.reasoning),
    pricing: mapPricing(entry.pricing)
  };
}
async function fetchNanoGPTModelCatalog(apiKey, baseUrl) {
  const headers = { "User-Agent": (0, import_runtime2.getQuilltapUserAgent)() };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const response = await fetch(nanogptUrl("/models?detailed=true", baseUrl), {
    headers,
    signal: (0, import_runtime2.callSignal)("modelList")
  });
  if (!response.ok) {
    throw new Error(`NanoGPT model catalog request failed: HTTP ${response.status}`);
  }
  const payload = await response.json();
  if (!Array.isArray(payload.data)) {
    throw new Error("NanoGPT model catalog response had no data array");
  }
  const entries = payload.data.filter(
    (entry) => typeof entry?.id === "string" && entry.available !== false
  );
  logger2.debug("Fetched NanoGPT model catalog", {
    context: "fetchNanoGPTModelCatalog",
    total: payload.data.length,
    available: entries.length
  });
  return entries.map(mapNanoGPTEntry);
}

// plugins/dist/qtap-plugin-nanogpt/provider.ts
var import_openai_compatible = require("@quilltap/plugin-sdk/openai-compatible");

// plugins/dist/qtap-plugin-nanogpt/api-key.ts
var import_runtime3 = require("@quilltap/plugin-sdk/runtime");
var logger3 = (0, import_runtime3.createPluginLogger)("qtap-plugin-nanogpt");
async function validateNanoGPTApiKey(apiKey, baseUrl) {
  if (!apiKey) return false;
  try {
    const response = await fetch(nanogptUrl("/usage", baseUrl), {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "User-Agent": (0, import_runtime3.getQuilltapUserAgent)()
      },
      signal: (0, import_runtime3.callSignal)("keyCheck")
    });
    const rejected = response.status === 401 || response.status === 403;
    logger3.debug("Checked NanoGPT API key", {
      context: "validateNanoGPTApiKey",
      status: response.status,
      rejected
    });
    return !rejected;
  } catch (error) {
    logger3.error(
      "NanoGPT API key check could not reach NanoGPT",
      { context: "validateNanoGPTApiKey" },
      error instanceof Error ? error : void 0
    );
    return false;
  }
}

// plugins/dist/qtap-plugin-nanogpt/provider.ts
var NANOGPT_SUPPORTED_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp"
];
var NANOGPT_PROFILE_PARAM_ALLOWLIST = [
  "frequency_penalty",
  "presence_penalty",
  "repetition_penalty",
  "top_k",
  "min_p",
  "seed",
  "logprobs",
  "top_logprobs",
  "reasoning_effort"
];
var NANOGPT_WEB_SEARCH_PROVIDERS = [
  "native",
  "linkup",
  "tavily",
  "brave",
  "exa",
  "kagi",
  "perplexity"
];
var DEEP_SEARCH_PROVIDERS = ["linkup", "tavily", "brave"];
function buildWebSearchOption(profileParameters) {
  const option = { enabled: true };
  const provider = profileParameters?.webSearchProvider;
  if (typeof provider === "string" && NANOGPT_WEB_SEARCH_PROVIDERS.includes(provider)) {
    option.provider = provider;
  }
  if (profileParameters?.webSearchDepth === "deep" && (option.provider === void 0 || DEEP_SEARCH_PROVIDERS.includes(option.provider))) {
    option.depth = "deep";
  }
  return option;
}
function promptCacheCutIndex(messages) {
  let latestUser = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") {
      latestUser = i;
      break;
    }
  }
  if (latestUser < 1) return void 0;
  if (messages.slice(latestUser + 1).some((m) => m?.role === "tool")) return void 0;
  return latestUser - 1;
}
var NanoGPTProvider = class extends import_openai_compatible.OpenAICompatibleProvider {
  constructor(config2) {
    super({
      baseUrl: config2?.baseUrl ?? NANOGPT_BASE_URL,
      providerName: config2?.providerName ?? "NanoGPT",
      requireApiKey: config2?.requireApiKey ?? true,
      attachmentErrorMessage: config2?.attachmentErrorMessage ?? "NanoGPT forwards images only for image MIME types NanoGPT accepts."
    });
    this.supportsWebSearch = true;
    /**
     * NanoGPT's main endpoint streams reasoning as `reasoning`;
     * `reasoning_content` is the legacy dialect some routed upstreams still
     * speak. Display only: reasoning is never sent back to NanoGPT.
     */
    this.reasoningFields = ["reasoning", "reasoning_content"];
    /**
     * The gateway sometimes (routing-dependent) echoes the whole answer down the
     * reasoning channel after the content; committing that would repeat the
     * reply under a thinking fold.
     */
    this.dropsReasoningEcho = true;
    /**
     * The final stream chunk always carries usage, the raw usage and a raw
     * response with the finish reason, as this plugin's own loop did.
     */
    this.completeFinalChunk = true;
    this.profileParamAllowlist = NANOGPT_PROFILE_PARAM_ALLOWLIST;
  }
  /**
   * NanoGPT's model listing answers 200 for any key, so the base class's
   * list-the-models check would pass a typo. Ask a route that reads the key.
   */
  async validateApiKey(apiKey) {
    return validateNanoGPTApiKey(apiKey, this.baseUrl);
  }
  /**
   * Cache reads in both dialects the gateway reports: Anthropic-style
   * `cache_read_input_tokens` from explicit caching, else OpenAI-style
   * `prompt_tokens_details.cached_tokens` from implicit caching. NanoGPT
   * folds them into `prompt_tokens`, OpenAI-style.
   */
  cacheReadsFrom(usage) {
    const read = usage.cache_read_input_tokens;
    return typeof read === "number" ? read : usage.prompt_tokens_details?.cached_tokens ?? 0;
  }
  /** Cache writes, Anthropic-style, from explicit caching. */
  cacheWritesFrom(usage) {
    const written = usage.cache_creation_input_tokens;
    return typeof written === "number" ? written : 0;
  }
  /**
   * A user message's content, as a plain string when there are no
   * attachments and as an OpenAI content-part array when there are.
   *
   * NanoGPT is a router fronting hundreds of upstream models, so the plugin
   * deliberately does NOT keep its own list of which ones read pictures — it
   * would be stale within the week. The host has already made that call: a
   * connection profile only carries image attachments this far when its
   * `supportsImageUpload` flag is set, and when it isn't, the describe-fallback
   * has replaced the bytes with text long before the request is built. So an
   * attachment arriving here means the operator has asserted this model reads
   * images, and the plugin's job is to send it (bug 91: the bytes used to be
   * dropped silently). The bytes win over a URL, and only an absolute http(s)
   * URL is sent (bug 174).
   */
  userWireContent(msg, results) {
    return this.imageContentParts(
      msg,
      results,
      NANOGPT_SUPPORTED_IMAGE_MIME_TYPES,
      (mimeType) => `Unsupported file type: ${mimeType}. NanoGPT forwards images only (${NANOGPT_SUPPORTED_IMAGE_MIME_TYPES.join(", ")}).`
    );
  }
  /**
   * The request body and the attachment ledger the message mapping produced,
   * so the response reports what actually went on the wire rather than the
   * base class's blanket "all attachments failed".
   */
  buildRequest(params, stream) {
    const attachmentResults = { sent: [], failed: [] };
    const messages = this.wireMessages(params.messages, attachmentResults);
    const body = {
      model: params.model,
      messages,
      temperature: params.temperature ?? 0.7,
      max_tokens: params.maxTokens ?? 4096,
      top_p: params.topP ?? 1,
      stream
    };
    if (stream) body.stream_options = { include_usage: true };
    if (params.stop) body.stop = params.stop;
    if (params.tools && params.tools.length > 0) {
      body.tools = params.tools;
      body.tool_choice = params.toolChoice ?? "auto";
    }
    this.applyResponseFormat(body, params);
    if (typeof params.cacheKey === "string" && params.cacheKey.length > 0) {
      body.user = params.cacheKey;
    }
    if (params.profileParameters?.enablePromptCaching === true) {
      const ttl = params.profileParameters.cacheTTL === "1h" ? "1h" : "5m";
      const cutAfterMessageIndex = promptCacheCutIndex(messages);
      body.promptCaching = {
        enabled: true,
        ttl,
        ...cutAfterMessageIndex !== void 0 ? { cutAfterMessageIndex } : {}
      };
      this.logger.debug("NanoGPT prompt caching requested", {
        context: "NanoGPTProvider.buildRequest",
        model: params.model,
        ttl,
        cutAfterMessageIndex
      });
    }
    if (params.webSearchEnabled) {
      const webSearch = buildWebSearchOption(params.profileParameters);
      body.web_search = webSearch;
      this.logger.debug("NanoGPT web search requested", {
        context: "NanoGPTProvider.buildRequest",
        model: params.model,
        provider: webSearch.provider ?? "(NanoGPT default)",
        depth: webSearch.depth ?? "standard"
      });
    }
    this.applyProfileParams(body, params);
    return { body, attachmentResults };
  }
  /**
   * The live chat-model list, less the curated image models should they ever
   * leak into it. `defineProvider` adds the static chat catalog.
   */
  async getAvailableModels(apiKey) {
    const listed = await super.getAvailableModels(apiKey);
    const imageIds = new Set(STATIC_IMAGE_MODEL_IDS);
    return listed.filter((id) => !imageIds.has(id));
  }
};

// plugins/dist/qtap-plugin-nanogpt/image-provider.ts
var import_runtime4 = require("@quilltap/plugin-sdk/runtime");
var import_openai_compatible2 = require("@quilltap/plugin-sdk/openai-compatible");

// plugins/dist/qtap-plugin-nanogpt/image-dials.ts
var dial = (min, max, preset) => ({ min, max, default: preset });
var underStudioNames = (steps, guidance, guidanceField = "CFGScale") => ({
  steps: { ...steps, field: "steps" },
  guidance: { ...guidance, field: guidanceField }
});
var STUDIO_DIALS = {
  hidream: { steps: dial(10, 50, 50), guidance: dial(1, 15, 5) },
  "hidream-i1-fast": { steps: dial(10, 50, 16), guidance: dial(1, 15, 1) },
  "hidream-e1-1": { steps: dial(1, 50, 50), guidance: dial(0, 20, 3.5) },
  "flux-lora": { steps: dial(1, 50, 28), guidance: dial(1, 20, 7) },
  "flux-lora/inpainting": { steps: dial(1, 50, 28), guidance: dial(0, 35, 3.5) },
  "flux-realism": { steps: dial(10, 50, 28), guidance: dial(1, 20, 7.5) },
  "flux-dev-image-to-image": { steps: dial(10, 50, 40), guidance: dial(1, 12, 3.5) },
  "flux-schnell": { steps: dial(1, 10, 4), guidance: dial(0, 5, 0) },
  "flux-kontext": { guidance: dial(1, 12, 3.5) },
  "juggernaut-z": { steps: dial(1, 50, 28), guidance: dial(0, 20, 3.5) },
  "juggernaut-pro-flux": { steps: dial(10, 50, 30), guidance: dial(1, 15, 2.5) },
  "juggernaut-lightning-flux": { steps: dial(1, 10, 4), guidance: dial(0.5, 5, 1) },
  "stable-diffusion-v35-large": { steps: dial(1, 50, 28), guidance: dial(1, 20, 3.5) },
  "stable-diffusion-v35-large/turbo": { steps: dial(1, 12, 4), guidance: dial(0, 20, 0) },
  "qwen-image": { steps: dial(2, 50, 30), guidance: dial(1, 20, 2.5) },
  "z-image-turbo": { steps: dial(1, 12, 9), guidance: dial(0, 20, 0) },
  "ernie-image": { steps: dial(1, 100, 50), guidance: dial(1, 20, 5) },
  "ernie-image/turbo": { steps: dial(1, 20, 8), guidance: dial(1, 20, 1) },
  "boogu-image": { steps: dial(20, 50, 30), guidance: dial(1, 8, 4) },
  "boogu-image/edit": { steps: dial(20, 50, 30), guidance: dial(1, 8, 4) },
  "sensenova-u1-infographic": { steps: dial(10, 100, 50), guidance: dial(1, 10, 4) },
  "seedream-v3": { guidance: dial(1, 10, 2.5) },
  "speridlabs/iris-z": { steps: dial(1, 50, 50), guidance: dial(1, 20, 3.5) },
  "speridlabs/iris-z/small": { steps: dial(1, 50, 50), guidance: dial(1, 20, 4) },
  // The listing names both for this one; it is here for a cold catalog.
  "moss-image": { steps: dial(1, 100, 50), guidance: dial(0, 10, 3) },
  // ---- sent as `steps` and `CFGScale` (one as `cfg_scale`) ---------------
  "runware:106@1": underStudioNames(dial(1, 50, 28), dial(1, 10, 2.5)),
  "runware:107@1": underStudioNames(dial(1, 50, 28), dial(1, 10, 2.5)),
  "fluently-xl": underStudioNames(dial(1, 50, 20), dial(1, 50, 7.5)),
  "rev-animated": underStudioNames(dial(1, 50, 20), dial(1, 50, 7)),
  proteus: underStudioNames(dial(10, 50, 20), dial(1, 15, 7.5)),
  "dreamshaper-xl": underStudioNames(dial(1, 12, 6), dial(1, 10, 2)),
  "dreamshaper-v1": underStudioNames(dial(1, 50, 20), dial(1, 15, 7.5)),
  boltning: underStudioNames(dial(1, 50, 20), dial(1, 15, 7.5)),
  "stoiqo-new-reality": underStudioNames(dial(1, 50, 20), dial(1, 15, 7)),
  pixelwave: underStudioNames(dial(1, 50, 20), dial(1, 15, 7)),
  "atomix-xl": underStudioNames(dial(1, 12, 12), dial(1, 15, 7.5)),
  "cyberrealistic-pony-v9": underStudioNames(dial(1, 50, 20), dial(1, 15, 7)),
  "cyberrealistic-xl": underStudioNames(dial(1, 50, 20), dial(1, 15, 7)),
  "crystal-clear-xlightning": underStudioNames(dial(1, 50, 20), dial(1, 15, 7.5)),
  "2dn-pony-v2": underStudioNames(dial(1, 50, 20), dial(1, 15, 7.5)),
  "miusmius-xl": underStudioNames(dial(1, 50, 20), dial(1, 15, 7.5)),
  "aniflatmix-anime": underStudioNames(dial(1, 12, 12), dial(1, 15, 7.5)),
  "animagine-xl-31": underStudioNames(dial(1, 50, 28), dial(1, 15, 7)),
  "aniflatmix-anime-sfwnsfw": underStudioNames(dial(1, 50, 20), dial(1, 15, 7.5)),
  "infinite-illustrious": underStudioNames(dial(1, 50, 20), dial(1, 15, 7)),
  "stable-diffusion-xl-turbo": underStudioNames(dial(1, 50, 4), dial(1, 15, 1)),
  "hassaku-hentai": underStudioNames(dial(1, 12, 12), dial(1, 15, 7.5)),
  "nsfw-gen-illustrious": underStudioNames(dial(1, 50, 20), dial(1, 15, 7)),
  "artiwaifu-diffusion": underStudioNames(dial(1, 50, 20), dial(1, 15, 7.5)),
  "wai-illustrious-sdxl": underStudioNames(dial(1, 50, 20), dial(1, 15, 7.5)),
  "crystal-clear-xl": underStudioNames(dial(1, 50, 20), dial(1, 15, 7)),
  "realpony-xl": underStudioNames(dial(1, 50, 20), dial(1, 15, 7)),
  "custom-civitai": underStudioNames(dial(1, 60, 20), dial(1, 15, 7.5)),
  "persona:376130@2456367": underStudioNames(dial(1, 50, 30), dial(1, 15, 6)),
  "SDXL-ArliMix-v1": underStudioNames(dial(1, 100, 30), dial(1, 20, 7), "cfg_scale")
};
function settle(listed, known) {
  if (listed === false) return void 0;
  if (listed === true) return { ...known, field: void 0 };
  return listed ?? known;
}
function imageDials(model, listed) {
  if (!model) return {};
  const known = Object.hasOwn(STUDIO_DIALS, model) ? STUDIO_DIALS[model] : void 0;
  return {
    steps: settle(listed?.num_inference_steps, known?.steps),
    guidance: settle(listed?.guidance_scale, known?.guidance)
  };
}
function fitDial(value, { min, max }) {
  const wanted = typeof value === "string" ? Number(value) : value;
  if (typeof wanted !== "number" || !Number.isFinite(wanted)) return value;
  return Math.min(max ?? Infinity, Math.max(min ?? -Infinity, wanted));
}
function applyImageDials(body, dials, params) {
  const keys = [];
  const dropped = [];
  const fitted = [];
  const put = (key, offered, hostValue) => {
    const saved = params.profileParameters?.[key];
    const value = saved === void 0 || saved === null || saved === "" ? hostValue : saved;
    if (value === void 0) return;
    if (!offered) {
      dropped.push(key);
      return;
    }
    const sent = fitDial(value, offered);
    const field = offered.field ?? key;
    if (sent !== value && sent !== Number(value)) fitted.push({ key: field, saved: value, sent });
    body[field] = sent;
    keys.push(field);
  };
  put("num_inference_steps", dials.steps, params.steps);
  put("guidance_scale", dials.guidance, params.guidanceScale);
  return { keys, dropped, fitted };
}

// plugins/dist/qtap-plugin-nanogpt/image-sizes.ts
var DEFAULT_AREA = 1024 * 1024;
function parseDims(value) {
  const match = /^\s*(\d+)\s*[x×*]\s*(\d+)\s*$/i.exec(value);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? { width, height } : null;
}
function parseRatio(value) {
  const match = /^\s*(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)\s*$/.exec(value);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? width / height : null;
}
function tierLongEdge(value) {
  const match = /^\s*(\d+(?:\.\d+)?)\s*k\s*$/i.exec(value);
  return match ? Number(match[1]) * 1024 : null;
}
function isTier(size) {
  return typeof size === "string" && tierLongEdge(size) !== null;
}
function ratioDistance(a, b) {
  return Math.abs(Math.log(a) - Math.log(b));
}
function fitImageShape(catalog, size, aspectRatio) {
  const tierShape = isTier(size) ? aspectRatio : void 0;
  const asked = { size, aspectRatio: tierShape, adjusted: false };
  const resolutions = catalog?.resolutions ?? [];
  if (resolutions.length === 0) return asked;
  if (size && resolutions.includes(size) && !tierShape) return asked;
  const dims = size ? parseDims(size) : null;
  const targetRatio = dims ? dims.width / dims.height : aspectRatio ? parseRatio(aspectRatio) : null;
  if (targetRatio === null) return asked;
  const targetArea = dims ? dims.width * dims.height : DEFAULT_AREA;
  const concrete = resolutions.map((value) => ({ value, dims: parseDims(value) })).filter((entry) => entry.dims !== null);
  if (concrete.length > 0) {
    const best = concrete.reduce((winner, candidate) => {
      const winnerRatio = ratioDistance(winner.dims.width / winner.dims.height, targetRatio);
      const candidateRatio = ratioDistance(candidate.dims.width / candidate.dims.height, targetRatio);
      if (candidateRatio !== winnerRatio) return candidateRatio < winnerRatio ? candidate : winner;
      const winnerArea = Math.abs(winner.dims.width * winner.dims.height - targetArea);
      const candidateArea = Math.abs(candidate.dims.width * candidate.dims.height - targetArea);
      return candidateArea < winnerArea ? candidate : winner;
    });
    return { size: best.value, aspectRatio: void 0, adjusted: best.value !== size };
  }
  const targetLongEdge = dims ? Math.max(dims.width, dims.height) : (size ? tierLongEdge(size) : null) ?? 1024;
  const tiers = resolutions.map((value) => ({ value, edge: tierLongEdge(value) })).filter((entry) => entry.edge !== null);
  if (tiers.length === 0) return asked;
  const tier = tiers.reduce(
    (winner, candidate) => Math.abs(candidate.edge - targetLongEdge) < Math.abs(winner.edge - targetLongEdge) ? candidate : winner
  );
  const ratios = (catalog?.aspect_ratio ?? []).map((value) => ({ value, ratio: parseRatio(value) })).filter((entry) => entry.ratio !== null);
  const ratio = ratios.length ? ratios.reduce(
    (winner, candidate) => ratioDistance(candidate.ratio, targetRatio) < ratioDistance(winner.ratio, targetRatio) ? candidate : winner
  ).value : void 0;
  return { size: tier.value, aspectRatio: ratio, adjusted: tier.value !== size || ratio !== aspectRatio };
}

// plugins/dist/qtap-plugin-nanogpt/image-provider.ts
var logger4 = (0, import_runtime4.createPluginLogger)("qtap-plugin-nanogpt");
var CATALOG_TTL_MS = 60 * 60 * 1e3;
var detailedCatalog = null;
var detailedCatalogFetchedAt = 0;
function catalogIsFresh() {
  return detailedCatalog !== null && Date.now() - detailedCatalogFetchedAt < CATALOG_TTL_MS;
}
function catalogEntry(model) {
  if (!model || !catalogIsFresh()) return void 0;
  return detailedCatalog.get(model);
}
function qualityTiers(entry) {
  const quality = entry?.supported_parameters?.quality;
  const values = Array.isArray(quality) ? quality : quality?.values;
  return Array.isArray(values) ? values.filter((value) => typeof value === "string") : [];
}
var QUALITY_LABELS = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max"
};
var FALLBACK_SIZES = [
  "1024x1024",
  "768x1360",
  "1360x768",
  "880x1168",
  "1168x880",
  "1248x832",
  "832x1248",
  "1536x1024",
  "1024x1536"
];
function labelForSize(size) {
  const match = /^(\d+)\s*[x×]\s*(\d+)$/.exec(size.trim());
  if (!match) return size;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width === height) return `Square (${size})`;
  const ratio = width / height;
  if (ratio > 1) return ratio >= 1.6 ? `Wide (${size})` : `Landscape (${size})`;
  return ratio <= 0.625 ? `Tall (${size})` : `Portrait (${size})`;
}
function isNonSquare(size, aspectRatio) {
  if (typeof aspectRatio === "string") {
    const [width, height] = aspectRatio.split(":").map(Number);
    if (width > 0 && height > 0) return width !== height;
  }
  const dims = size ? /^\s*(\d+)\s*[x×*]\s*(\d+)\s*$/i.exec(size) : null;
  return dims !== null && dims[1] !== dims[2];
}
function isShapeFailure(error) {
  const status = error?.status;
  if (status === 503) return true;
  if (status !== 400) return false;
  const message = error instanceof Error ? error.message : String(error);
  return /\b(size|resolution|aspect|dimension|output)\b/i.test(message);
}
var NanoGPTImageProvider = class {
  constructor() {
    this.provider = "NANOGPT";
    this.supportedModels = STATIC_IMAGE_MODEL_IDS;
    this.baseUrl = NANOGPT_BASE_URL;
  }
  async generateImage(params, apiKey) {
    if (!apiKey) {
      throw new Error("NanoGPT provider requires an API key");
    }
    const client = (0, import_openai_compatible2.openAIClient)({ apiKey, baseURL: this.baseUrl, call: "image" });
    const model = params.model ?? "hidream";
    const requestParams = {
      model,
      prompt: params.prompt,
      n: params.n ?? 1,
      // NanoGPT defaults to b64_json already; pin it so a future default
      // change upstream cannot silently hand us URLs.
      response_format: "b64_json"
    };
    const modelEntry = await this.catalogEntryFor(model, apiKey);
    const sizeCatalog = modelEntry?.supported_parameters;
    const shape = fitImageShape(sizeCatalog, params.size, params.aspectRatio);
    if (shape.adjusted) {
      logger4.debug("Fitted the requested image shape to the model", {
        context: "NanoGPTImageProvider.generateImage",
        model,
        requestedSize: params.size,
        requestedAspectRatio: params.aspectRatio,
        size: shape.size,
        aspectRatio: shape.aspectRatio
      });
    }
    if (shape.size) {
      requestParams.size = shape.size;
    }
    const extraBody = requestParams;
    if (shape.aspectRatio) {
      extraBody.aspect_ratio = shape.aspectRatio;
    }
    if (params.seed !== void 0) {
      extraBody.seed = params.seed;
    }
    if (params.negativePrompt) {
      extraBody.negative_prompt = params.negativePrompt;
    }
    if (params.quality) {
      if (qualityTiers(modelEntry).includes(params.quality)) {
        extraBody.quality = params.quality;
      } else {
        logger4.debug("Dropping an image quality tier the model does not list", {
          context: "NanoGPTImageProvider.generateImage",
          model,
          quality: params.quality
        });
      }
    }
    const dials = applyImageDials(extraBody, imageDials(model, sizeCatalog), params);
    if (dials.dropped.length > 0) {
      logger4.debug("Leaving out steps or guidance the model does not take", {
        context: "NanoGPTImageProvider.generateImage",
        model,
        dropped: dials.dropped
      });
    }
    if (dials.fitted.length > 0) {
      logger4.debug("Bringing steps or guidance into the range the model takes", {
        context: "NanoGPTImageProvider.generateImage",
        model,
        fitted: dials.fitted
      });
    }
    const passthroughKeys = [
      ...dials.keys,
      ...applyPassthroughParameters(extraBody, params.profileParameters)
    ];
    const applied = applyLoras(extraBody, model, params.loras, params.profileParameters);
    logger4.debug("Posting NanoGPT image request", {
      context: "NanoGPTImageProvider.generateImage",
      model,
      size: requestParams.size,
      aspectRatio: shape.aspectRatio,
      n: requestParams.n,
      quality: extraBody.quality,
      loraDialect: applied.dialect,
      loraKeys: applied.keys,
      loraDropped: applied.dropped,
      passthroughKeys
    });
    let response;
    try {
      try {
        response = await client.images.generate(requestParams);
      } catch (error) {
        const square = isNonSquare(requestParams.size, extraBody.aspect_ratio) && isShapeFailure(error) ? isTier(requestParams.size) && sizeCatalog?.resolutions?.length ? fitImageShape(sizeCatalog, requestParams.size ?? void 0, "1:1") : fitImageShape(sizeCatalog, "1024x1024", void 0) : null;
        if (!square) throw error;
        logger4.warn("NanoGPT turned down a non-square image; retrying once as a square", {
          context: "NanoGPTImageProvider.generateImage",
          model,
          size: requestParams.size,
          aspectRatio: extraBody.aspect_ratio,
          squareSize: square.size,
          squareAspectRatio: square.aspectRatio,
          error: error instanceof Error ? error.message : String(error)
        });
        requestParams.size = square.size;
        if (square.aspectRatio) {
          extraBody.aspect_ratio = square.aspectRatio;
        } else {
          delete extraBody.aspect_ratio;
        }
        response = await client.images.generate(requestParams);
      }
    } catch (error) {
      logger4.error("NanoGPT image request failed", {
        context: "NanoGPTImageProvider.generateImage",
        model,
        size: requestParams.size,
        aspectRatio: extraBody.aspect_ratio,
        n: requestParams.n,
        loraDialect: applied.dialect,
        loraKeys: applied.keys,
        loraDropped: applied.dropped,
        passthroughKeys,
        error: error instanceof Error ? error.message : String(error)
      });
      const hint = adapterFailureHint(error, applied.keys);
      if (hint && error instanceof Error) {
        logger4.debug("Adding the unreachable-adapter hint to the NanoGPT image error", {
          context: "NanoGPTImageProvider.generateImage",
          model,
          loraKeys: applied.keys
        });
        error.message = `${error.message} ${hint}`;
      }
      throw error;
    }
    if (!("data" in response) || !response.data || !Array.isArray(response.data)) {
      logger4.error("Invalid response from NanoGPT Images API", {
        context: "NanoGPTImageProvider.generateImage"
      });
      throw new Error("Invalid response from NanoGPT Images API");
    }
    const images = await Promise.all(
      response.data.map(async (img) => {
        let data = img.b64_json;
        let mimeType = "image/png";
        if (!data && img.url) {
          const downloaded = await (0, import_runtime4.downloadImage)(img.url, { label: "NanoGPT" });
          data = downloaded.data;
          mimeType = downloaded.mimeType;
        }
        if (!data) {
          throw new Error("NanoGPT image entry carried neither base64 data nor a URL");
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
   * Without an API key this is the curated static list. With a key, NanoGPT's
   * dedicated /image-models listing is queried (in its `?detailed=true` form,
   * which also feeds the options-schema cache) and filtered to entries whose
   * capability flags say they generate images — the listing also carries
   * edit-only and upscale-only entries. The curated ids are unioned in so the
   * documented flagships and the LoRA families always appear. Throws on
   * transport failure so the caller can fall back to `supportedModels` and
   * label the list as built-in.
   */
  async getAvailableModels(apiKey) {
    if (!apiKey) {
      return [...this.supportedModels];
    }
    const entries = await this.fetchDetailedCatalog(apiKey);
    const merged = new Set(
      entries.filter((m) => m.capabilities?.image_generation === true).map((m) => m.id)
    );
    for (const id of STATIC_IMAGE_MODEL_IDS) merged.add(id);
    const imageModels = Array.from(merged).sort();
    logger4.debug("Discovered NanoGPT image-generation models", {
      context: "NanoGPTImageProvider.getAvailableModels",
      count: imageModels.length
    });
    return imageModels;
  }
  /**
   * The catalog entry for a model, refreshing a cold cache with this call's
   * key. The job child never lists models, so its cache starts cold; a failed
   * fetch is not fatal — the request then goes out as asked.
   */
  async catalogEntryFor(model, apiKey) {
    if (!catalogIsFresh()) {
      try {
        await this.fetchDetailedCatalog(apiKey);
      } catch (error) {
        logger4.warn("Could not refresh the NanoGPT image catalog; posting the size as asked", {
          context: "NanoGPTImageProvider.catalogEntryFor",
          model,
          error: error instanceof Error ? error.message : String(error)
        });
        return void 0;
      }
    }
    return catalogEntry(model);
  }
  /**
   * Fetch the detailed catalog and refresh the module cache.
   *
   * `?detailed=true` is the same endpoint the plugin already called, so this
   * costs no extra round trip — it just asks for the per-model tags,
   * resolutions and `max_images` alongside the ids.
   */
  async fetchDetailedCatalog(apiKey) {
    const response = await fetch(`${this.baseUrl}/image-models?detailed=true`, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "User-Agent": (0, import_runtime4.getQuilltapUserAgent)()
      },
      signal: (0, import_runtime4.callSignal)("modelList")
    });
    if (!response.ok) {
      throw new Error(`NanoGPT image-model listing failed: HTTP ${response.status}`);
    }
    const payload = await response.json();
    const entries = Array.isArray(payload.data) ? payload.data : [];
    const loraModels = entries.filter(listsLoras);
    detailedCatalog = new Map(entries.map((entry) => [entry.id, entry]));
    detailedCatalogFetchedAt = Date.now();
    logger4.debug("Cached the detailed NanoGPT image catalog", {
      context: "NanoGPTImageProvider.fetchDetailedCatalog",
      count: entries.length,
      loraModels: loraModels.length
    });
    const unmapped = loraModels.filter((e) => !matchLoraFamily(e.id)).map((e) => e.id);
    if (unmapped.length > 0) {
      logger4.warn("NanoGPT lists LoRA models whose request format this plugin does not know", {
        context: "NanoGPTImageProvider.fetchDetailedCatalog",
        models: unmapped
      });
    }
    return entries;
  }
};
var UNKNOWN_LORA_GROUP = {
  title: "LoRA Adapters",
  helpText: "NanoGPT assures us that this model takes LoRA adapters, but the form in which it wishes to receive them is not known to this establishment. Until it is, none will be sent, and pictures are painted without. Any adapters this profile keeps remain in its possession, quite unharmed.",
  fields: []
};
function describeDial(dial2) {
  const range = dial2.min !== void 0 && dial2.max !== void 0 ? `This model takes ${dial2.min} to ${dial2.max}. ` : "";
  return range + (dial2.default !== void 0 ? `Blank leaves it at the model's own ${dial2.default}.` : "Blank leaves it to the model.");
}
function getNanoGPTImageOptionsSchema(model) {
  const entry = catalogEntry(model);
  const sizes = entry?.supported_parameters?.resolutions?.length ? entry.supported_parameters.resolutions : FALLBACK_SIZES;
  const maxImages = entry?.max_images && entry.max_images > 0 ? entry.max_images : 1;
  const fields = [
    {
      key: "size",
      label: "Default Size",
      type: "enum",
      default: sizes.includes("1024x1024") ? "1024x1024" : sizes[0],
      helpText: entry ? "The resolutions this model advertises. Requests that name no size take the first." : "Common sizes across NanoGPT's image models; each model maps to its nearest native resolution.",
      enumValues: sizes.map((size) => ({ value: size, label: labelForSize(size) }))
    }
  ];
  if (maxImages > 1) {
    fields.push({
      key: "n",
      label: "Images per Request",
      type: "number",
      default: 1,
      helpText: `This model returns up to ${maxImages} per request. Leave blank for one.`
    });
  }
  const tiers = qualityTiers(entry);
  if (tiers.length > 0) {
    fields.push({
      key: "quality",
      label: "Quality",
      type: "enum",
      default: "",
      helpText: "How much effort the model spends on the picture. The higher tiers cost more and take longer.",
      enumValues: [
        { value: "", label: "(model default)" },
        ...tiers.map((tier) => ({ value: tier, label: QUALITY_LABELS[tier] ?? tier }))
      ]
    });
  }
  const dials = imageDials(model, entry?.supported_parameters);
  if (dials.steps) {
    fields.push({
      key: "num_inference_steps",
      label: "Inference Steps",
      type: "number",
      helpText: `More steps, more refinement, more time. ${describeDial(dials.steps)}`,
      default: dials.steps.default
    });
  }
  if (dials.guidance) {
    fields.push({
      key: "guidance_scale",
      label: "Guidance Scale",
      type: "number",
      helpText: `How closely the model is held to the prompt. Low wanders and invents; high obeys and stiffens. ${describeDial(dials.guidance)}`,
      default: dials.guidance.default
    });
  }
  fields.push({
    key: "lora_preset",
    label: "LoRA Preset",
    type: "string",
    helpText: "A named preset offered by this model's host, applied alongside whatever adapter you list below. Leave blank unless you have been given one.",
    appliesToModels: ["flux-lora"]
  });
  const tokenModels = NANOGPT_LORA_FAMILIES.filter((family) => family.support.supportsPrivateWeightsToken).map((family) => `${family.prefix}*`);
  fields.push({
    key: "hf_api_token",
    label: "HuggingFace Token (private weights)",
    type: "string",
    helpText: "Only needed when your LoRA lives behind a gated or private HuggingFace repository. It is sent to NanoGPT with the request, and only for the models that can use it.",
    appliesToModels: tokenModels
  });
  return {
    groups: [
      {
        title: "NanoGPT Image Options",
        helpText: "NanoGPT routes each request to the named model's own atelier, so these controls mean whatever that establishment takes them to mean \u2014 and the ones it has no use for are simply not offered. Sizes and the image count come from the model's own advertised capabilities where NanoGPT publishes them.",
        fields
      },
      ...listsLoras(entry) && !matchLoraFamily(model) ? [UNKNOWN_LORA_GROUP] : []
    ]
  };
}

// plugins/dist/qtap-plugin-nanogpt/embedding-provider.ts
var import_runtime5 = require("@quilltap/plugin-sdk/runtime");
function createNanoGPTEmbeddingProvider(baseUrl) {
  return (0, import_runtime5.createOpenAIStyleEmbeddingProvider)({
    providerName: "NanoGPT",
    pluginName: "qtap-plugin-nanogpt",
    baseUrl: baseUrl || NANOGPT_BASE_URL,
    listModels: {
      path: "/embedding-models",
      fallbackModelIds: STATIC_EMBEDDING_MODELS.map((m) => m.id)
    }
  });
}

// plugins/dist/qtap-plugin-nanogpt/moderation-provider.ts
var import_runtime6 = require("@quilltap/plugin-sdk/runtime");
var logger5 = (0, import_runtime6.createPluginLogger)("qtap-plugin-nanogpt:moderation");
function readFlag(value) {
  const word = String(value).toLowerCase();
  return word === "true" ? true : word === "false" ? false : void 0;
}
var moderationPlugin = {
  metadata: {
    providerName: "NANOGPT",
    displayName: "NanoGPT Moderation",
    description: "Content moderation via the NanoGPT moderation endpoint (billed per use)",
    abbreviation: "NGT"
  },
  config: {
    requiresApiKey: true,
    apiKeyLabel: "NanoGPT API Key",
    requiresBaseUrl: false,
    isFree: false
  },
  moderate: async (content, apiKey, baseUrl) => {
    const url = nanogptUrl("/moderations", baseUrl);
    logger5.debug("NanoGPT moderation request", { context: "moderationPlugin.moderate", url, chars: content.length });
    const deadline = (0, import_runtime6.callSignal)("moderation");
    let response;
    let data;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
          "User-Agent": (0, import_runtime6.getQuilltapUserAgent)()
        },
        body: JSON.stringify({ input: content }),
        signal: deadline
      });
      if (response.ok) data = await response.json();
    } catch (error) {
      if (error?.name === "TimeoutError") {
        const timeoutMs = (0, import_runtime6.callBudgetMs)("moderation");
        logger5.warn("NanoGPT moderation timed out", { context: "moderationPlugin.moderate", timeoutMs });
        throw new Error(`NanoGPT moderation did not answer within ${timeoutMs / 1e3} seconds`, { cause: error });
      }
      throw error;
    }
    if (!response.ok || !data) {
      const errorText = await response.text().catch(() => "Unknown error");
      logger5.error("NanoGPT moderation API error", {
        context: "moderationPlugin.moderate",
        status: response.status,
        error: errorText
      });
      throw new Error(`NanoGPT moderation API error (${response.status}): ${errorText}`);
    }
    const result = data.results?.[0];
    const names = /* @__PURE__ */ new Set([
      ...Object.keys(result?.categories ?? {}),
      ...Object.keys(result?.category_scores ?? {})
    ]);
    const answered = readFlag(result?.flagged);
    if (!result || answered === void 0 && names.size === 0) {
      logger5.warn("NanoGPT moderation returned no result", { context: "moderationPlugin.moderate" });
      throw new Error("NanoGPT moderation returned no result");
    }
    const categories = [];
    for (const category of names) {
      const flagged2 = readFlag(result.categories?.[category]) === true;
      const score = result.category_scores?.[category] ?? (flagged2 ? 1 : 0);
      categories.push({ category, flagged: flagged2, score });
    }
    const flagged = answered ?? categories.some((entry) => entry.flagged);
    logger5.debug("NanoGPT moderation complete", {
      context: "moderationPlugin.moderate",
      model: data.model,
      flagged,
      categoryCount: categories.length
    });
    return { flagged, categories };
  },
  // The usage route checks the key without paying for a moderation call.
  validateApiKey: (apiKey, baseUrl) => validateNanoGPTApiKey(apiKey, baseUrl)
};

// plugins/dist/qtap-plugin-nanogpt/index.ts
var logger6 = (0, import_runtime7.createPluginLogger)("qtap-plugin-nanogpt");
var NANOGPT_IMAGE_CONSTRAINTS = {
  maxImagesPerRequest: 1,
  supportedSizes: [
    "1024x1024",
    "768x1360",
    "1360x768",
    "880x1168",
    "1168x880",
    "1248x832",
    "832x1248",
    "1536x1024",
    "1024x1536"
  ],
  orientationSupport: {
    strategy: "size",
    portrait: { size: "832x1248", aspectRatio: "2:3", nominalWidth: 832, nominalHeight: 1248 },
    landscape: { size: "1248x832", aspectRatio: "3:2", nominalWidth: 1248, nominalHeight: 832 },
    square: { size: "1024x1024", aspectRatio: "1:1", nominalWidth: 1024, nominalHeight: 1024 }
  }
};
var metadata = {
  providerName: "NANOGPT",
  displayName: "NanoGPT",
  description: "NanoGPT pay-as-you-go gateway: chat, image generation, and embeddings behind one API key",
  abbreviation: "NGPT"
};
var config = {
  requiresApiKey: true,
  requiresBaseUrl: false,
  apiKeyLabel: "NanoGPT API Key"
};
var capabilities = {
  webSearch: true,
  toolUse: true
};
var attachmentSupport = {
  supportsAttachments: true,
  supportedMimeTypes: NANOGPT_SUPPORTED_IMAGE_MIME_TYPES,
  description: "Images (JPEG, PNG, GIF, WebP) \u2014 requires a vision-capable routed model",
  notes: "NanoGPT routes to hundreds of upstream models, so the plugin forwards images for any model and lets the host decide: attachments only reach a profile whose supportsImageUpload flag is set, and the describe-fallback substitutes text otherwise."
};
var messageFormat = {
  supportsNameField: true,
  supportedRoles: ["user", "assistant"],
  maxNameLength: 64
};
var cheapModels = {
  defaultModel: "openai/gpt-5-mini",
  recommendedModels: ["openai/gpt-5-mini", "openai/gpt-5-nano", "auto-model-basic"]
};
var optionsSchema = {
  groups: [
    {
      title: "NanoGPT Options",
      helpText: "NanoGPT routes each request to the named model's own establishment, so reasoning behaviour is ultimately the model's: `:thinking`-suffixed ids reason by default, and Reasoning Effort below asks any reasoning-capable model to think harder or not at all. Deliberations stream into the Salon's thinking fold (display only; never re-fed to the model). Reasoning tokens bill as output tokens \u2014 a generous effort on a verbose model is a generous invoice.",
      fields: [
        {
          key: "reasoning_effort",
          label: "Reasoning Effort",
          type: "enum",
          default: "",
          helpText: "Any value other than None switches reasoning on; None switches it off; (model default) leaves the decision to the model \u2014 a `:thinking` id thinks, the rest generally do not. Not every model exposes its reasoning text even when it reasons.",
          enumValues: [
            { value: "", label: "(model default)" },
            { value: "none", label: "None" },
            { value: "minimal", label: "Minimal" },
            { value: "low", label: "Low" },
            { value: "medium", label: "Medium" },
            { value: "high", label: "High" },
            { value: "xhigh", label: "XHigh" },
            { value: "max", label: "Max" }
          ]
        }
      ]
    },
    {
      title: "Sampling",
      helpText: "Finer dials than temperature for the open-weight models NanoGPT routes, most of which read them; the grander commercial houses politely ignore what they have no use for. Leave any of them blank and the model keeps its own counsel.",
      fields: [
        {
          key: "repetition_penalty",
          label: "Repetition Penalty",
          type: "number",
          helpText: "Discourages words already on the page. 1 is off; a little above 1 (say 1.05 to 1.15) curbs a model that has taken to repeating itself. Below 1 invites loops and misspellings."
        },
        {
          key: "frequency_penalty",
          label: "Frequency Penalty",
          type: "number",
          helpText: "From -2 to 2; 0 is off. Penalises a word more each time it recurs."
        },
        {
          key: "presence_penalty",
          label: "Presence Penalty",
          type: "number",
          helpText: "From -2 to 2; 0 is off. Penalises any word that has appeared at all, nudging the model toward fresh subjects."
        },
        {
          key: "top_k",
          label: "Top K",
          type: "number",
          helpText: "Considers only the K likeliest next words at each step. Smaller is steadier; larger is more adventurous."
        },
        {
          key: "min_p",
          label: "Min P",
          type: "number",
          helpText: "From 0 to 1. Discards any next word less likely than this fraction of the favourite \u2014 a tidy way to keep a warm temperature from wandering into nonsense."
        },
        {
          key: "seed",
          label: "Seed",
          type: "number",
          helpText: "A whole number that asks for the same roll of the dice each time. Honoured where the route supports it, and never a guarantee: a different upstream house deals a different hand."
        }
      ]
    },
    {
      title: "Web Search",
      helpText: 'These apply when "Use provider native web search" is ticked above: NanoGPT then looks things up before the model answers, and bills each search on top of the tokens \u2014 a fraction of a cent for most engines, several cents for a deep one.',
      fields: [
        {
          key: "webSearchProvider",
          label: "Search Engine",
          type: "enum",
          default: "",
          helpText: "NanoGPT's own choice is the model's native search where it has one (recent GPT models) and Linkup otherwise. Native asks for the model's own search outright, and fails on a model that has none.",
          enumValues: [
            { value: "", label: "(NanoGPT default)" },
            { value: "native", label: "Native (the model's own)" },
            { value: "linkup", label: "Linkup" },
            { value: "tavily", label: "Tavily" },
            { value: "brave", label: "Brave" },
            { value: "exa", label: "Exa" },
            { value: "kagi", label: "Kagi" },
            { value: "perplexity", label: "Perplexity" }
          ]
        },
        {
          key: "webSearchDepth",
          label: "Search Depth",
          type: "enum",
          default: "",
          helpText: "Deep reads further and costs more \u2014 about ten times as much on Linkup. Only Linkup, Tavily and Brave have a deep search; the other engines take no notice.",
          enumValues: [
            { value: "", label: "Standard" },
            { value: "deep", label: "Deep" }
          ]
        }
      ]
    },
    {
      title: "Prompt Caching",
      helpText: "NanoGPT's OpenAI- and Gemini-routed models cache repeated context on their own, gratis and automatic. Anthropic-routed (Claude) models want asking: switch this on and NanoGPT places the cache checkpoints itself, so a long-running conversation re-reads its history at a tenth the price. The ledger's honest caveat \u2014 writing the cache costs a premium over plain input (1.25x for the five-minute shelf, 2x for the hour), so the savings arrive from the second turn onward. Mind the subscription, too: NanoGPT bills an explicitly cached request pay-as-you-go, outside any subscription that would otherwise cover the model.",
      fields: [
        {
          key: "enablePromptCaching",
          label: "Enable Prompt Caching",
          type: "boolean",
          default: false,
          helpText: "Applies to Anthropic-routed (Claude) models; other routes ignore it and carry on with their own implicit caching."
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
var plugin = (0, import_runtime7.defineProvider)({
  pluginName: "qtap-plugin-nanogpt",
  metadata,
  config,
  icon: {
    viewBox: "0 0 24 24",
    paths: [
      // Ring and nucleus — a nod at the "nano" in NanoGPT
      {
        d: "M12 4a8 8 0 110 16 8 8 0 010-16zm0 2.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11z",
        fill: "currentColor"
      },
      {
        d: "M12 10a2 2 0 110 4 2 2 0 010-4z",
        fill: "currentColor"
      }
    ]
  },
  provider: () => new NanoGPTProvider(),
  /**
   * Added to the live /models list so the chat picker keeps working if
   * NanoGPT omits a flagship name, and answered alone if listing fails. The
   * provider keeps the curated image models out of the live list.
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
     * The host needs the answer to pick the multi-character turn anchor —
     * several of the model families NanoGPT routes (DeepSeek's among them)
     * refuse a synthetic `[Name]` prefill mid-thinking (bug 85). Any effort
     * other than `none` requests reasoning; `(model default)` — the empty
     * string — falls through to the selected model's `thinksByDefault` habit
     * (the `:thinking`-suffixed catalogue entries).
     */
    thinkingTurnRule: {
      optionKey: "reasoning_effort",
      enabledValues: ["minimal", "low", "medium", "high", "xhigh", "max"],
      disabledValues: ["none"]
    },
    getModelCatalog: async (apiKey, baseUrl) => {
      logger6.debug("Fetching NanoGPT model catalog", { context: "plugin.getModelCatalog" });
      const catalog = await fetchNanoGPTModelCatalog(apiKey, baseUrl);
      logger6.debug("NanoGPT model catalog ready", {
        context: "plugin.getModelCatalog",
        count: catalog.length
      });
      return catalog;
    },
    getModelInfo: () => STATIC_MODELS,
    // NanoGPT's API is OpenAI-compatible, so tools are passed through verbatim.
    tools: { format: "openai" }
  },
  image: {
    createProvider: () => new NanoGPTImageProvider(),
    getConstraints: () => NANOGPT_IMAGE_CONSTRAINTS,
    /**
     * Image models with their LoRA capabilities. Only a family whose wire
     * dialect is in the static table declares `loraSupport`. For most models
     * NanoGPT's listing has only a `lora` tag, which cannot say which
     * spelling a model wants, and declaring support on it would offer
     * adapters that are never sent.
     */
    getModels: () => STATIC_IMAGE_MODELS,
    /**
     * Image-profile options, built per model from the cached detailed catalog:
     * the size list is the model's own advertised resolutions, the image count
     * its own `max_images`, and the diffusion dials appear only for the
     * open-weight families that read them.
     */
    getOptionsSchema: (context) => getNanoGPTImageOptionsSchema(context?.modelName)
  },
  embedding: {
    createProvider: (baseUrl) => createNanoGPTEmbeddingProvider(baseUrl),
    getModels: () => STATIC_EMBEDDING_MODELS
  }
});
var qtap_plugin_nanogpt_default = plugin;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  moderationPlugin,
  plugin
});
