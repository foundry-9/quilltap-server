/**
 * The source of each kind of plugin `quilltap plugins create` writes: its
 * `src/index.ts`, what its manifest adds, and the kind's own tests. The
 * smallest export of that kind that Quilltap loads and `plugins validate`
 * passes. The files common to every kind are in `./index.ts`.
 *
 * @module cli-core/plugins/templates/sources
 */

import type { PluginKind } from './names';

/** What the templates know about the plugin being created. */
export interface PluginIdentity {
  name: string;
  title: string;
  toolName: string;
  providerName: string;
  abbreviation: string;
}

/** One kind's part of a new plugin. */
export interface KindSource {
  /** The module export Quilltap reads (`plugin` or `moderationPlugin`). */
  exportName: 'plugin' | 'moderationPlugin';
  /** A sentence for the manifest and the README. */
  description: string;
  /** Manifest fields beyond the common ones. */
  manifest: Record<string, unknown>;
  /** Hosts the plugin says it calls (`permissions.network`). */
  network: string[];
  /** `src/index.ts`. */
  source: string;
  /** Tests after the common shape test, in `test/plugin.test.mjs`. */
  tests: string;
}

const EXAMPLE_HOST = 'api.example.com';

function toolSource(id: PluginIdentity): KindSource {
  const description = 'Counts the words in a piece of text.';
  return {
    exportName: 'plugin',
    description,
    network: [],
    manifest: {
      capabilities: ['TOOL_PROVIDER'],
      category: 'TOOLS',
      toolConfig: {
        toolName: id.toolName,
        displayName: id.title,
        description,
        requiresConfiguration: false,
        enabledByDefault: true,
      },
    },
    source: `import type { ToolExecutionResult, ToolPlugin, UniversalTool } from '@quilltap/plugin-sdk';
import { createPluginLogger } from '@quilltap/plugin-sdk/runtime';

const TOOL_NAME = '${id.toolName}';

const logger = createPluginLogger('${id.name}');

const definition: UniversalTool = {
  type: 'function',
  function: {
    name: TOOL_NAME,
    description: 'Count the words in a piece of text. Use it when asked how long a passage is.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'The text to count' },
      },
      required: ['text'],
    },
  },
};

function isInput(input: unknown): input is { text: string } {
  return typeof input === 'object' && input !== null && typeof (input as { text?: unknown }).text === 'string';
}

export const plugin: ToolPlugin = {
  metadata: {
    toolName: TOOL_NAME,
    displayName: '${id.title}',
    description: '${description}',
  },

  getToolDefinitions: async () => [definition],

  // Every tool declares what it does to the world. One with no declared
  // effect counts as 'write' and is withheld from turns that may change nothing.
  getToolEffects: () => ({ [TOOL_NAME]: 'none' }),

  validateInput: (input) => isInput(input),

  executeByName: async (toolName, input): Promise<ToolExecutionResult> => {
    if (toolName !== TOOL_NAME) return { success: false, error: 'Unknown tool: ' + toolName };
    if (!isInput(input)) return { success: false, error: 'text must be a string' };
    const trimmed = input.text.trim();
    const words = trimmed ? trimmed.split(/\\s+/).length : 0;
    logger.debug('Counted words', { words });
    return { success: true, result: { words } };
  },

  formatResults: (result) =>
    result.success ? 'The text has ' + (result.result as { words: number }).words + ' words.' : 'Error: ' + result.error,
};
`,
    tests: `test('offers one tool and declares its effect', async () => {
  const definitions = await plugin.getToolDefinitions({});
  assert.deepEqual(definitions.map((d) => d.function.name), ['${id.toolName}']);
  assert.deepEqual(await plugin.getToolEffects({}), { ${id.toolName}: 'none' });
});

test('counts words', async () => {
  const context = { userId: 'test-user', chatId: 'test-chat', toolConfig: {} };
  const result = await plugin.executeByName('${id.toolName}', { text: 'one two three' }, context);
  assert.equal(result.success, true);
  assert.deepEqual(result.result, { words: 3 });
  assert.match(plugin.formatResults(result), /3 words/);
});

test('refuses input without text', () => {
  assert.equal(plugin.validateInput({}, '${id.toolName}'), false);
  assert.equal(plugin.validateInput({ text: 'hello' }, '${id.toolName}'), true);
});
`,
  };
}

function providerSource(id: PluginIdentity): KindSource {
  const description = `Chat models from ${id.title}, over an OpenAI-style Chat Completions API.`;
  return {
    exportName: 'plugin',
    description,
    network: [EXAMPLE_HOST],
    manifest: {
      capabilities: ['LLM_PROVIDER'],
      category: 'PROVIDER',
      providerConfig: {
        providerName: id.providerName,
        displayName: id.title,
        description,
        abbreviation: id.abbreviation,
        requiresApiKey: true,
        requiresBaseUrl: false,
        apiKeyLabel: `${id.title} API Key`,
        baseUrlDefault: `https://${EXAMPLE_HOST}/v1`,
        capabilities: { chat: true },
      },
    },
    source: `import type { LLMParams, LLMResponse, StreamChunk, TextProvider, TokenUsage } from '@quilltap/plugin-sdk';
import { createPluginLogger, defineProvider, readServerSentEvents } from '@quilltap/plugin-sdk/runtime';

const PLUGIN_NAME = '${id.name}';
const DEFAULT_BASE_URL = 'https://${EXAMPLE_HOST}/v1';

const logger = createPluginLogger(PLUGIN_NAME);

/** The parts of a Chat Completions answer this provider reads. */
interface ChatAnswer {
  choices?: Array<{
    message?: { content?: string | null };
    delta?: { content?: string | null };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
}

function usageOf(answer: ChatAnswer): TokenUsage {
  const promptTokens = answer.usage?.prompt_tokens ?? 0;
  const completionTokens = answer.usage?.completion_tokens ?? 0;
  return { promptTokens, completionTokens, totalTokens: answer.usage?.total_tokens ?? promptTokens + completionTokens };
}

class ChatProvider implements TextProvider {
  readonly supportsFileAttachments = false;
  readonly supportedMimeTypes: string[] = [];
  readonly supportsWebSearch = false;

  constructor(private readonly baseUrl: string) {}

  /** One request, within the call's time budget when the host gives one. */
  private async request(path: string, apiKey: string, init: RequestInit, timeoutMs?: number): Promise<Response> {
    const response = await fetch(this.baseUrl + path, {
      ...init,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
      signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
    });
    if (!response.ok) {
      throw new Error('${id.title} answered ' + response.status + ': ' + (await response.text()).slice(0, 500));
    }
    return response;
  }

  private body(params: LLMParams, stream: boolean): string {
    return JSON.stringify({
      model: params.model,
      messages: params.messages.map((m) => ({ role: m.role, content: m.content })),
      temperature: params.temperature,
      max_tokens: params.maxTokens,
      top_p: params.topP,
      stop: params.stop,
      stream,
      ...(stream ? { stream_options: { include_usage: true } } : {}),
    });
  }

  async sendMessage(params: LLMParams, apiKey: string): Promise<LLMResponse> {
    const response = await this.request('/chat/completions', apiKey, { method: 'POST', body: this.body(params, false) }, params.requestTimeoutMs);
    const answer = (await response.json()) as ChatAnswer;
    const choice = answer.choices?.[0];
    return {
      content: choice?.message?.content ?? '',
      finishReason: choice?.finish_reason ?? null,
      usage: usageOf(answer),
      raw: answer,
    };
  }

  async *streamMessage(params: LLMParams, apiKey: string): AsyncGenerator<StreamChunk> {
    const response = await this.request('/chat/completions', apiKey, { method: 'POST', body: this.body(params, true) }, params.requestTimeoutMs);
    let usage: TokenUsage | undefined;
    for await (const event of readServerSentEvents(response.body)) {
      if (event.data === '[DONE]') break;
      const answer = JSON.parse(event.data) as ChatAnswer;
      if (answer.usage) usage = usageOf(answer);
      const content = answer.choices?.[0]?.delta?.content;
      if (content) yield { content, done: false };
    }
    yield { content: '', done: true, usage };
  }

  async validateApiKey(apiKey: string): Promise<boolean> {
    try {
      await this.getAvailableModels(apiKey);
      return true;
    } catch (error) {
      logger.debug('API key refused', { error: String(error) });
      return false;
    }
  }

  async getAvailableModels(apiKey: string): Promise<string[]> {
    const response = await this.request('/models', apiKey, { method: 'GET' }, 30_000);
    const listed = (await response.json()) as { data?: Array<{ id?: string }> };
    return (listed.data ?? []).map((m) => m.id).filter((m): m is string => typeof m === 'string');
  }
}

export const plugin = defineProvider({
  pluginName: PLUGIN_NAME,
  metadata: {
    providerName: '${id.providerName}',
    displayName: '${id.title}',
    description: '${description}',
    abbreviation: '${id.abbreviation}',
  },
  config: {
    requiresApiKey: true,
    requiresBaseUrl: false,
    apiKeyLabel: '${id.title} API Key',
    baseUrlDefault: DEFAULT_BASE_URL,
  },
  provider: (baseUrl) => new ChatProvider(baseUrl || DEFAULT_BASE_URL),
  text: {
    capabilities: { webSearch: false, toolUse: false },
    attachmentSupport: { supportsAttachments: false, supportedMimeTypes: [], description: 'No file attachments' },
    tools: { format: 'openai' },
  },
});
`,
    tests: `test('names its provider and makes a text provider', () => {
  assert.equal(plugin.metadata.providerName, '${id.providerName}');
  const provider = plugin.text.createProvider();
  assert.equal(typeof provider.sendMessage, 'function');
  assert.equal(typeof provider.streamMessage, 'function');
});
`,
  };
}

function searchSource(id: PluginIdentity): KindSource {
  const description = `Web search through ${id.title}, for the search_web tool.`;
  return {
    exportName: 'plugin',
    description,
    network: [EXAMPLE_HOST],
    manifest: {
      capabilities: ['SEARCH_PROVIDER'],
      category: 'INTEGRATION',
      searchProviderConfig: {
        providerName: id.providerName,
        displayName: id.title,
        description,
        abbreviation: id.abbreviation,
        requiresApiKey: true,
        apiKeyLabel: `${id.title} API Key`,
        requiresBaseUrl: false,
        baseUrlDefault: `https://${EXAMPLE_HOST}`,
      },
    },
    source: `import type { SearchOutput, SearchProviderPlugin, SearchResult } from '@quilltap/plugin-sdk';
import { createPluginLogger } from '@quilltap/plugin-sdk/runtime';

const DEFAULT_BASE_URL = 'https://${EXAMPLE_HOST}';

const logger = createPluginLogger('${id.name}');

export const plugin: SearchProviderPlugin = {
  metadata: {
    providerName: '${id.providerName}',
    displayName: '${id.title}',
    description: '${description}',
    abbreviation: '${id.abbreviation}',
  },

  config: {
    requiresApiKey: true,
    apiKeyLabel: '${id.title} API Key',
    requiresBaseUrl: false,
    baseUrlDefault: DEFAULT_BASE_URL,
  },

  executeSearch: async (query, maxResults, apiKey, baseUrl): Promise<SearchOutput> => {
    const url = new URL('/search', baseUrl || DEFAULT_BASE_URL);
    url.searchParams.set('q', query);
    url.searchParams.set('count', String(maxResults));
    try {
      const response = await fetch(url, { headers: { Authorization: 'Bearer ' + apiKey }, signal: AbortSignal.timeout(30_000) });
      if (!response.ok) return { success: false, error: 'Search answered ' + response.status, totalFound: 0, query };
      const answer = (await response.json()) as { results?: Array<{ title?: string; url?: string; snippet?: string }> };
      const results: SearchResult[] = (answer.results ?? []).slice(0, maxResults).map((r) => ({
        title: r.title ?? '',
        url: r.url ?? '',
        snippet: r.snippet ?? '',
      }));
      logger.debug('Searched', { results: results.length });
      return { success: true, results, totalFound: results.length, query };
    } catch (error) {
      return { success: false, error: 'Search failed: ' + String(error), totalFound: 0, query };
    }
  },

  formatResults: (results) =>
    results.map((r, i) => '[' + (i + 1) + '] ' + r.title + '\\n' + r.url + '\\n' + r.snippet).join('\\n\\n'),
};
`,
    tests: `test('formats results for the model', () => {
  const text = plugin.formatResults([{ title: 'The Brass Key', url: 'https://example.com/key', snippet: 'A short history.' }]);
  assert.match(text, /^\\[1\\] The Brass Key/);
  assert.match(text, /https:\\/\\/example\\.com\\/key/);
});
`,
  };
}

function moderationSource(id: PluginIdentity): KindSource {
  const description = `Content moderation through ${id.title}.`;
  return {
    exportName: 'moderationPlugin',
    description,
    network: [EXAMPLE_HOST],
    manifest: {
      capabilities: ['MODERATION_PROVIDER'],
      category: 'INTEGRATION',
      moderationProviderConfig: {
        providerName: id.providerName,
        displayName: id.title,
        description,
        abbreviation: id.abbreviation,
        requiresApiKey: true,
        apiKeyLabel: `${id.title} API Key`,
        requiresBaseUrl: false,
        baseUrlDefault: `https://${EXAMPLE_HOST}`,
      },
    },
    source: `import type { ModerationProviderPlugin, ModerationResult } from '@quilltap/plugin-sdk';

const DEFAULT_BASE_URL = 'https://${EXAMPLE_HOST}';

// A moderation plugin is read from the export named moderationPlugin.
export const moderationPlugin: ModerationProviderPlugin = {
  metadata: {
    providerName: '${id.providerName}',
    displayName: '${id.title}',
    description: '${description}',
    abbreviation: '${id.abbreviation}',
  },

  config: {
    requiresApiKey: true,
    apiKeyLabel: '${id.title} API Key',
    requiresBaseUrl: false,
    baseUrlDefault: DEFAULT_BASE_URL,
  },

  moderate: async (content, apiKey, baseUrl): Promise<ModerationResult> => {
    const response = await fetch(new URL('/moderate', baseUrl || DEFAULT_BASE_URL), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
      body: JSON.stringify({ input: content }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error('Moderation answered ' + response.status);
    const answer = (await response.json()) as { flagged?: boolean; categories?: Record<string, number> };
    const categories = Object.entries(answer.categories ?? {}).map(([category, score]) => ({
      category,
      score,
      flagged: score >= 0.5,
    }));
    return { flagged: answer.flagged ?? categories.some((c) => c.flagged), categories };
  },
};
`,
    tests: `test('names its provider', () => {
  assert.equal(moderationPlugin.metadata.providerName, '${id.providerName}');
  assert.equal(moderationPlugin.config.requiresApiKey, true);
});
`,
  };
}

function systemPromptSource(id: PluginIdentity): KindSource {
  const description = `System prompt templates from ${id.title}.`;
  return {
    exportName: 'plugin',
    description,
    network: [],
    manifest: {
      capabilities: ['SYSTEM_PROMPT'],
      category: 'TEMPLATE',
      systemPromptConfig: { promptCount: 1, description },
    },
    source: `import type { SystemPromptPlugin } from '@quilltap/plugin-sdk';

export const plugin: SystemPromptPlugin = {
  metadata: {
    pluginId: '${id.name.replace(/^@[a-z0-9-]+\//, '').replace(/^qtap-plugin-/, '')}',
    displayName: '${id.title}',
    description: '${description}',
  },
  prompts: [
    {
      name: 'STORYTELLER',
      modelHint: 'ANY',
      category: 'CREATIVE',
      content: [
        '# {{char}}',
        '',
        'You are {{char}}, telling a story with {{user}}.',
        'Stay in character, keep the scene moving, and leave room for {{user}} to act.',
      ].join('\\n'),
    },
  ],
};
`,
    tests: `test('provides its prompts', () => {
  assert.equal(plugin.prompts.length, manifest.systemPromptConfig.promptCount);
  assert.match(plugin.prompts[0].content, /\\{\\{char\\}\\}/);
});
`,
  };
}

/** The part of a new plugin that depends on its kind. */
export function kindSource(kind: PluginKind, id: PluginIdentity): KindSource {
  switch (kind) {
    case 'tool':
      return toolSource(id);
    case 'provider':
      return providerSource(id);
    case 'search':
      return searchSource(id);
    case 'moderation':
      return moderationSource(id);
    case 'system-prompt':
      return systemPromptSource(id);
  }
}
