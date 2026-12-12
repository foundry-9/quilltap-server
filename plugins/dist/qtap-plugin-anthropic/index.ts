/**
 * Anthropic Provider Plugin for Quilltap
 * Main entry point that exports the plugin configuration
 *
 * This plugin provides:
 * - Chat completion using Claude models (Sonnet, Opus, Haiku)
 * - Vision capabilities (image and PDF analysis)
 * - Function calling / tool use
 */

import type { CheapModelConfig, ProviderOptionsSchema } from '@quilltap/plugin-sdk'
import { defineProvider } from '@quilltap/plugin-sdk/runtime'
import { AnthropicProvider } from './provider'

/**
 * Plugin metadata configuration
 */
const metadata = {
  providerName: 'ANTHROPIC',
  displayName: 'Anthropic',
  description: 'Anthropic Claude models with support for image and PDF analysis',
  abbreviation: 'ANT',
} as const;

/**
 * Configuration requirements
 */
const config = {
  requiresApiKey: true,
  requiresBaseUrl: false,
  apiKeyLabel: 'Anthropic API Key',
} as const;

/**
 * What the chat provider supports beyond plain chat. The text part is the
 * plugin's only part.
 */
const capabilities = {
  webSearch: false,
  toolUse: true,
  // API version 2026-10-21 refuses temperature/top_p/top_k on every model.
  samplingParameters: false,
} as const;

/**
 * File attachment support
 * Note: Anthropic has a 5MB limit for base64-encoded images
 */
const attachmentSupport = {
  supportsAttachments: true as const,
  supportedMimeTypes: ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf', 'text/plain'] as string[],
  description: 'Images (JPEG, PNG, GIF, WebP), PDFs, and text files',
  notes: 'Images, PDFs, and plain text files are supported in Claude models for analysis and understanding',
  maxBase64Size: 5 * 1024 * 1024, // 5MB - Anthropic's API limit for base64-encoded images
};

/**
 * Message format support for multi-character chats
 * Anthropic does NOT support the name field in messages
 */
const messageFormat = {
  supportsNameField: false,
  supportedRoles: [] as ('user' | 'assistant')[],
};

/**
 * Cheap model configuration for background tasks.
 *
 * Anthropic has no model name that tracks the newest release — every ID,
 * short ones included, is a pinned snapshot that eventually retires — so no
 * default is written here. The host asks `resolveDefaultModel`, which reads
 * the live Models API for the newest active Haiku, and caches the answer.
 */
const cheapModels: CheapModelConfig = {
  resolveDefaultModel: (apiKey: string) => new AnthropicProvider().resolveCheapModel(apiKey),
};

/**
 * Connection-profile options schema rendered by the Quilltap host.
 * Keys map 1:1 to the `profileParameters` blob the provider reads at call time.
 */
const optionsSchema: ProviderOptionsSchema = {
  groups: [
    {
      title: 'Anthropic Options',
      helpText: 'Prompt caching can reduce costs by up to 90% for repeated context.',
      fields: [
        {
          key: 'enableCacheBreakpoints',
          label: 'Enable Prompt Caching',
          type: 'boolean',
          default: false,
        },
        {
          key: 'cacheStrategy',
          label: 'Cache Strategy',
          type: 'enum',
          default: 'system_and_long_context',
          enumValues: [
            { value: 'system_only', label: 'System message only' },
            {
              value: 'system_and_long_context',
              label: 'System + tools + conversation (recommended)',
            },
          ],
          showIf: { field: 'enableCacheBreakpoints', equals: true },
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
          showIf: { field: 'enableCacheBreakpoints', equals: true },
        },
      ],
    },
    {
      title: 'Extended Thinking',
      helpText: "Let the model reason before answering. The reasoning is shown in chat (display only) and never re-fed to the model. While thinking is on, max_tokens is raised above the budget if needed (the API requires budget ≥ 1024 and < max_tokens).",
      fields: [
        {
          key: 'extendedThinking',
          label: 'Enable Extended Thinking',
          type: 'boolean',
          default: false,
        },
        {
          key: 'thinkingBudget',
          label: 'Thinking Budget (tokens)',
          helpText: 'Maximum tokens the model may spend thinking. Minimum 1024; defaults to 4096 when left blank.',
          type: 'number',
          default: 4096,
          showIf: { field: 'extendedThinking', equals: true },
        },
      ],
    },
  ],
};

/**
 * The Anthropic provider plugin: Claude chat with images, PDFs and text
 * files. `defineProvider` fills in the key check, the model list (the live
 * Models API; none when it cannot be read) and the tool hooks.
 */
export const plugin = defineProvider({
  pluginName: 'qtap-plugin-anthropic',
  metadata,
  config,

  icon: {
    viewBox: '0 0 24 24',
    paths: [
      { d: 'M12 2l2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5z', fill: 'currentColor' },
    ],
  },

  provider: () => new AnthropicProvider(),

  text: {
    capabilities,
    attachmentSupport,
    messageFormat,
    charsPerToken: 3.5,
    cheapModels,
    defaultContextWindow: 200000,

    /**
     * Connection-profile options schema rendered by the host's profile editor.
     */
    getProviderOptionsSchema: () => optionsSchema,

    /**
     * Anthropic's tool format. Native tool calling is preferred; a tool call
     * a model writes out as XML is read too.
     */
    tools: { format: 'anthropic' },
  },
})

export default plugin
