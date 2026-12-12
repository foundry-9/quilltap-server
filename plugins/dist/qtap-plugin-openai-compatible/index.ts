/**
 * OpenAI-Compatible Provider Plugin for Quilltap
 * Main entry point that exports the plugin configuration
 *
 * This plugin provides:
 * - Chat completion using OpenAI-compatible APIs
 * - Support for LM Studio, vLLM, Text Generation Web UI, and other compatible services
 * - Local and remote LLM deployments
 *
 * Key difference from OpenAI plugin: baseUrl is REQUIRED for configuration
 */

import type { ProviderOptionsSchema } from '@quilltap/plugin-sdk';
import { createPluginLogger, defineProvider } from '@quilltap/plugin-sdk/runtime';
import { OpenAICompatibleEndpointProvider } from './provider';

const logger = createPluginLogger('qtap-plugin-openai-compatible');

/** The address used when a profile names none. */
const DEFAULT_BASE_URL = 'http://localhost:8080/v1';

/**
 * Plugin metadata configuration
 */
const metadata = {
  providerName: 'OPENAI_COMPATIBLE',
  displayName: 'OpenAI-Compatible',
  description: 'OpenAI-compatible API provider for local and remote LLM services',
  abbreviation: 'OAC',
} as const;

/**
 * Configuration requirements
 * Note: baseUrl is REQUIRED for this provider
 *
 * `requiresApiKey` and `acceptsApiKey` disagree here on purpose, and this is
 * the only provider where they do. The same plugin serves an unauthenticated
 * llama.cpp on localhost and a hosted endpoint behind a bearer token, so a key
 * must never be demanded — and must always be offerable. Collapsing the two
 * back into one flag removes OpenAI-Compatible from the Add-New-API-Key list
 * and from the profile form's key field, which is Bug 81.
 */
const config = {
  requiresApiKey: false,
  acceptsApiKey: true,
  requiresBaseUrl: true,
  apiKeyLabel: 'API Key (optional)',
  baseUrlLabel: 'Base URL',
  baseUrlPlaceholder: DEFAULT_BASE_URL,
  baseUrlDefault: DEFAULT_BASE_URL,
} as const;

/**
 * What the chat provider supports beyond plain chat. The plugin exports a
 * text part only.
 */
const capabilities = {
  webSearch: false,
  // Deliberately false: this provider points at an arbitrary user-supplied
  // endpoint, and assuming tool support would break every endpoint that lacks
  // it. The capability seeds a NEW profile's "Allow tool use" checkbox and
  // nothing more — a user whose endpoint does support tools (llama-server
  // --jinja, vLLM, LM Studio) can tick it, and the provider then sends `tools`
  // and parses `tool_calls` back. It is a default, not a ceiling.
  toolUse: false,
} as const;

/**
 * File attachment support
 */
const attachmentSupport = {
  supportsAttachments: false as const,
  supportedMimeTypes: [] as string[],
  description: 'File attachments are not supported. Attachment support varies by implementation.',
  notes: 'Some compatible implementations may support attachments; this is a conservative default.',
};

/**
 * Message format support for multi-character chats
 * Assume OpenAI-compatible providers support the name field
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
  defaultModel: 'gpt-4o-mini',
  recommendedModels: ['gpt-4o-mini', 'gpt-3.5-turbo'],
};

/**
 * Connection-profile options schema rendered by the Quilltap host.
 *
 * Every key here is stored in the profile's `parameters` blob and read back off
 * `LLMParams.profileParameters` at call time through the provider's
 * `OPENAI_COMPATIBLE_PROFILE_PARAM_ALLOWLIST` — the two lists must stay in
 * step, or a field the editor draws goes nowhere.
 *
 * These are the settings a local runtime's model publisher specifies (Qwen3.8
 * asks for `top_k` and `min_p`; most instruct models name a repeat penalty),
 * none of which were reachable before Bug 71.
 */
const optionsSchema: ProviderOptionsSchema = {
  groups: [
    {
      title: 'Endpoint Options',
      helpText:
        'These are sent only when you fill them in. An endpoint that does not recognise a ' +
        'setting generally ignores it, so leave anything your server does not support blank.',
      fields: [
        {
          key: 'reasoning_effort',
          label: 'Reasoning Effort',
          type: 'enum',
          default: '',
          enumValues: [
            { value: '', label: 'Model default', description: 'Send nothing; the model decides' },
            { value: 'none', label: 'None', description: 'Answer without reasoning' },
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
            { value: 'xhigh', label: 'Extra high', description: 'Longest reasoning, slowest replies' },
          ],
          helpText:
            'How long a reasoning model may think before answering. On a machine where every token ' +
            'costs wall-clock time this is the largest speed control you have. Only models whose ' +
            'chat template understands reasoning levels will act on it.',
        },
        {
          key: 'top_k',
          label: 'Top K',
          type: 'number',
          helpText:
            'Keep only the K most likely next tokens. Qwen3 and kin ask for 20. Leave blank for the model default.',
        },
        {
          key: 'min_p',
          label: 'Min P',
          type: 'number',
          helpText:
            'Drop tokens less likely than this fraction of the best one. Qwen3 and kin ask for 0. Leave blank for the model default.',
        },
        {
          key: 'repeat_penalty',
          label: 'Repeat Penalty',
          type: 'number',
          helpText:
            'Penalty applied to tokens already used. Above 1 discourages repetition; 1 disables it.',
        },
        {
          key: 'presence_penalty',
          label: 'Presence Penalty',
          type: 'number',
          helpText:
            'Discourages tokens that have appeared at all. Some publishers recommend a value here for ' +
            'non-thinking mode (Qwen3.8 asks for 1.5).',
        },
        {
          key: 'frequency_penalty',
          label: 'Frequency Penalty',
          type: 'number',
          helpText: 'Discourages tokens in proportion to how often they have already appeared.',
        },
        {
          key: 'seed',
          label: 'Seed',
          type: 'number',
          helpText:
            'Fixes the sampler so the same prompt gives the same answer. Leave blank for a fresh roll each turn.',
        },
        {
          key: 'cache_prompt',
          label: 'Reuse Cached Prompt',
          type: 'boolean',
          helpText:
            'Let the server reuse the part of the prompt it has already processed. llama-server does this ' +
            'by default — this is an escape hatch for servers that do not, and you can leave it alone.',
        },
      ],
    },
  ],
};

/**
 * The OpenAI-Compatible Provider Plugin.
 *
 * KEY DIFFERENCE: this provider needs a base URL, because it needs to know
 * where the compatible API is running; without one it falls back to
 * llama-server's usual local address, with a warning. Tools go in the OpenAI
 * format, and a model that writes a call out as XML is read too, since an
 * unknown endpoint's models are unpredictable.
 */
export const plugin = defineProvider({
  pluginName: 'qtap-plugin-openai-compatible',
  metadata,
  config,

  icon: {
    viewBox: '0 0 24 24',
    paths: [
      { d: 'M8 2v6H6v3c0 2.2 1.8 4 4 4v5h4v-5c2.2 0 4-1.8 4-4V8h-2V2h-2v6h-4V2H8z', fill: 'currentColor' },
    ],
  },

  provider: (baseUrl?: string) => {
    if (!baseUrl) {
      logger.warn('No baseUrl provided for OpenAI-compatible provider, using default', {
        context: 'plugin.createProvider',
        defaultUrl: DEFAULT_BASE_URL,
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
    defaultContextWindow: 8192, // Conservative default for unknown implementations

    /**
     * Connection-profile options schema rendered by the host's profile editor.
     */
    getProviderOptionsSchema: () => optionsSchema,

    /**
     * Static model information: generic, for most compatible implementations.
     */
    getModelInfo: () => [
      {
        id: 'default',
        name: 'Default Model',
        contextWindow: 4096,
        maxOutputTokens: 2048,
        supportsImages: false,
        supportsTools: false,
      },
    ],

    tools: { format: 'openai' },
  },
});

export default plugin;
