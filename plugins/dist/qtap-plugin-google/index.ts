/**
 * Google Gemini Provider Plugin for Quilltap
 * Main entry point that exports the plugin configuration
 *
 * This plugin provides:
 * - Chat completion using Gemini, Gemini 2.0, and other Google models
 * - Vision capabilities (image analysis)
 * - Image generation using Imagen models and Gemini image generation
 * - Function calling / tool use
 * - Web search integration via Google Search
 */

import type {
  ImageGenerationModelInfo,
  ImageOrientationSupport,
  ProviderOptionsSchema,
} from '@quilltap/plugin-sdk';
import { createPluginLogger, defineProvider } from '@quilltap/plugin-sdk/runtime';
import { GoogleProvider } from './provider';
import { fetchGoogleModelCatalog } from './model-catalog';
import { GoogleImagenProvider } from './image-provider';

const logger = createPluginLogger('qtap-plugin-google');

/**
 * Plugin metadata configuration
 */
const metadata = {
  providerName: 'GOOGLE',
  displayName: 'Google Gemini',
  description: 'Google Gemini models including text and image generation via Generative AI API',
  abbreviation: 'GGL',
  // Legacy provider names that map to this provider for backward compatibility
  legacyNames: ['GOOGLE_IMAGEN'] as string[],
} as const;

/**
 * Configuration requirements
 */
const config = {
  requiresApiKey: true,
  requiresBaseUrl: false,
  apiKeyLabel: 'Google Generative AI API Key',
} as const;

/**
 * What the chat provider supports beyond plain chat. The parts the plugin
 * exports (text and image) say what it offers.
 */
const capabilities = {
  webSearch: true,
  toolUse: false,
} as const;

/**
 * File attachment support
 */
const attachmentSupport = {
  supportsAttachments: true as const,
  supportedMimeTypes: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as string[],
  description: 'Images only (JPEG, PNG, GIF, WebP)',
  notes: 'Images are supported in Gemini models for vision analysis',
  maxBase64Size: 20 * 1024 * 1024, // 20MB - Google's API limit for images
};

/**
 * Message format support for multi-character chats
 * Google does NOT support the name field in messages
 */
const messageFormat = {
  supportsNameField: false,
  supportedRoles: [] as ('user' | 'assistant')[],
};

/**
 * Cheap model configuration for background tasks
 */
const cheapModels = {
  defaultModel: 'gemini-2.5-flash',
  recommendedModels: ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-3-flash-preview'],
};

/**
 * Image-profile options: the fields the host's hand-written image panel
 * offered for Google, so that panel can be retired. The host lifts
 * `aspectRatio` and `negativePrompt` onto the named `ImageGenParams` fields.
 */
const imageOptionsSchema: ProviderOptionsSchema = {
  groups: [
    {
      title: 'Google Image Options',
      fields: [
        {
          key: 'aspectRatio',
          label: 'Default Aspect Ratio',
          type: 'enum',
          default: '1:1',
          helpText: 'Default aspect ratio for image generation',
          enumValues: [
            { value: '1:1', label: 'Square (1:1)' },
            { value: '16:9', label: 'Landscape (16:9)' },
            { value: '9:16', label: 'Portrait (9:16)' },
            { value: '4:3', label: 'Standard (4:3)' },
            { value: '3:2', label: 'Photo (3:2)' },
          ],
        },
        {
          key: 'negativePrompt',
          label: 'Default Negative Prompt',
          type: 'string',
          helpText: 'Things to avoid in generated images',
        },
      ],
    },
  ],
};

/**
 * The Google provider plugin: Gemini chat, and image generation with Imagen
 * and the Gemini image models. `defineProvider` fills in the key check, the
 * model list and the tool hooks.
 */
export const plugin = defineProvider({
  pluginName: 'qtap-plugin-google',
  metadata,
  config,

  icon: {
    viewBox: '0 0 24 24',
    paths: [
      { d: 'M12 2c0 5.523-4.477 10-10 10 5.523 0 10 4.477 10 10 0-5.523 4.477-10 10-10-5.523 0-10-4.477-10-10z', fill: 'currentColor' },
    ],
  },

  provider: () => new GoogleProvider(),

  text: {
    capabilities,
    attachmentSupport,
    messageFormat,
    charsPerToken: 3.8, // Google uses SentencePiece tokenizer, slightly more efficient
    cheapModels,
    defaultContextWindow: 1000000,

    /**
     * Live, detailed text-model list (context window, output limit, thinking).
     * Throws on failure so the host does not cache a partial list.
     */
    getModelCatalog: async (apiKey: string, _baseUrl?: string) => {
      logger.debug('Fetching Google model catalog', { context: 'plugin.getModelCatalog' });
      return fetchGoogleModelCatalog(apiKey);
    },

    /**
     * Static model information, without API calls. Use the live model list
     * for what a key can reach.
     */
    getModelInfo: () => {
      return [
        // Gemini 3 models (latest thinking/reasoning models)
        {
          id: 'gemini-3-flash-preview',
          name: 'Gemini 3 Flash (Preview)',
          contextWindow: 1000000,
          maxOutputTokens: 8192,
          supportsImages: true,
          supportsTools: true,
        },
        {
          id: 'gemini-3-pro-preview',
          name: 'Gemini 3 Pro (Preview)',
          contextWindow: 1000000,
          maxOutputTokens: 8192,
          supportsImages: true,
          supportsTools: true,
        },
        // Gemini 2.5 models
        {
          id: 'gemini-2.5-flash',
          name: 'Gemini 2.5 Flash',
          contextWindow: 1000000,
          maxOutputTokens: 8192,
          supportsImages: true,
          supportsTools: true,
        },
        {
          id: 'gemini-2.5-flash-lite',
          name: 'Gemini 2.5 Flash Lite',
          contextWindow: 1000000,
          maxOutputTokens: 8192,
          supportsImages: true,
          supportsTools: true,
        },
        {
          id: 'gemini-2.5-pro',
          name: 'Gemini 2.5 Pro',
          contextWindow: 1000000,
          maxOutputTokens: 8192,
          supportsImages: true,
          supportsTools: true,
        },
        // Image generation models
        {
          id: 'gemini-2.5-flash-image',
          name: 'Gemini 2.5 Flash Image',
          contextWindow: 1000000,
          maxOutputTokens: 8192,
          supportsImages: true,
          supportsTools: false,
        },
        {
          id: 'gemini-3-pro-image-preview',
          name: 'Gemini 3 Pro Image (Preview)',
          contextWindow: 65536,
          maxOutputTokens: 32768,
          supportsImages: true,
          supportsTools: false,
        },
        // Imagen models (use predict API)
        {
          id: 'imagen-4',
          name: 'Imagen 4',
          contextWindow: 0,
          maxOutputTokens: 0,
          supportsImages: false,
          supportsTools: false,
        },
        {
          id: 'imagen-4-fast',
          name: 'Imagen 4 Fast',
          contextWindow: 0,
          maxOutputTokens: 0,
          supportsImages: false,
          supportsTools: false,
        },
      ];
    },

    /**
     * Google's function-declaration format; Gemini sometimes writes a tool
     * call out as `<tool_use>` text instead.
     */
    tools: { format: 'google', textMarkers: 'tool-use' },
  },

  image: {
    createProvider: () => new GoogleImagenProvider(),

    getOptionsSchema: (): ProviderOptionsSchema => imageOptionsSchema,

    /**
     * Static information about Google's image generation models.
     */
    getModels: (): ImageGenerationModelInfo[] => {
      // All Google image models take an aspect_ratio. Portrait → 3:4 (avatar-
      // friendly framing); landscape → 16:9 (cinematic backgrounds); square → 1:1.
      const aspectOrientation: ImageOrientationSupport = {
        strategy: 'aspectRatio',
        portrait: { aspectRatio: '3:4' },
        landscape: { aspectRatio: '16:9' },
        square: { aspectRatio: '1:1' },
      };
      return [
        // Gemini image generation models (use generateContent API)
        {
          id: 'gemini-2.5-flash-image',
          name: 'Gemini 2.5 Flash Image',
          supportedAspectRatios: [
            '1:1',
            '2:3',
            '3:2',
            '3:4',
            '4:3',
            '4:5',
            '5:4',
            '9:16',
            '16:9',
            '21:9',
          ],
          orientationSupport: aspectOrientation,
          description:
            'Fast, efficient model for general image generation with text rendering',
        },
        {
          id: 'gemini-3-pro-image-preview',
          name: 'Gemini 3 Pro Image (Preview)',
          supportedAspectRatios: [
            '1:1',
            '2:3',
            '3:2',
            '3:4',
            '4:3',
            '4:5',
            '5:4',
            '9:16',
            '16:9',
            '21:9',
          ],
          orientationSupport: aspectOrientation,
          description:
            'Advanced image generation with reasoning, fine-grained creative controls, 2K/4K output, up to 14 reference images',
        },
        // Imagen models (use predict API via GoogleImagenProvider)
        {
          id: 'imagen-4',
          name: 'Imagen 4',
          supportedAspectRatios: ['1:1', '3:4', '4:3', '9:16', '16:9'],
          orientationSupport: aspectOrientation,
          description: 'High-quality image generation with Imagen 4',
        },
        {
          id: 'imagen-4-fast',
          name: 'Imagen 4 Fast',
          supportedAspectRatios: ['1:1', '3:4', '4:3', '9:16', '16:9'],
          orientationSupport: aspectOrientation,
          description: 'Faster image generation variant of Imagen 4',
        },
      ];
    },

  },
});

export default plugin;
