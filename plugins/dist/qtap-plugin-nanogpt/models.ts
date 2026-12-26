/**
 * Static NanoGPT model catalogs.
 *
 * NanoGPT is a pay-as-you-go gateway routing to 600+ chat models, 200+ image
 * models, and two dozen embedding models, so these lists are deliberately
 * curated fallbacks rather than a mirror of the catalog. The live endpoints
 * (`/api/v1/models`, `/api/v1/image-models`, `/api/v1/embedding-models`) are
 * always preferred; the statics keep the pickers working when NanoGPT is
 * unreachable and guarantee the flagship names appear even if the live list
 * omits one.
 *
 * The `auto-model*` ids are NanoGPT's own routing meta-models and are the
 * most stable ids the service offers — provider-prefixed ids come and go with
 * upstream releases.
 */

import type { ModelInfo, EmbeddingModelInfo, ImageGenerationModelInfo } from '@quilltap/plugin-sdk';
import { NANOGPT_LORA_FAMILIES } from './image-loras';

/**
 * NanoGPT's OpenAI-compatible gateway root. The single source of truth: the
 * chat, image and embedding providers all import it from here, so they cannot
 * drift apart.
 *
 * This is the direct API host. The website host (`nano-gpt.com`) serves the
 * same routes behind an edge that turns away request bodies over about
 * 4.5 MB; the direct host takes 32 MiB, which a turn carrying several
 * pictures and a long history can need.
 */
export const NANOGPT_BASE_URL = 'https://api.nano-gpt.com/api/v1';

/** A route under the gateway root, or under a profile's own Base URL when it names one. */
export function nanogptUrl(path: string, baseUrl?: string): string {
  return `${(baseUrl || NANOGPT_BASE_URL).replace(/\/$/, '')}${path}`;
}

export const STATIC_MODELS: ModelInfo[] = [
  {
    id: 'auto-model',
    name: 'Auto Model (NanoGPT routing)',
    contextWindow: 131072,
    maxOutputTokens: 16384,
    supportsImages: false,
    supportsTools: true,
  },
  {
    id: 'auto-model-basic',
    name: 'Auto Model — Basic',
    contextWindow: 131072,
    maxOutputTokens: 16384,
    supportsImages: false,
    supportsTools: true,
  },
  {
    id: 'auto-model-premium',
    name: 'Auto Model — Premium',
    contextWindow: 131072,
    maxOutputTokens: 16384,
    supportsImages: false,
    supportsTools: true,
  },
  {
    id: 'openai/gpt-5.2',
    name: 'GPT-5.2 (via NanoGPT)',
    contextWindow: 128000,
    maxOutputTokens: 16384,
    supportsImages: false,
    supportsTools: true,
  },
  {
    id: 'openai/gpt-5-mini',
    name: 'GPT-5 Mini (via NanoGPT)',
    contextWindow: 128000,
    maxOutputTokens: 16384,
    supportsImages: false,
    supportsTools: true,
  },
  {
    id: 'openai/gpt-5-nano',
    name: 'GPT-5 Nano (via NanoGPT)',
    contextWindow: 128000,
    maxOutputTokens: 16384,
    supportsImages: false,
    supportsTools: true,
  },
  {
    id: 'anthropic/claude-sonnet-5',
    name: 'Claude Sonnet 5 (via NanoGPT)',
    contextWindow: 200000,
    maxOutputTokens: 64000,
    supportsImages: false,
    supportsTools: true,
  },
  // NanoGPT's `:thinking` model-id suffix selects a model's reasoning
  // variant, which reasons without being asked. `thinksByDefault` tells the
  // host so, keeping the multi-character `[Name]` prefill off such a profile
  // (bug 85's lesson). Only catalogued ids get this habit — an uncatalogued
  // `X:thinking` pick relies on the profile's explicit Reasoning Effort
  // option instead, which always outranks the habit.
  {
    id: 'anthropic/claude-sonnet-5:thinking',
    name: 'Claude Sonnet 5 — Thinking (via NanoGPT)',
    contextWindow: 200000,
    maxOutputTokens: 64000,
    supportsImages: false,
    supportsTools: true,
    supportsThinking: true,
    thinksByDefault: true,
  },
  {
    id: 'google/gemini-3.1-pro-preview',
    name: 'Gemini 3.1 Pro Preview (via NanoGPT)',
    contextWindow: 1048576,
    maxOutputTokens: 65536,
    supportsImages: false,
    supportsTools: true,
  },
  {
    id: 'moonshotai/kimi-k3',
    name: 'Kimi K3 (via NanoGPT)',
    contextWindow: 262144,
    maxOutputTokens: 32768,
    supportsImages: false,
    supportsTools: true,
  },
];

export const STATIC_MODEL_IDS: string[] = STATIC_MODELS.map((m) => m.id);

/**
 * Curated image-generation models: the documented flagships, plus one entry
 * per LoRA-capable family so the profile editor can offer adapters before the
 * live catalog has ever been fetched.
 *
 * The LoRA entries are generated from the dialect table rather than repeated
 * here — the table is already the single source of truth for which families
 * take adapters and how many, and a second hand-maintained copy would drift
 * the first time a family's cap changed.
 */
const FLAGSHIP_IMAGE_MODELS: ImageGenerationModelInfo[] = [
  { id: 'hidream', name: 'HiDream (NanoGPT default)' },
  { id: 'flux-2-flash', name: 'FLUX.2 Flash' },
  { id: 'flux-2-dev', name: 'FLUX.2 Dev' },
  { id: 'flux-2-pro', name: 'FLUX.2 Pro' },
  { id: 'recraft-v3', name: 'Recraft V3' },
  { id: 'gpt-image-2', name: 'GPT Image 2' },
];

/**
 * Human-readable names for the LoRA families. Keyed by the same prefix the
 * dialect table uses, so a family added there without a name here still
 * appears — labelled by its id rather than silently missing.
 */
const LORA_FAMILY_NAMES: Record<string, string> = {
  'flux-2-dev-lora': 'FLUX.2 Dev LoRA',
  'flux-2-klein-4b': 'FLUX.2 Klein 4B',
  'flux-2-klein-9b': 'FLUX.2 Klein 9B',
  'wavespeed-ai/flux-2-klein-base-4b': 'FLUX.2 Klein Base 4B (WaveSpeed)',
  'wavespeed-ai/flux-2-klein-base-9b': 'FLUX.2 Klein Base 9B (WaveSpeed)',
  'z-image-turbo-lora': 'Z-Image Turbo LoRA',
  'wavespeed-ai/krea-v2/turbo-lora': 'Krea V2 Turbo LoRA (WaveSpeed)',
  'flux-2-klein-base-4b/text-to-image-lora': 'FLUX.2 Klein Base 4B LoRA',
  'flux-2-klein-base-4b/edit-lora': 'FLUX.2 Klein Base 4B LoRA (edit)',
  'flux-2-klein-base-9b/text-to-image-lora': 'FLUX.2 Klein Base 9B LoRA',
  'flux-2-klein-base-9b/edit-lora': 'FLUX.2 Klein Base 9B LoRA (edit)',
  'krea-v2/turbo-lora': 'Krea V2 Turbo LoRA',
  'krea/v3/lora': 'Krea 3 LoRA',
  'qwen-image-2.1/text-to-image-lora': 'Qwen Image 2.1 LoRA',
  'qwen-image-2.1/edit-lora': 'Qwen Image 2.1 LoRA (edit)',
  'anima/text-to-image-lora': 'Anima LoRA',
  'moss-image/text-to-image-lora': 'MOSS Image LoRA',
  'p-h3-image': 'P-H3 Image',
  'blackforestlabs/flux-3/klein/text-to-image': 'FLUX.3 Klein',
  'blackforestlabs/flux-3/klein/edit-image': 'FLUX.3 Klein (edit)',
  'blackforestlabs/flux-3/klein/base/text-to-image': 'FLUX.3 Klein Base',
  'blackforestlabs/flux-3/klein/base/edit-image': 'FLUX.3 Klein Base (edit)',
  'minimax-h3/text-to-image': 'MiniMax H3 Image',
  'minimax-h3/image-edit': 'MiniMax H3 Image (edit)',
  'pruna-ai/p-image/text-to-image-lora': 'Pruna P-Image LoRA (text to image)',
  'pruna-ai/p-image/edit-lora': 'Pruna P-Image LoRA (edit)',
  'flux-lora': 'FLUX LoRA (fal)',
};

export const STATIC_IMAGE_MODELS: ImageGenerationModelInfo[] = [
  ...FLAGSHIP_IMAGE_MODELS,
  ...NANOGPT_LORA_FAMILIES.map((family) => ({
    id: family.prefix,
    name: LORA_FAMILY_NAMES[family.prefix] ?? family.prefix,
    description: `Takes up to ${family.support.maxLoras} LoRA ${
      family.support.maxLoras === 1 ? 'adapter' : 'adapters'
    }.`,
    loraSupport: family.support,
  })),
];

/**
 * Curated image-generation model ids to offer. The image provider unions these
 * with the live `/api/v1/image-models` listing; `hidream` is also NanoGPT's own
 * server-side default when a request omits the model. A retired LoRA family is
 * left out: its entry above only says what a saved profile's model takes, and
 * the host offers none that this list lacks.
 */
export const STATIC_IMAGE_MODEL_IDS: string[] = STATIC_IMAGE_MODELS
  .map((m) => m.id)
  .filter((id) => !NANOGPT_LORA_FAMILIES.some((family) => family.retired && family.prefix === id));

/**
 * Curated embedding models with their published dimensions, mirrored from
 * NanoGPT's `/api/v1/embedding-models` listing.
 */
export const STATIC_EMBEDDING_MODELS: EmbeddingModelInfo[] = [
  {
    id: 'text-embedding-3-small',
    name: 'Text Embedding 3 Small',
    dimensions: 1536,
    description: 'OpenAI, routed through NanoGPT. Cost-effective default; supports dimension reduction.',
  },
  {
    id: 'text-embedding-3-large',
    name: 'Text Embedding 3 Large',
    dimensions: 3072,
    description: 'OpenAI, routed through NanoGPT. Highest accuracy; supports dimension reduction.',
  },
  {
    id: 'BAAI/bge-m3',
    name: 'BGE-M3',
    dimensions: 1024,
    description: 'Multilingual BAAI model with an 8K-token input window.',
  },
  {
    id: 'Qwen/Qwen3-Embedding-0.6B',
    name: 'Qwen3 Embedding 0.6B',
    dimensions: 1024,
    description: 'Compact Qwen3 embedder with an 8K-token input window.',
  },
  {
    id: 'Qwen/Qwen3-Embedding-4B',
    name: 'Qwen3 Embedding 4B',
    dimensions: 2560,
    description: 'Mid-sized Qwen3 embedder.',
  },
  {
    id: 'qwen/qwen3-embedding-8b',
    name: 'Qwen3 Embedding 8B',
    dimensions: 4096,
    description: 'Large Qwen3 embedder with a 32K-token input window.',
  },
  {
    id: 'BAAI/bge-large-en-v1.5',
    name: 'BGE Large (English) v1.5',
    dimensions: 1024,
    description: 'English-only BAAI model with a 512-token input window.',
  },
  {
    id: 'text-embedding-ada-002',
    name: 'Text Embedding Ada 002',
    dimensions: 1536,
    description: 'OpenAI\'s older embedder, routed through NanoGPT. Kept for stores already embedded with it.',
  },
  {
    id: 'gemini-embedding-001',
    name: 'Gemini Embedding 001',
    dimensions: 3072,
    description: 'Google embedding model routed through NanoGPT.',
  },
];
