/**
 * llama.cpp Provider Plugin for Quilltap
 * Main entry point that exports the plugin configuration
 *
 * This plugin provides:
 * - Chat completion against a `llama-server`, single-model or router
 * - A live model catalog read from the server (real context size, tools, vision)
 * - Thinking on its own channel, with an effort level and a token budget
 * - Image attachments for models loaded with a vision projector
 * - The llama.cpp sampler set (Top K, Min P, DRY, XTC, Mirostat, …)
 * - Embeddings from a `llama-server` started with `--embeddings`
 * - Model management for a router: download, load, unload and delete
 */

import type { EmbeddingModelInfo, ProviderOptionsSchema, TextProviderPlugin } from './types';
import { LlamaCppProvider, LLAMA_CPP_SUPPORTED_MIME_TYPES } from './provider';
import { fetchLlamaCppModelCatalog } from './model-catalog';
import { LlamaCppEmbeddingProvider } from './embedding-provider';
import { modelManagement } from './model-management';
import { DEFAULT_REQUEST_TIMEOUT_SECONDS } from './profile-options';
import { LLAMA_CPP_DEFAULT_BASE_URL, normalizeBaseUrl } from './server-info';
import {
  createPluginLogger,
  parseOpenAIToolCalls,
  type OpenAIToolDefinition,
  type ToolCallRequest,
} from '@quilltap/plugin-utils';
import { hasAnyXMLToolMarkers, parseAllXMLAsToolCalls, stripAllXMLToolMarkers } from '@quilltap/plugin-utils/tools';

const logger = createPluginLogger('qtap-plugin-llamacpp');

/**
 * Plugin metadata configuration
 */
const metadata = {
  providerName: 'LLAMA_CPP',
  displayName: 'llama.cpp',
  description: "Local models served by llama.cpp's llama-server",
  colors: {
    bg: 'bg-orange-100',
    text: 'text-orange-800',
    icon: 'text-orange-600',
  },
  abbreviation: 'LCP',
} as const;

/**
 * Configuration requirements
 *
 * A key is offered but never demanded: a llama-server on localhost usually
 * runs without `--api-key`, and one exposed on a network should not.
 */
const config = {
  requiresApiKey: false,
  acceptsApiKey: true,
  requiresBaseUrl: true,
  apiKeyLabel: 'API Key (optional)',
  baseUrlLabel: 'llama-server Base URL',
  baseUrlPlaceholder: LLAMA_CPP_DEFAULT_BASE_URL,
  baseUrlDefault: LLAMA_CPP_DEFAULT_BASE_URL,
} as const;

/**
 * Supported capabilities
 */
const capabilities = {
  chat: true,
  imageGeneration: false,
  embeddings: true,
  webSearch: false,
  // llama-server applies the model's Jinja chat template by default and parses
  // native tool calls out of it. The per-profile "Allow tool use" checkbox
  // remains the gate; a model whose template has no tool support can use the
  // pseudo-tool format instead.
  toolUse: true,
} as const;

/**
 * File attachment support
 */
const attachmentSupport = {
  supportsAttachments: true as const,
  supportedMimeTypes: LLAMA_CPP_SUPPORTED_MIME_TYPES,
  description: 'Images (JPEG, PNG, GIF, WebP)',
  notes: 'Requires a model loaded with a vision projector (--mmproj, or a -hf model that ships one)',
};

/**
 * Message format support for multi-character chats.
 * Conservative: whether a `name` field survives depends on the model's
 * chat template, and most drop it.
 */
const messageFormat = {
  supportsNameField: false,
  supportedRoles: [] as ('user' | 'assistant')[],
};

/**
 * Cheap model configuration for background tasks. A llama-server serves
 * whatever it was started with, so there is no cheaper model to name; the
 * host uses the profile's own model for a local provider.
 */
const cheapModels = {
  defaultModel: 'default',
  recommendedModels: [] as string[],
};

/**
 * Connection-profile options schema rendered by the Quilltap host.
 *
 * Every key is stored in the profile's `parameters` blob and read back by the
 * provider off `LLMParams.profileParameters` at call time, through the lists
 * in `profile-options.ts` — the one place that says what a profile may set. A
 * field here whose key is in neither list there goes nowhere.
 */
const optionsSchema: ProviderOptionsSchema = {
  groups: [
    {
      title: 'llama.cpp Options',
      fields: [
        {
          key: 'enable_thinking',
          label: 'Enable Thinking',
          type: 'boolean',
          default: false,
          helpText:
            'Let thinking-capable models (Qwen3, DeepSeek-R1, gpt-oss and kin) reason before answering. ' +
            'Reasoning streams into the thinking display rather than the reply. When off (the default), ' +
            'the model is told to answer directly — quicker, and safer for short background work, since ' +
            'reasoning is spent out of the same token allowance as the answer.',
        },
        {
          key: 'reasoning_effort',
          label: 'Reasoning Effort',
          type: 'enum',
          default: '',
          showIf: { field: 'enable_thinking', equals: true },
          enumValues: [
            { value: '', label: 'Model default', description: 'Send nothing; the model decides' },
            { value: 'minimal', label: 'Minimal', description: 'Shortest reasoning, quickest replies' },
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
            { value: 'xhigh', label: 'Extra high' },
            { value: 'max', label: 'Maximum', description: 'Longest reasoning, slowest replies' },
          ],
          helpText:
            'How long the model may reason before answering. Only models whose chat template understands ' +
            'reasoning levels act on it; the rest ignore it. For those, use the Thinking Budget instead.',
        },
        {
          key: 'thinking_budget_tokens',
          label: 'Thinking Budget (tokens)',
          type: 'number',
          showIf: { field: 'enable_thinking', equals: true },
          helpText:
            'The most tokens the model may spend reasoning before the server closes the thought and makes ' +
            'it answer. Works on any thinking model. On a local machine every reasoning token is ' +
            'wall-clock time, so this is the surest speed control you have. Leave blank for no limit.',
        },
        {
          key: 'request_timeout_seconds',
          label: 'Request Timeout (seconds)',
          type: 'number',
          default: DEFAULT_REQUEST_TIMEOUT_SECONDS,
          helpText:
            `How long to wait for the server to take up a request before giving up (default ${DEFAULT_REQUEST_TIMEOUT_SECONDS}). ` +
            'This covers waiting behind another request and, on a router, loading the model off disk. ' +
            'Reading a long prompt does not count against it — the server reports its progress while it ' +
            'reads — and a long answer is never cut off. Leave blank for the default.',
        },
      ],
    },
    {
      title: 'Sampling',
      helpText:
        'Sent only when filled in; blank leaves the server’s own setting in charge. Model publishers ' +
        'usually name the values they want — Qwen3 asks for Top K 20 and Min P 0.',
      fields: [
        {
          key: 'top_k',
          label: 'Top K',
          type: 'number',
          helpText: 'Keep only the K most likely next tokens.',
        },
        {
          key: 'min_p',
          label: 'Min P',
          type: 'number',
          helpText: 'Drop tokens less likely than this fraction of the best one.',
        },
        {
          key: 'repeat_penalty',
          label: 'Repeat Penalty',
          type: 'number',
          helpText: 'Penalty applied to tokens already used. Above 1 discourages repetition; 1 disables it.',
        },
        {
          key: 'presence_penalty',
          label: 'Presence Penalty',
          type: 'number',
          helpText: 'Discourages tokens that have appeared at all.',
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
          helpText: 'Fixes the sampler so the same prompt gives the same answer.',
        },
      ],
    },
    {
      title: 'Advanced Sampling',
      helpText:
        'The samplers llama.cpp offers beyond the usual set. All are off until you fill them in, and ' +
        'most stories never need them.',
      fields: [
        {
          key: 'dry_multiplier',
          label: 'DRY Multiplier',
          type: 'number',
          helpText:
            'Strength of the DRY sampler, which penalises repeating whole phrases rather than single ' +
            'tokens — the usual cure for a roleplay model stuck in a loop. 0 is off; 0.8 is a common start.',
        },
        {
          key: 'xtc_probability',
          label: 'XTC Probability',
          type: 'number',
          helpText:
            'Chance, per token, that the XTC sampler removes the most likely choices to push the model ' +
            'toward less predictable prose. 0 is off; 0.5 is a common start.',
        },
        {
          key: 'xtc_threshold',
          label: 'XTC Threshold',
          type: 'number',
          helpText: 'How likely a token must be before XTC may remove it. The server default is 0.1.',
        },
        {
          key: 'typical_p',
          label: 'Typical P',
          type: 'number',
          helpText: 'Locally typical sampling. 1 is off.',
        },
        {
          key: 'top_n_sigma',
          label: 'Top N Sigma',
          type: 'number',
          helpText: 'Keep only tokens within N standard deviations of the best one. -1 is off.',
        },
        {
          key: 'mirostat',
          label: 'Mirostat',
          type: 'enum',
          default: '',
          enumValues: [
            { value: '', label: 'Server default' },
            { value: '0', label: 'Off' },
            { value: '1', label: 'Mirostat' },
            { value: '2', label: 'Mirostat 2.0' },
          ],
          helpText:
            'Steers the text toward a target level of surprise instead of a fixed cut-off. While it is ' +
            'on, Top K, Typical P and Top P are ignored.',
        },
      ],
    },
  ],
};

/**
 * The llama.cpp Provider Plugin
 * Implements the LLMProviderPlugin interface for Quilltap
 */
export const plugin: TextProviderPlugin = {
  metadata,

  /**
   * Download, load, unload and delete models on a router. Its presence is
   * what gives the connection-profile editor its Manage Models window.
   */
  modelManagement,

  icon: {
    viewBox: '0 0 24 24',
    paths: [
      {
        d: 'M9 2v2H7a3 3 0 00-3 3v2H2v2h2v2H2v2h2v2a3 3 0 003 3h2v2h2v-2h2v2h2v-2h2a3 3 0 003-3v-2h2v-2h-2v-2h2V9h-2V7a3 3 0 00-3-3h-2V2h-2v2h-2V2H9zM8 8h8v8H8V8z',
        fill: 'currentColor',
        fillRule: 'evenodd',
      },
    ],
  },

  config,

  capabilities,

  attachmentSupport,

  // Runtime configuration
  messageFormat,
  charsPerToken: 3.5,
  toolFormat: 'openai',
  cheapModels,
  defaultContextWindow: 8192, // Conservative until the catalog reports the real one

  /**
   * Connection-profile options schema rendered by the host's profile editor.
   */
  getProviderOptionsSchema: () => optionsSchema,

  /**
   * Which profile option decides whether a turn will be a thinking turn.
   * The host needs the answer to pick the multi-character turn anchor:
   * llama-server continues a trailing assistant message as a prefill, and a
   * prefilled turn never opens the reasoning block (measured on b12774 — the
   * reply comes back with no `reasoning_content` at all). No `thinksByDefault`
   * fallback applies, because an unticked box here means thinking is switched
   * off on the wire, not left to the model.
   */
  thinkingTurnRule: {
    optionKey: 'enable_thinking',
    enabledValues: [true],
    disabledValues: [false],
  },

  /**
   * Factory method to create a llama.cpp provider instance
   */
  createProvider: (baseUrl?: string) => new LlamaCppProvider(baseUrl),

  /**
   * Factory method to create a llama.cpp embedding provider instance. The
   * address is that of a server started with `--embeddings`, which is a
   * different server from the one a chat profile uses.
   */
  createEmbeddingProvider: (baseUrl?: string) => new LlamaCppEmbeddingProvider(baseUrl),

  /**
   * No static list: an embedding server serves the one model it was started
   * with, which the profile editor reads with Fetch Installed Models.
   */
  getEmbeddingModels: (): EmbeddingModelInfo[] => [],

  /**
   * Get the list of models the server offers: one for a single-model server,
   * every configured model for a router.
   */
  getAvailableModels: async (apiKey: string, baseUrl?: string) => {
    return new LlamaCppProvider(baseUrl).getAvailableModels(apiKey);
  },

  /**
   * Live, detailed model list (context window, tools, vision, thinking).
   * Throws on failure so the host does not cache a partial list.
   */
  getModelCatalog: async (apiKey: string, baseUrl?: string) => {
    const url = normalizeBaseUrl(baseUrl);
    logger.debug('Fetching llama.cpp model catalog', { context: 'plugin.getModelCatalog', baseUrl: url });
    return fetchLlamaCppModelCatalog(url, apiKey);
  },

  /**
   * Validate the connection. Returns false when the server refuses the key
   * and throws — with a message the profile editor shows — when the server
   * is unreachable or still loading its model.
   */
  validateApiKey: async (apiKey: string, baseUrl?: string) => {
    return new LlamaCppProvider(baseUrl).validateApiKey(apiKey);
  },

  /**
   * Tools arrive in OpenAI format, which is what llama-server takes.
   */
  formatTools: (
    tools: (OpenAIToolDefinition | Record<string, unknown>)[],
  ): OpenAIToolDefinition[] => {
    const formattedTools: OpenAIToolDefinition[] = [];
    for (const tool of tools) {
      if (!('function' in tool)) {
        logger.warn('Skipping tool with invalid format', { context: 'plugin.formatTools' });
        continue;
      }
      formattedTools.push(tool as OpenAIToolDefinition);
    }
    return formattedTools;
  },

  /**
   * Parse tool calls from a llama-server response (OpenAI format)
   */
  parseToolCalls: (response: any): ToolCallRequest[] => {
    try {
      return parseOpenAIToolCalls(response);
    } catch (error) {
      logger.error(
        'Error parsing tool calls from llama.cpp response',
        { context: 'plugin.parseToolCalls' },
        error instanceof Error ? error : undefined
      );
      return [];
    }
  },

  /**
   * Detect spontaneous XML tool call markers in text responses. Checks all
   * XML formats, since a model whose template lacks tool support will often
   * write the call out as text instead.
   */
  hasTextToolMarkers(text: string): boolean {
    return hasAnyXMLToolMarkers(text);
  },

  /**
   * Parse spontaneous XML tool calls from text responses
   */
  parseTextToolCalls(text: string): ToolCallRequest[] {
    try {
      return parseAllXMLAsToolCalls(text);
    } catch (error) {
      logger.error(
        'Error parsing text tool calls',
        { context: 'llamacpp.parseTextToolCalls' },
        error instanceof Error ? error : undefined
      );
      return [];
    }
  },

  /**
   * Strip spontaneous XML tool call markers from text responses
   */
  stripTextToolMarkers(text: string): string {
    return stripAllXMLToolMarkers(text);
  },
};

export default plugin;
