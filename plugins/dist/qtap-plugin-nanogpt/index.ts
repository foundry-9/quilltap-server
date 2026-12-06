/**
 * NanoGPT Provider Plugin for Quilltap
 * Main entry point that exports the plugin configuration
 *
 * This plugin provides:
 * - Chat completion via NanoGPT's OpenAI-compatible gateway (600+ routed
 *   models: OpenAI, Anthropic, Google, open-weight hosts, and NanoGPT's own
 *   auto-model routers)
 * - Function / tool calling in the standard OpenAI format
 * - Reasoning display for routed thinking models (`reasoning_content`)
 * - Prompt caching: implicit on OpenAI/Gemini routes; explicit opt-in for
 *   Anthropic-routed models via the per-profile Prompt Caching options
 * - Image generation via the OpenAI-compatible images route (Flux, HiDream,
 *   Recraft, and 200+ others), with LoRA adapters on the families that take
 *   them and per-model options drawn from NanoGPT's own catalog
 * - Text embeddings via the OpenAI-compatible embeddings route
 * - NanoGPT's own web search, when the profile has native web search on
 *
 * One NanoGPT API key covers every capability.
 */

import { fetchNanoGPTModelCatalog } from './model-catalog';
import type {
  TextProviderPlugin,
  ImageGenerationModelInfo,
  ImageProviderConstraints,
  EmbeddingModelInfo,
  ProviderOptionsSchema,
  ProviderOptionsSchemaContext,
} from './types';
import { NanoGPTProvider, NANOGPT_SUPPORTED_IMAGE_MIME_TYPES } from './provider';
import {
  NanoGPTImageProvider,
  getNanoGPTImageModels,
  getNanoGPTImageOptionsSchema,
} from './image-provider';
import { NanoGPTEmbeddingProvider } from './embedding-provider';
import { STATIC_MODELS, STATIC_MODEL_IDS, STATIC_IMAGE_MODEL_IDS, STATIC_EMBEDDING_MODELS } from './models';
import {
  createPluginLogger,
  parseOpenAIToolCalls,
  type OpenAIToolDefinition,
  type ToolCallRequest,
} from '@quilltap/plugin-utils';
import {
  hasAnyXMLToolMarkers,
  parseAllXMLAsToolCalls,
  stripAllXMLToolMarkers,
} from '@quilltap/plugin-utils/tools';

const logger = createPluginLogger('qtap-plugin-nanogpt');

/**
 * Image generation constraints for NanoGPT's OpenAI-compatible images route.
 * NanoGPT takes a concrete `size` string; the sizes below are the ones the
 * default model (hidream) advertises, plus the 1536-wide pair the Flux and
 * GPT-Image families share. Portrait/landscape use hidream's native
 * 832x1248 / 1248x832 pair (≈2:3), which NanoGPT maps sensibly for models
 * with different native grids.
 */
const NANOGPT_IMAGE_CONSTRAINTS: ImageProviderConstraints = {
  maxImagesPerRequest: 1,
  supportedSizes: [
    '1024x1024',
    '768x1360',
    '1360x768',
    '880x1168',
    '1168x880',
    '1248x832',
    '832x1248',
    '1536x1024',
    '1024x1536',
  ],
  orientationSupport: {
    strategy: 'size',
    portrait: { size: '832x1248', nominalWidth: 832, nominalHeight: 1248 },
    landscape: { size: '1248x832', nominalWidth: 1248, nominalHeight: 832 },
    square: { size: '1024x1024', nominalWidth: 1024, nominalHeight: 1024 },
  },
};

const metadata = {
  providerName: 'NANOGPT',
  displayName: 'NanoGPT',
  description: 'NanoGPT pay-as-you-go gateway: chat, image generation, and embeddings behind one API key',
  colors: {
    bg: 'bg-violet-100',
    text: 'text-violet-800',
    icon: 'text-violet-600',
  },
  abbreviation: 'NGPT',
} as const;

const config = {
  requiresApiKey: true,
  requiresBaseUrl: false,
  apiKeyLabel: 'NanoGPT API Key',
} as const;

const capabilities = {
  chat: true,
  imageGeneration: true,
  embeddings: true,
  webSearch: true,
  toolUse: true,
} as const;

const attachmentSupport = {
  supportsAttachments: true as const,
  supportedMimeTypes: NANOGPT_SUPPORTED_IMAGE_MIME_TYPES,
  description: 'Images (JPEG, PNG, GIF, WebP) — requires a vision-capable routed model',
  notes:
    'NanoGPT routes to hundreds of upstream models, so the plugin forwards images for any model and lets the host decide: attachments only reach a profile whose supportsImageUpload flag is set, and the describe-fallback substitutes text otherwise.',
};

const messageFormat = {
  supportsNameField: true,
  supportedRoles: ['user', 'assistant'] as ('user' | 'assistant')[],
  maxNameLength: 64,
};

const cheapModels = {
  defaultModel: 'openai/gpt-5-mini',
  recommendedModels: ['openai/gpt-5-mini', 'openai/gpt-5-nano', 'auto-model-basic'],
};

/**
 * Connection-profile options rendered by the host's profile editor.
 *
 * `reasoning_effort` is NanoGPT's one reasoning switch, forwarded verbatim:
 * any value other than `none` asks the routed model to think (NanoGPT maps
 * the scale onto each upstream's own dial), `none` asks it not to, and blank
 * defers to the model — where a `:thinking`-suffixed model id thinks and
 * everything else typically does not. Reasoning arrives on the wire as the
 * `reasoning` delta field and streams into the Salon's thinking fold
 * (display only; never re-fed).
 */
const optionsSchema: ProviderOptionsSchema = {
  groups: [
    {
      title: 'NanoGPT Options',
      helpText:
        'NanoGPT routes each request to the named model\'s own establishment, so reasoning behaviour is ultimately the model\'s: `:thinking`-suffixed ids reason by default, and Reasoning Effort below asks any reasoning-capable model to think harder or not at all. Deliberations stream into the Salon\'s thinking fold (display only; never re-fed to the model). Reasoning tokens bill as output tokens — a generous effort on a verbose model is a generous invoice.',
      fields: [
        {
          key: 'reasoning_effort',
          label: 'Reasoning Effort',
          type: 'enum',
          default: '',
          helpText:
            'Any value other than None switches reasoning on; None switches it off; (model default) leaves the decision to the model — a `:thinking` id thinks, the rest generally do not. Not every model exposes its reasoning text even when it reasons.',
          enumValues: [
            { value: '', label: '(model default)' },
            { value: 'none', label: 'None' },
            { value: 'minimal', label: 'Minimal' },
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
            { value: 'xhigh', label: 'XHigh' },
            { value: 'max', label: 'Max' },
          ],
        },
      ],
    },
    {
      title: 'Sampling',
      helpText:
        'Finer dials than temperature for the open-weight models NanoGPT routes, most of which read them; the grander commercial houses politely ignore what they have no use for. Leave any of them blank and the model keeps its own counsel.',
      fields: [
        {
          key: 'repetition_penalty',
          label: 'Repetition Penalty',
          type: 'number',
          helpText:
            'Discourages words already on the page. 1 is off; a little above 1 (say 1.05 to 1.15) curbs a model that has taken to repeating itself. Below 1 invites loops and misspellings.',
        },
        {
          key: 'frequency_penalty',
          label: 'Frequency Penalty',
          type: 'number',
          helpText: 'From -2 to 2; 0 is off. Penalises a word more each time it recurs.',
        },
        {
          key: 'presence_penalty',
          label: 'Presence Penalty',
          type: 'number',
          helpText: 'From -2 to 2; 0 is off. Penalises any word that has appeared at all, nudging the model toward fresh subjects.',
        },
        {
          key: 'top_k',
          label: 'Top K',
          type: 'number',
          helpText: 'Considers only the K likeliest next words at each step. Smaller is steadier; larger is more adventurous.',
        },
        {
          key: 'min_p',
          label: 'Min P',
          type: 'number',
          helpText:
            'From 0 to 1. Discards any next word less likely than this fraction of the favourite — a tidy way to keep a warm temperature from wandering into nonsense.',
        },
        {
          key: 'seed',
          label: 'Seed',
          type: 'number',
          helpText:
            'A whole number that asks for the same roll of the dice each time. Honoured where the route supports it, and never a guarantee: a different upstream house deals a different hand.',
        },
      ],
    },
    {
      title: 'Web Search',
      helpText:
        'These apply when "Use provider native web search" is ticked above: NanoGPT then looks things up before the model answers, and bills each search on top of the tokens — a fraction of a cent for most engines, several cents for a deep one.',
      fields: [
        {
          key: 'webSearchProvider',
          label: 'Search Engine',
          type: 'enum',
          default: '',
          helpText:
            'NanoGPT\'s own choice is the model\'s native search where it has one (recent GPT models) and Linkup otherwise. Native asks for the model\'s own search outright, and fails on a model that has none.',
          enumValues: [
            { value: '', label: '(NanoGPT default)' },
            { value: 'native', label: 'Native (the model\'s own)' },
            { value: 'linkup', label: 'Linkup' },
            { value: 'tavily', label: 'Tavily' },
            { value: 'brave', label: 'Brave' },
            { value: 'exa', label: 'Exa' },
            { value: 'kagi', label: 'Kagi' },
            { value: 'perplexity', label: 'Perplexity' },
          ],
        },
        {
          key: 'webSearchDepth',
          label: 'Search Depth',
          type: 'enum',
          default: '',
          helpText:
            'Deep reads further and costs more — about ten times as much on Linkup. Only Linkup, Tavily and Brave have a deep search; the other engines take no notice.',
          enumValues: [
            { value: '', label: 'Standard' },
            { value: 'deep', label: 'Deep' },
          ],
        },
      ],
    },
    {
      title: 'Prompt Caching',
      helpText:
        'NanoGPT\'s OpenAI- and Gemini-routed models cache repeated context on their own, gratis and automatic. Anthropic-routed (Claude) models want asking: switch this on and NanoGPT places the cache checkpoints itself, so a long-running conversation re-reads its history at a tenth the price. The ledger\'s honest caveat — writing the cache costs a premium over plain input (1.25x for the five-minute shelf, 2x for the hour), so the savings arrive from the second turn onward. Mind the subscription, too: NanoGPT bills an explicitly cached request pay-as-you-go, outside any subscription that would otherwise cover the model.',
      fields: [
        {
          key: 'enablePromptCaching',
          label: 'Enable Prompt Caching',
          type: 'boolean',
          default: false,
          helpText:
            'Applies to Anthropic-routed (Claude) models; other routes ignore it and carry on with their own implicit caching.',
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

export const plugin: TextProviderPlugin = {
  metadata,

  icon: {
    viewBox: '0 0 24 24',
    paths: [
      // Ring and nucleus — a nod at the "nano" in NanoGPT
      {
        d: 'M12 4a8 8 0 110 16 8 8 0 010-16zm0 2.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11z',
        fill: 'currentColor',
      },
      {
        d: 'M12 10a2 2 0 110 4 2 2 0 010-4z',
        fill: 'currentColor',
      },
    ],
  },

  config,

  capabilities,

  attachmentSupport,

  messageFormat,
  charsPerToken: 3.5,
  toolFormat: 'openai',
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
    optionKey: 'reasoning_effort',
    enabledValues: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    disabledValues: ['none'],
  },

  createProvider: (_baseUrl?: string) => {
    return new NanoGPTProvider();
  },

  createImageProvider: (_baseUrl?: string) => {
    return new NanoGPTImageProvider();
  },

  createEmbeddingProvider: (baseUrl?: string) => {
    return new NanoGPTEmbeddingProvider(baseUrl);
  },

  getAvailableModels: async (apiKey: string, _baseUrl?: string) => {
    try {
      const provider = new NanoGPTProvider();
      const dynamic = await provider.getAvailableModels(apiKey);
      // Merge the live /models output with the curated static catalog so the
      // chat picker keeps working if NanoGPT omits a flagship name.
      const merged = new Set<string>(dynamic);
      for (const id of STATIC_MODEL_IDS) merged.add(id);
      // Image models live in their own listing, but belt-and-braces: keep the
      // curated image ids out of the chat picker if they ever leak in.
      for (const id of STATIC_IMAGE_MODEL_IDS) merged.delete(id);
      return Array.from(merged).sort();
    } catch (error) {
      logger.error(
        'Failed to fetch NanoGPT models',
        { context: 'plugin.getAvailableModels' },
        error instanceof Error ? error : undefined
      );
      return [...STATIC_MODEL_IDS].sort();
    }
  },

  getModelCatalog: async (apiKey: string, baseUrl?: string) => {
    logger.debug('Fetching NanoGPT model catalog', { context: 'plugin.getModelCatalog' });
    const catalog = await fetchNanoGPTModelCatalog(apiKey, baseUrl);
    logger.debug('NanoGPT model catalog ready', {
      context: 'plugin.getModelCatalog',
      count: catalog.length,
    });
    return catalog;
  },

  validateApiKey: async (apiKey: string, _baseUrl?: string) => {
    try {
      const provider = new NanoGPTProvider();
      return await provider.validateApiKey(apiKey);
    } catch (error) {
      logger.error(
        'Error validating NanoGPT API key',
        { context: 'plugin.validateApiKey' },
        error instanceof Error ? error : undefined
      );
      return false;
    }
  },

  getModelInfo: () => STATIC_MODELS,

  getEmbeddingModels: (): EmbeddingModelInfo[] => STATIC_EMBEDDING_MODELS,

  getImageProviderConstraints: (): ImageProviderConstraints => NANOGPT_IMAGE_CONSTRAINTS,

  /**
   * Image models with their LoRA capabilities. The curated families carry a
   * real `loraSupport` because their wire dialect is known statically —
   * NanoGPT's listing advertises a `lora` tag but leaves
   * `allowed_passthrough_parameters` empty, so the tag can say a model takes
   * adapters and never which spelling it wants. Models the live catalog tags
   * but the dialect table does not know are surfaced with the capability and
   * no mapping, and the request builder refuses to guess for them.
   */
  getImageGenerationModels: (): ImageGenerationModelInfo[] => getNanoGPTImageModels(),

  /**
   * Image-profile options, built per model from the cached detailed catalog:
   * the size list is the model's own advertised resolutions, the image count
   * its own `max_images`, and the diffusion dials appear only for the
   * open-weight families that read them.
   */
  getImageProviderOptionsSchema: (
    context?: ProviderOptionsSchemaContext
  ): ProviderOptionsSchema => getNanoGPTImageOptionsSchema(context?.modelName),

  /**
   * NanoGPT's API is OpenAI-compatible, so tools are passed through verbatim.
   */
  formatTools: (
    tools: (OpenAIToolDefinition | Record<string, unknown>)[]
  ): OpenAIToolDefinition[] => {
    try {
      const formatted: OpenAIToolDefinition[] = [];
      for (const tool of tools) {
        if (!('function' in tool)) {
          logger.warn('Skipping tool with invalid format', { context: 'plugin.formatTools' });
          continue;
        }
        formatted.push(tool as OpenAIToolDefinition);
      }
      return formatted;
    } catch (error) {
      logger.error(
        'Error formatting tools for NanoGPT',
        { context: 'plugin.formatTools' },
        error instanceof Error ? error : undefined
      );
      return [];
    }
  },

  parseToolCalls: (response: unknown): ToolCallRequest[] => {
    try {
      return parseOpenAIToolCalls(response);
    } catch (error) {
      logger.error(
        'Error parsing tool calls from NanoGPT response',
        { context: 'plugin.parseToolCalls' },
        error instanceof Error ? error : undefined
      );
      return [];
    }
  },

  hasTextToolMarkers(text: string): boolean {
    return hasAnyXMLToolMarkers(text);
  },

  parseTextToolCalls(text: string): ToolCallRequest[] {
    try {
      return parseAllXMLAsToolCalls(text);
    } catch (error) {
      logger.error(
        'Error parsing text tool calls',
        { context: 'nanogpt.parseTextToolCalls' },
        error instanceof Error ? error : undefined
      );
      return [];
    }
  },

  stripTextToolMarkers(text: string): string {
    return stripAllXMLToolMarkers(text);
  },
};

// Re-export the moderation provider for plugin system discovery
export { moderationPlugin } from './moderation-provider';

export default plugin;
