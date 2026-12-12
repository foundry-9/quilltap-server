/**
 * Grok Provider Plugin for Quilltap
 * Main entry point that exports the plugin configuration
 *
 * This plugin provides:
 * - Chat completion using Grok-2 and other Grok models
 * - Image generation using grok-imagine-image
 * - Vision capabilities (image analysis)
 * - Function calling / tool use
 * - Web search integration (Live Search API)
 */

import type { ImageProviderConstraints, ProviderOptionsSchema } from '@quilltap/plugin-sdk';
import { defineProvider } from '@quilltap/plugin-sdk/runtime';
import { GrokProvider } from './provider';
import { GrokImageProvider } from './image-provider';

/**
 * Grok image generation constraints
 * Grok Imagine models support up to ~8000 characters for prompts
 * Legacy grok-2-image had a strict 1024-byte limit but is deprecated
 * Grok uses aspect ratios instead of fixed sizes
 */
const GROK_IMAGE_CONSTRAINTS: ImageProviderConstraints = {
  maxPromptBytes: 8000,
  promptConstraintWarning: 'Grok Imagine models support prompts up to approximately 8000 characters. Keep your prompt within this limit.',
  supportedAspectRatios: ['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3', '2:1', '1:2', '19.5:9', '9:19.5', '20:9', '9:20'],
  // Uniform across Grok image models: portrait → 3:4, landscape → 16:9, square → 1:1.
  orientationSupport: {
    strategy: 'aspectRatio',
    portrait: { aspectRatio: '3:4' },
    landscape: { aspectRatio: '16:9' },
    square: { aspectRatio: '1:1' },
  },
};

/**
 * Plugin metadata configuration
 */
const metadata = {
  providerName: 'GROK',
  displayName: 'Grok (xAI)',
  description: 'Grok models by xAI with chat, vision, and image generation capabilities',
  abbreviation: 'XAI',
} as const;

/**
 * Configuration requirements
 */
const config = {
  requiresApiKey: true,
  requiresBaseUrl: false,
  apiKeyLabel: 'Grok API Key',
} as const;

/**
 * What the chat provider supports beyond plain chat. The parts the plugin
 * exports (text and image) say what it offers.
 */
const capabilities = {
  webSearch: true,
  toolUse: true,
} as const;

/**
 * File attachment support
 */
const attachmentSupport = {
  supportsAttachments: true as const,
  supportedMimeTypes: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as string[],
  description: 'Images only (JPEG, PNG, GIF, WebP)',
  notes: 'Images are supported in Grok models for vision capabilities',
  maxBase64Size: 20 * 1024 * 1024, // 20MB - Grok's API limit for images (OpenAI-compatible)
};

/**
 * Message format support for multi-character chats
 * Grok uses OpenAI-compatible format, supports name field
 */
const messageFormat = {
  supportsNameField: true,
  supportedRoles: ['user', 'assistant'] as ('user' | 'assistant')[],
  maxNameLength: 64,
};

/**
 * Cheap model configuration for background tasks
 */
const cheapModels = {
  defaultModel: 'grok-3-mini',
  recommendedModels: ['grok-3-mini', 'grok-4-1-fast'],
};

/**
 * Connection-profile options schema rendered by the Quilltap host.
 * Keys map 1:1 to the `profileParameters` blob the provider reads at call time.
 */
const optionsSchema: ProviderOptionsSchema = {
  groups: [
    {
      title: 'Reasoning',
      helpText:
        "Request a reasoning summary so the model's thinking can be shown in chat (display only; never re-fed to the model). Only the reasoning Grok models (e.g. grok-4, grok-4-fast-reasoning, grok-3-mini) produce one. xAI does not always expose a summary — if nothing appears, the model simply did not return one.",
      fields: [
        {
          key: 'reasoningSummary',
          label: 'Show Reasoning Summary',
          type: 'boolean',
          default: false,
        },
      ],
    },
  ],
};

/**
 * Image-profile options. Grok's image API takes the prompt and an aspect
 * ratio (which the host chooses from the requested orientation), so there is
 * no field to offer; the group only says so. Built from what the host's
 * hand-written image panel showed for Grok, so that panel can be retired.
 */
const imageOptionsSchema: ProviderOptionsSchema = {
  groups: [
    {
      title: 'Grok Image Options',
      helpText:
        'Grok supports basic text-to-image generation with minimal parameters. Configuration is handled through the main prompt.',
      fields: [],
    },
  ],
};

/**
 * The Grok provider plugin: chat (Responses API at api.x.ai) and Grok
 * Imagine image generation. `defineProvider` fills in the key check, the
 * model list and the tool hooks.
 */
export const plugin = defineProvider({
  pluginName: 'qtap-plugin-grok',
  metadata,
  config,

  icon: {
    viewBox: '0 0 24 24',
    paths: [
      { d: 'M19 3l-7 7-7-7-2 2 7 7-7 7 2 2 7-7 7 7 2-2-7-7 7-7-2-2z', fill: 'currentColor' },
    ],
  },

  provider: () => new GrokProvider(),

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
     * Static model information, without API calls.
     */
    getModelInfo: () => {
      return [
        {
          id: 'grok-4',
          name: 'Grok 4',
          contextWindow: 131072,
          maxOutputTokens: 16384,
          supportsImages: true,
          supportsTools: true,
        },
        {
          id: 'grok-4-1-fast',
          name: 'Grok 4.1 Fast',
          contextWindow: 2097152,
          maxOutputTokens: 16384,
          supportsImages: true,
          supportsTools: true,
        },
        {
          id: 'grok-3',
          name: 'Grok 3',
          contextWindow: 131072,
          maxOutputTokens: 16384,
          supportsImages: true,
          supportsTools: true,
        },
        {
          id: 'grok-3-mini',
          name: 'Grok 3 Mini',
          contextWindow: 131072,
          maxOutputTokens: 16384,
          supportsImages: true,
          supportsTools: true,
        },
        {
          id: 'grok-2-1212',
          name: 'Grok 2 (1212)',
          contextWindow: 131072,
          maxOutputTokens: 4096,
          supportsImages: true,
          supportsTools: true,
        },
        {
          id: 'grok-code-fast-1',
          name: 'Grok Code Fast',
          contextWindow: 262144,
          maxOutputTokens: 16384,
          supportsImages: false,
          supportsTools: true,
        },
        {
          id: 'grok-imagine-image',
          name: 'Grok Imagine',
          contextWindow: 8000,
          maxOutputTokens: 1024,
          supportsImages: false,
          supportsTools: false,
        },
        {
          id: 'grok-imagine-image-pro',
          name: 'Grok Imagine Pro',
          contextWindow: 8000,
          maxOutputTokens: 1024,
          supportsImages: false,
          supportsTools: false,
        },
        {
          id: 'grok-2-image',
          name: 'Grok 2 Image (Legacy)',
          contextWindow: 2048,
          maxOutputTokens: 1024,
          supportsImages: false,
          supportsTools: false,
        },
      ];
    },


    /** Grok uses the OpenAI-compatible tool format. */
    tools: { format: 'openai' },
  },

  image: {
    createProvider: () => new GrokImageProvider(),

    /**
     * Grok has specific limitations for image generation prompts.
     */
    getConstraints: (): ImageProviderConstraints => GROK_IMAGE_CONSTRAINTS,

    getOptionsSchema: (): ProviderOptionsSchema => imageOptionsSchema,
  },
});

export default plugin;
