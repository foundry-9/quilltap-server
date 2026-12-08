/**
 * DeepSeek Provider Plugin for Quilltap
 * Main entry point that exports the plugin configuration
 *
 * This plugin provides:
 * - Chat completion using DeepSeek's OpenAI-compatible Chat Completions API
 * - Function / tool calling across the V4 family
 * - JSON mode and JSON-schema response formats
 * - Thinking mode on `deepseek-v4-pro` via the `thinking` / `reasoning_effort`
 *   profile parameters
 *
 * Built on the SDK's OpenAICompatibleProvider base class (the lent
 * `@quilltap/plugin-sdk/openai-compatible`) and `defineProvider`. The
 * DeepSeek provider extends the base class with its own request body,
 * reasoning field and prompt-cache counters.
 */

import type { ProviderOptionsSchema } from '@quilltap/plugin-sdk';
import { defineProvider } from '@quilltap/plugin-sdk/runtime';
import { DeepSeekProvider } from './provider';
import { STATIC_MODELS, STATIC_MODEL_IDS } from './models';

const metadata = {
  providerName: 'DEEPSEEK',
  displayName: 'DeepSeek',
  description: 'DeepSeek V4 chat and reasoning models',
  abbreviation: 'DSK',
} as const;

const config = {
  requiresApiKey: true,
  requiresBaseUrl: false,
  apiKeyLabel: 'DeepSeek API Key',
} as const;

/** What the chat provider supports beyond plain chat; the plugin exports a text part only. */
const capabilities = {
  webSearch: false,
  toolUse: true,
} as const;

const attachmentSupport = {
  supportsAttachments: false as const,
  supportedMimeTypes: [] as string[],
  description: 'DeepSeek models do not accept file attachments',
};

const messageFormat = {
  supportsNameField: true,
  supportedRoles: ['user', 'assistant'] as ('user' | 'assistant')[],
  maxNameLength: 64,
};

const cheapModels = {
  defaultModel: 'deepseek-v4-flash',
  recommendedModels: ['deepseek-v4-flash'],
};

/**
 * Connection-profile options schema rendered by the Quilltap host.
 * `thinking` is stored as a flat string in `parameters`; the provider
 * normalizes it to DeepSeek's wire shape (`{ type: 'enabled' | 'disabled' }`)
 * at request time in `applyProfileParameters`.
 */
const optionsSchema: ProviderOptionsSchema = {
  groups: [
    {
      title: 'DeepSeek Options',
      helpText:
        'The V4 models reason before answering by default, so "(model default)" means thinking is ON — set Disabled to turn it off. While thinking, temperature, top_p, and frequency / presence penalties are ignored, and Quilltap anchors multi-character turns in prose rather than with a [Name] prefill, which DeepSeek rejects mid-thinking.',
      fields: [
        {
          key: 'thinking',
          label: 'Thinking Mode',
          type: 'enum',
          default: '',
          enumValues: [
            { value: '', label: '(model default)' },
            { value: 'enabled', label: 'Enabled' },
            { value: 'disabled', label: 'Disabled' },
          ],
        },
        {
          key: 'reasoning_effort',
          label: 'Reasoning Effort',
          type: 'enum',
          default: '',
          helpText:
            'DeepSeek\'s reasoning scale. low/medium fold to high; xhigh folds to max.',
          enumValues: [
            { value: '', label: '(model default)' },
            { value: 'high', label: 'High' },
            { value: 'max', label: 'Max' },
          ],
        },
      ],
    },
  ],
};

export const plugin = defineProvider({
  pluginName: 'qtap-plugin-deepseek',
  metadata,
  config,

  icon: {
    viewBox: '0 0 24 24',
    paths: [
      // Stylized whale silhouette, nodding at DeepSeek's mascot
      {
        d: 'M3 13c0-3.5 3-6 7-6 2 0 3.5.6 5 1.6 1-.6 2.2-1 3-.6.6.3.9.9.9 1.5 0 .5-.2 1-.6 1.5 1.1 1 1.7 2.3 1.7 3.5 0 3-2.7 5.5-6 5.5H8c-2.8 0-5-2-5-4.5zm13-3.2a1 1 0 100 2 1 1 0 000-2z',
        fill: 'currentColor',
      },
    ],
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
      optionKey: 'thinking',
      enabledValues: ['enabled'],
      disabledValues: ['disabled'],
    },

    getModelInfo: () => STATIC_MODELS,

    // DeepSeek's API is OpenAI-compatible, so tools are passed through verbatim.
    tools: { format: 'openai' },
  },
});

export default plugin;
