/**
 * OpenRouter Provider Plugin for Quilltap
 * Main entry point that exports the plugin configuration
 *
 * This plugin provides:
 * - Chat completion using 100+ models including GPT-4, Claude, Gemini, Llama, Mistral and more
 * - Image generation using various available models
 * - Text embeddings using multiple embedding models
 * - Function calling / tool use (model-dependent)
 * - Cost-aware model selection with real-time pricing
 * - Access to cutting-edge and open-source models
 */

import type {
  EmbeddingModelInfo,
  ImageGenerationModelInfo,
  ImageOrientationSupport,
  ProviderOptionsSchema,
} from '@quilltap/plugin-sdk';
import { createPluginLogger, defineProvider } from '@quilltap/plugin-sdk/runtime';
import { OpenRouterProvider, SUPPORTED_IMAGE_MIME_TYPES } from './provider';
import { fetchOpenRouterModelCatalog } from './model-catalog';
import { createOpenRouterEmbeddingProvider } from './embedding-provider';
import { OpenRouterImageProvider } from './image-provider';

const logger = createPluginLogger('qtap-plugin-openrouter');

/**
 * Plugin metadata configuration
 */
const metadata = {
  providerName: 'OPENROUTER',
  displayName: 'OpenRouter',
  description:
    'OpenRouter provides access to 100+ models including GPT-4, Claude, Gemini, Llama and more with unified pricing',
  abbreviation: 'ORT',
} as const;

/**
 * Configuration requirements
 */
const config = {
  requiresApiKey: true,
  requiresBaseUrl: false,
  apiKeyLabel: 'OpenRouter API Key',
} as const;

/**
 * What the chat provider supports beyond plain chat. The parts the plugin
 * exports (text, image and embedding) say what it offers.
 */
const capabilities = {
  webSearch: true,
  toolUse: false,
} as const;

/**
 * File attachment support
 *
 * The plugin registry reads this declaration, and every image-transport
 * decision in the host (`providerCanTransportImages`, the describe-fallback,
 * the image-description-profile guard) turns on it. It therefore has to
 * describe what `provider.ts` actually puts on the wire, not a conservative
 * guess: the MIME list is imported from there so the two cannot drift (bug
 * 97 — the pre-vision `false` outlived the bug-45 fix that taught the
 * provider to serialise `image_url` parts).
 *
 * Model-dependence is still real, and is still the host's call: attachments
 * only reach a profile whose `supportsImageUpload` flag is set, and the
 * describe-fallback substitutes text otherwise.
 */
const attachmentSupport = {
  supportsAttachments: true as const,
  supportedMimeTypes: SUPPORTED_IMAGE_MIME_TYPES,
  description: 'Images (JPEG, PNG, GIF, WebP) — requires a vision-capable routed model',
  notes:
    'OpenRouter proxies to 100+ models with varying capabilities. The plugin forwards images for any model and lets the host decide: attachments only reach a profile whose "Supports image attachments" flag is set, and the describe-fallback substitutes text otherwise.',
};

/**
 * Message format support for multi-character chats
 * OpenRouter is conservative - name support varies by underlying model
 */
const messageFormat = {
  supportsNameField: false,
  supportedRoles: [] as ('user' | 'assistant')[],
};

/**
 * Cheap model configuration for background tasks
 */
const cheapModels = {
  defaultModel: 'openai/gpt-4o-mini',
  recommendedModels: [
    'openai/gpt-4o-mini',
    'anthropic/claude-3-haiku',
    'google/gemini-2.0-flash',
    'mistralai/mistral-7b-instruct',
  ],
};

/**
 * Connection-profile options schema rendered by the Quilltap host.
 * Flat keys map 1:1 to the `profileParameters` blob; the provider's
 * `resolveProviderPrefs` helper translates them into OpenRouter's wire
 * shape (`provider.dataCollection`, etc.). The legacy nested
 * `providerPreferences` shape on older profiles still works.
 */
const optionsSchema: ProviderOptionsSchema = {
  groups: [
    {
      title: 'OpenRouter Options',
      fields: [
        {
          key: 'enableZDR',
          label: 'Enable Zero Data Retention (ZDR)',
          helpText:
            'Providers will not store or log your prompts and responses.',
          type: 'boolean',
          default: false,
        },
        {
          key: 'useCustomModel',
          label: 'Use Custom Model ID',
          helpText:
            'Enter an arbitrary model ID not in the fetched list.',
          type: 'boolean',
          default: false,
          affects: 'modelInput',
        },
        {
          key: 'fallbackModels',
          label: 'Fallback Models (max 2)',
          type: 'multi-enum',
          multiEnumSource: 'fetchedModels',
          max: 2,
          default: [],
        },
      ],
    },
    {
      title: 'Prompt Caching',
      helpText:
        'OpenAI, Gemini, DeepSeek, Grok, Moonshot and their kin cache repeated context on their own, and Quilltap keeps each character on the same upstream so the shelf stays warm. Claude wants asking: switch this on and OpenRouter places the cache checkpoint itself, advancing it as the conversation grows, so a long-running chat re-reads its history at a tenth the price. The ledger\'s honest caveat: writing the cache costs a premium over plain input (1.25x for the five-minute shelf, 2x for the hour), so the savings arrive from the second turn onward. Pinning a provider order in the profile also switches off OpenRouter\'s cache-keeping stickiness.',
      fields: [
        {
          key: 'enablePromptCaching',
          label: 'Enable Prompt Caching',
          type: 'boolean',
          default: false,
          helpText:
            'Applies to Anthropic (Claude) models; other models ignore it and carry on with their own automatic caching.',
        },
        {
          key: 'cacheTTL',
          label: 'Cache Duration',
          type: 'enum',
          default: '5m',
          enumValues: [
            { value: '5m', label: '5 minutes (1.25x write cost)' },
            { value: '1h', label: '1 hour (2x write cost)' },
          ],
          showIf: { field: 'enablePromptCaching', equals: true },
        },
      ],
    },
  ],
};

/**
 * The OpenRouter provider plugin: chat over Chat Completions, image
 * generation and embeddings, all for 100+ routed models. `defineProvider`
 * fills in the key check, the model list and the tool hooks.
 */
export const plugin = defineProvider({
  pluginName: 'qtap-plugin-openrouter',
  metadata,
  config,

  icon: {
    viewBox: '0 0 24 24',
    paths: [
      { d: 'M12 2L2 12l10 10 10-10L12 2zm0 3.5L19.5 12 12 19.5 4.5 12 12 5.5z', fill: 'currentColor', fillRule: 'evenodd' },
    ],
  },

  provider: () => new OpenRouterProvider(),

  text: {
    capabilities,
    attachmentSupport,
    messageFormat,
    charsPerToken: 3.5,
    cheapModels,
    defaultContextWindow: 128000,

    /**
     * Connection-profile options schema rendered by the host's profile editor.
     */
    getProviderOptionsSchema: () => optionsSchema,

    /**
     * Live, detailed text-model catalog (context, output cap, tools, images,
     * reasoning) as OpenRouter serves it. Throws on failure; the host caches.
     */
    getModelCatalog: async (apiKey: string, _baseUrl?: string) => {
      logger.debug('Fetching OpenRouter model catalog', { context: 'plugin.getModelCatalog' });
      const catalog = await fetchOpenRouterModelCatalog(apiKey);
      logger.debug('OpenRouter model catalog ready', {
        context: 'plugin.getModelCatalog',
        count: catalog.length,
      });
      return catalog;
    },

    /**
     * Static information about popular OpenRouter models.
     */
    getModelInfo: () => {
      return [
        {
          id: 'openai/gpt-4-turbo',
          name: 'OpenAI GPT-4 Turbo',
          contextWindow: 128000,
          maxOutputTokens: 4096,
          supportsImages: true,
          supportsTools: true,
        },
        {
          id: 'anthropic/claude-3-opus',
          name: 'Anthropic Claude 3 Opus',
          contextWindow: 200000,
          maxOutputTokens: 4096,
          supportsImages: true,
          supportsTools: true,
        },
        {
          id: 'anthropic/claude-3-sonnet',
          name: 'Anthropic Claude 3 Sonnet',
          contextWindow: 200000,
          maxOutputTokens: 4096,
          supportsImages: true,
          supportsTools: true,
        },
        {
          id: 'google/gemini-pro-1.5',
          name: 'Google Gemini 1.5 Pro',
          contextWindow: 1000000,
          maxOutputTokens: 8192,
          supportsImages: true,
          supportsTools: true,
        },
        {
          id: 'meta-llama/llama-2-70b-chat',
          name: 'Meta Llama 2 70B Chat',
          contextWindow: 4096,
          maxOutputTokens: 2048,
          supportsImages: false,
          supportsTools: false,
        },
        {
          id: 'mistralai/mistral-7b-instruct',
          name: 'Mistral 7B Instruct',
          contextWindow: 8192,
          maxOutputTokens: 4096,
          supportsImages: false,
          supportsTools: false,
        },
      ];
    },

    /**
     * OpenRouter uses the OpenAI tool format. It routes to any model, so every
     * XML form a model might write a tool call in is read.
     */
    tools: { format: 'openai' },
  },

  image: {
    createProvider: () => new OpenRouterImageProvider(),

    /**
     * Static information about popular OpenRouter image generation models.
     */
    getModels: (): ImageGenerationModelInfo[] => {
      // OpenRouter passes an aspect_ratio through to the underlying model.
      // Portrait → 3:4, landscape → 16:9, square → 1:1.
      const aspectOrientation: ImageOrientationSupport = {
        strategy: 'aspectRatio',
        portrait: { aspectRatio: '3:4' },
        landscape: { aspectRatio: '16:9' },
        square: { aspectRatio: '1:1' },
      };
      return [
        {
          id: 'google/gemini-2.0-flash-exp:free',
          name: 'Gemini 2.0 Flash Experimental (Free)',
          supportedAspectRatios: ['1:1', '3:4', '4:3', '9:16', '16:9'],
          orientationSupport: aspectOrientation,
          description:
            'Free experimental Gemini 2.0 model with image generation capabilities',
        },
        {
          id: 'google/gemini-2.5-flash-preview-05-20',
          name: 'Gemini 2.5 Flash Preview',
          supportedAspectRatios: ['1:1', '3:4', '4:3', '9:16', '16:9'],
          orientationSupport: aspectOrientation,
          description:
            'Fast preview model with state-of-the-art image generation',
        },
        {
          id: 'google/gemini-2.5-flash-preview-native-image',
          name: 'Gemini 2.5 Flash Native Image',
          supportedAspectRatios: ['1:1', '3:4', '4:3', '9:16', '16:9'],
          orientationSupport: aspectOrientation,
          description:
            'Native image generation variant of Gemini 2.5 Flash',
        },
        {
          id: 'google/gemini-3-pro-image-preview',
          name: 'Nano Banana Pro (Gemini 3 Pro Image)',
          supportedAspectRatios: ['1:1', '3:4', '4:3', '9:16', '16:9', '21:9'],
          orientationSupport: aspectOrientation,
          description:
            'Advanced image generation with fine-grained creative controls, 2K/4K output support',
        },
      ];
    },

  },

  embedding: {
    createProvider: () => createOpenRouterEmbeddingProvider(),

    /**
     * Static information about popular OpenRouter embedding models.
     */
    getModels: (): EmbeddingModelInfo[] => {
      return [
        {
          id: 'openai/text-embedding-3-small',
          name: 'OpenAI Text Embedding 3 Small',
          dimensions: 1536,
          description: 'OpenAI small embedding model, efficient for most use cases',
        },
        {
          id: 'openai/text-embedding-3-large',
          name: 'OpenAI Text Embedding 3 Large',
          dimensions: 3072,
          description: 'OpenAI large embedding model for highest quality',
        },
        {
          id: 'openai/text-embedding-ada-002',
          name: 'OpenAI Ada 002',
          dimensions: 1536,
          description: 'OpenAI legacy embedding model',
        },
        {
          id: 'cohere/embed-english-v3.0',
          name: 'Cohere Embed English v3',
          dimensions: 1024,
          description: 'Cohere English embedding model',
        },
        {
          id: 'cohere/embed-multilingual-v3.0',
          name: 'Cohere Embed Multilingual v3',
          dimensions: 1024,
          description: 'Cohere multilingual embedding model',
        },
        {
          id: 'voyage/voyage-large-2',
          name: 'Voyage Large 2',
          dimensions: 1536,
          description: 'Voyage AI large embedding model',
        },
        {
          id: 'voyage/voyage-code-2',
          name: 'Voyage Code 2',
          dimensions: 1536,
          description: 'Voyage AI embedding model optimized for code',
        },
      ];
    },

  },
});

export default plugin;
