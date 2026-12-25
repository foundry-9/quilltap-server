/**
 * Ollama Provider Plugin for Quilltap
 * Main entry point that exports the plugin configuration
 *
 * This plugin provides:
 * - Chat completion using any Ollama-compatible model
 * - Support for local and remote Ollama servers
 * - Offline AI inference capabilities
 * - Support for multimodal models like llava
 * - Embeddings support through compatible models
 */

import type { EmbeddingModelInfo, ModelInfo, ProviderOptionsSchema } from '@quilltap/plugin-sdk';
import { createPluginLogger, defineProvider } from '@quilltap/plugin-sdk/runtime';
import { OllamaProvider } from './provider';
import { fetchOllamaModelCatalog } from './model-catalog';
import { DEFAULT_REQUEST_TIMEOUT_SECONDS } from './profile-options';
import { OllamaEmbeddingProvider } from './embedding-provider';

const logger = createPluginLogger('qtap-plugin-ollama');

/** Where an Ollama server listens unless told otherwise. */
const OLLAMA_DEFAULT_BASE_URL = 'http://localhost:11434';

/**
 * Plugin metadata configuration
 */
const metadata = {
  providerName: 'OLLAMA',
  displayName: 'Ollama',
  description: 'Local Ollama LLM models for offline AI inference',
  abbreviation: 'OLL',
} as const;

/**
 * Configuration requirements
 */
const config = {
  requiresApiKey: false,
  requiresBaseUrl: true,
  baseUrlLabel: 'Ollama Base URL',
  baseUrlDefault: OLLAMA_DEFAULT_BASE_URL,
} as const;

/**
 * What the chat provider supports beyond plain chat. The parts the plugin
 * exports (text and embedding) say what it offers.
 */
const capabilities = {
  webSearch: false,
  // The provider forwards native tool definitions and normalizes tool_calls,
  // and modern local models (Qwen3 family, Llama 3.x, …) handle them. The
  // per-profile "Allow tool use" checkbox remains the gate; models without
  // template tool support can use the pseudo-tool (simple-json) format.
  toolUse: true,
} as const;

/**
 * File attachment support
 */
const attachmentSupport = {
  supportsAttachments: false as const,
  supportedMimeTypes: [] as string[],
  description: 'File attachments not yet supported (requires multimodal model detection)',
  notes: 'Multimodal models like llava can process images, but require model-specific implementation',
};

/**
 * Message format support for multi-character chats
 * Ollama is conservative - name support varies by model
 */
const messageFormat = {
  supportsNameField: false,
  supportedRoles: [] as ('user' | 'assistant')[],
};

/**
 * Cheap model configuration for background tasks
 */
const cheapModels = {
  defaultModel: 'llama3.2:3b',
  recommendedModels: ['llama3.2:3b', 'llama3.2:1b', 'phi3:mini', 'mistral:7b', 'gemma2:2b'],
};

/**
 * Connection-profile options schema rendered by the Quilltap host.
 *
 * Every key is stored in the profile's `parameters` blob and read back by the
 * provider off `LLMParams.profileParameters` at call time — the control keys
 * through `resolveThinkSetting` / `resolveProfileTimeoutMs`, and the rest
 * through the allow-lists in `profile-options.ts`, which is the one place that
 * says what a profile may set. A field here whose key is in neither list goes
 * nowhere.
 */
const optionsSchema: ProviderOptionsSchema = {
  groups: [
    {
      title: 'Ollama Options',
      fields: [
        {
          key: 'enable_thinking',
          label: 'Enable Thinking',
          type: 'boolean',
          default: false,
          helpText:
            'Let thinking-capable models (Qwen3, DeepSeek-R1, and kin) reason before answering. ' +
            'Reasoning streams into the thinking display rather than the reply. When off (the default), ' +
            'the model is asked to answer directly — best when you need clean output such as JSON. ' +
            'Either way, any <think> blocks that leak into the reply are routed to the thinking display.',
        },
        {
          key: 'thinking_effort',
          label: 'Thinking Effort',
          type: 'enum',
          default: '',
          showIf: { field: 'enable_thinking', equals: true },
          enumValues: [
            { value: '', label: 'Model default', description: 'Let the model decide how long to think' },
            { value: 'low', label: 'Low', description: 'Shortest reasoning, quickest replies' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
            { value: 'max', label: 'Maximum', description: 'Longest reasoning, slowest replies' },
          ],
          helpText:
            'How long the model may reason before answering. On a local machine every reasoning token is ' +
            'wall-clock time, so this is the largest speed control you have. Needs a recent Ollama and a ' +
            'model whose template understands effort levels; older servers fall back to plain thinking.',
        },
        {
          key: 'keep_alive',
          label: 'Keep Model Loaded',
          type: 'enum',
          default: '',
          enumValues: [
            { value: '', label: 'Server default', description: 'Whatever your Ollama is configured to do' },
            { value: '0', label: 'Unload immediately', description: 'Free the memory as soon as the reply is done' },
            { value: '5m', label: '5 minutes' },
            { value: '30m', label: '30 minutes' },
            { value: '1h', label: '1 hour' },
            { value: '-1', label: 'Keep loaded', description: 'Never unload while the server runs' },
          ],
          helpText:
            'How long Ollama keeps this model in memory after a reply. The server unloads after five ' +
            'minutes by default, and reloading a large model costs half a minute on the next message. ' +
            'Set per profile, so a big chat model can stay resident while a small utility one unloads at ' +
            'once. Leave on "Server default" and your OLLAMA_KEEP_ALIVE setting is left entirely alone.',
        },
        {
          key: 'request_timeout_seconds',
          label: 'Request Timeout (seconds)',
          type: 'number',
          default: DEFAULT_REQUEST_TIMEOUT_SECONDS,
          helpText:
            `How long to wait for the server before giving up (default ${DEFAULT_REQUEST_TIMEOUT_SECONDS}). ` +
            'While streaming this covers only the wait for the first token, so a long answer is never cut ' +
            'off mid-sentence — but loading a large model and reading a long prompt both happen before that ' +
            'first token. Raise it if big models on a busy machine abort with "operation was aborted"; ' +
            'lower it if you would rather a stalled server fail quickly. Leave blank for the default.',
        },
      ],
    },
    {
      title: 'Sampling',
      helpText:
        'Sent only when filled in; blank leaves the model’s own default in charge. Model publishers ' +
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
          helpText:
            'Discourages tokens that have appeared at all. Some publishers recommend a value for ' +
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
          helpText: 'Fixes the sampler so the same prompt gives the same answer.',
        },
      ],
    },
  ],
};


/**
 * Static information about common Ollama models, for when the server is not
 * asked.
 */
const staticModelInfo: readonly ModelInfo[] = [
  {
    id: 'llama2',
    name: 'Llama 2',
    contextWindow: 4096,
    maxOutputTokens: 2048,
    supportsImages: false,
    supportsTools: false,
  },
  {
    id: 'neural-chat',
    name: 'Neural Chat',
    contextWindow: 4096,
    maxOutputTokens: 2048,
    supportsImages: false,
    supportsTools: false,
  },
  {
    id: 'mistral',
    name: 'Mistral',
    contextWindow: 8192,
    maxOutputTokens: 2048,
    supportsImages: false,
    supportsTools: false,
  },
  {
    id: 'llava',
    name: 'LLaVA (Vision)',
    contextWindow: 4096,
    maxOutputTokens: 2048,
    supportsImages: true,
    supportsTools: false,
  },
  {
    id: 'dolphin-mixtral',
    name: 'Dolphin Mixtral',
    contextWindow: 32768,
    maxOutputTokens: 4096,
    supportsImages: false,
    supportsTools: false,
  },
];

/**
 * Embedding models Ollama offers, as static information. The server's own
 * list (Fetch Installed Models) names the pulled models that can embed.
 */
const embeddingModels: readonly EmbeddingModelInfo[] = [
  {
    id: 'nomic-embed-text',
    name: 'Nomic Embed Text',
    dimensions: 768,
    description: 'High-quality open embedding model. Good balance of speed and accuracy.',
  },
  {
    id: 'mxbai-embed-large',
    name: 'MixedBread Embed Large',
    dimensions: 1024,
    description: 'Large embedding model with excellent performance.',
  },
  {
    id: 'all-minilm',
    name: 'All MiniLM',
    dimensions: 384,
    description: 'Fast and lightweight. Good for quick semantic search.',
  },
  {
    id: 'snowflake-arctic-embed',
    name: 'Snowflake Arctic Embed',
    dimensions: 1024,
    description: 'State-of-the-art retrieval embedding model.',
  },
];

/**
 * The Ollama Provider Plugin.
 *
 * Ollama needs no key: the key check asks whether the server answers, and
 * the model list is the pulled models that can chat. Tools go in the OpenAI format,
 * and a model that writes a call out as XML is read too.
 */
export const plugin = defineProvider({
  pluginName: 'qtap-plugin-ollama',
  metadata,
  config,

  icon: {
    viewBox: '0 0 24 24',
    paths: [
      { d: 'M7 2l2 5h6l2-5h-2l-1.5 3h-3L9 2H7zM12 8a6 6 0 100 12 6 6 0 000-12zm-2 4a1 1 0 110 2 1 1 0 010-2zm4 0a1 1 0 110 2 1 1 0 010-2z', fill: 'currentColor', fillRule: 'evenodd' },
    ],
  },

  provider: (baseUrl?: string) => new OllamaProvider(baseUrl || OLLAMA_DEFAULT_BASE_URL),

  text: {
    capabilities,
    attachmentSupport,
    messageFormat,
    charsPerToken: 3.5,
    cheapModels,
    defaultContextWindow: 8192, // Conservative default for local models

    /**
     * Connection-profile options schema rendered by the host's profile editor.
     */
    getProviderOptionsSchema: () => optionsSchema,

    /**
     * Which profile option decides whether a turn will be a thinking turn.
     * The host needs the answer to pick the multi-character turn anchor: Ollama
     * opens a thinking model's reasoning block from the chat template at the
     * start of the assistant turn, so a `[Name]` prefill means the block is
     * never opened and the reasoning is lost entirely (bug 68). No
     * `thinksByDefault` fallback applies here — Ollama's models are whatever the
     * user has pulled, so an unticked box is the only honest answer, and a
     * thinking-off profile rightly keeps the stronger prefill anchor.
     */
    thinkingTurnRule: {
      optionKey: 'enable_thinking',
      enabledValues: [true],
      disabledValues: [false],
    },

    /**
     * Live, detailed model list (context window, tools, vision, thinking).
     * Throws on failure so the host does not cache a partial list.
     */
    getModelCatalog: async (_apiKey: string, baseUrl?: string) => {
      const url = baseUrl || OLLAMA_DEFAULT_BASE_URL;
      logger.debug('Fetching Ollama model catalog', { context: 'plugin.getModelCatalog', baseUrl: url });
      return fetchOllamaModelCatalog(url);
    },

    getModelInfo: () => staticModelInfo.map((model) => ({ ...model })),

    // Ollama takes tools in the OpenAI format.
    tools: { format: 'openai' },
  },

  embedding: {
    createProvider: (baseUrl?: string) => new OllamaEmbeddingProvider(baseUrl || OLLAMA_DEFAULT_BASE_URL),
    getModels: () => embeddingModels.map((model) => ({ ...model })),
  },
});

export default plugin;
