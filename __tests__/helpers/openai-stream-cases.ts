/**
 * Scripted Chat Completions exchanges for the four OpenAI-style providers of
 * batch D, and the one way to drive a provider through them, for the
 * stream-parity test (refactor-4-17-first-party-plugins.md §7 Phase 9).
 *
 * Each case is a request (`LLMParams`, less the model, which is the
 * provider's), the chunks a server streams back, and the completion it would
 * answer without streaming. `runOpenAIStreamCase` sends the case through a
 * provider's `streamMessage` and `sendMessage` over a fake OpenAI client and
 * records what the provider asked for (body, budget, client) and what it gave
 * the host (every stream chunk, the response).
 *
 * The outputs of the providers as they were before the stream loop was shared
 * were recorded into `__tests__/fixtures/plugins/openai-stream/<provider>-<case>.json`.
 * Changing a case here means recording the fixtures again from code known to
 * be right.
 */

import type { LLMParams, StreamChunk, TextProvider } from '@quilltap/plugin-sdk'

/** The four providers, by the short name the fixtures use. */
export const OPENAI_STREAM_PROVIDERS = ['openai-compatible', 'deepseek', 'nanogpt', 'z-ai'] as const
export type OpenAIStreamProvider = (typeof OPENAI_STREAM_PROVIDERS)[number]

/** The model each provider is asked for, unless a case names its own. */
export const DEFAULT_MODELS: Readonly<Record<OpenAIStreamProvider, string>> = {
  'openai-compatible': 'local-model',
  deepseek: 'deepseek-v4-flash',
  nanogpt: 'openai/gpt-5-mini',
  'z-ai': 'glm-5.2',
}

export interface OpenAIStreamCase {
  /** The request, less the model. */
  params: Omit<LLMParams, 'model'>
  /** A model for every provider, in place of `DEFAULT_MODELS`. */
  models?: Partial<Record<OpenAIStreamProvider, string>>
  /** What the server streams; a `{ throws: message }` entry fails the stream there. */
  chunks: unknown[]
  /** What the server answers without streaming. */
  completion: unknown
}

const weatherTool = {
  type: 'function',
  function: {
    name: 'get_weather',
    description: 'The weather in a town',
    parameters: { type: 'object', properties: { town: { type: 'string' } }, required: ['town'] },
  },
}

const shortRequest: Omit<LLMParams, 'model'> = {
  messages: [
    { role: 'system', content: 'You are a patient archivist.' },
    { role: 'user', content: 'What is the date on the ledger?' },
  ],
}

/** A tool loop in progress: two system blocks, an earlier call and its result. */
const toolLoopRequest: Omit<LLMParams, 'model'> = {
  messages: [
    { role: 'system', content: 'You are a patient archivist.' },
    { role: 'system', content: 'Weather lookups are allowed.' },
    { role: 'user', content: 'What is the weather in Coppergate?' },
    {
      role: 'assistant',
      content: '',
      reasoningContent: 'I should ask the weather service.',
      toolCalls: [{ id: 'call_a1', type: 'function', function: { name: 'get_weather', arguments: '{"town":"Coppergate"}' } }],
    },
    { role: 'tool', content: 'Fog, 9 degrees', toolCallId: 'call_a1' },
    { role: 'tool', content: 'A result with no call to answer' },
    { role: 'user', content: 'And in Tinmouth?' },
  ],
  temperature: 0.5,
  maxTokens: 1024,
  topP: 0.9,
  tools: [weatherTool],
}

function usage(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150, ...extra }
}

function delta(d: Record<string, unknown>, finish: string | null = null): Record<string, unknown> {
  return { id: 'chatcmpl-1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: d, finish_reason: finish }] }
}

function usageChunk(u: Record<string, unknown>): Record<string, unknown> {
  return { id: 'chatcmpl-1', object: 'chat.completion.chunk', choices: [], usage: u }
}

function completion(message: Record<string, unknown>, finish: string, u?: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 'chatcmpl-2',
    object: 'chat.completion',
    choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: finish }],
    ...(u ? { usage: u } : {}),
  }
}

export const OPENAI_STREAM_CASES: Readonly<Record<string, OpenAIStreamCase>> = {
  'plain-text': {
    params: shortRequest,
    chunks: [
      delta({ role: 'assistant', content: '' }),
      delta({ content: 'The ledger ' }),
      delta({ content: 'reads the ninth.' }),
      delta({}, 'stop'),
      usageChunk(usage()),
    ],
    completion: completion({ content: 'The ledger reads the ninth.' }, 'stop', usage()),
  },

  reasoning: {
    params: shortRequest,
    chunks: [
      delta({ role: 'assistant', reasoning_content: 'The ledger ' }),
      delta({ reasoning_content: 'is on the desk.' }),
      delta({ content: 'The ninth.' }),
      delta({}, 'stop'),
      usageChunk(usage()),
    ],
    completion: completion(
      { content: 'The ninth.', reasoning_content: 'The ledger is on the desk.' },
      'stop',
      usage()
    ),
  },

  'reasoning-field': {
    params: shortRequest,
    chunks: [
      delta({ role: 'assistant', reasoning: 'Weighing ' }),
      delta({ reasoning: 'the pages', reasoning_content: 'a legacy echo' }),
      delta({ reasoning_content: ' and the binding.' }),
      delta({ content: 'The ninth.' }, 'stop'),
      usageChunk(usage()),
    ],
    completion: completion(
      { content: 'The ninth.', reasoning: 'Weighing the pages.', reasoning_content: 'Legacy text.' },
      'stop',
      usage()
    ),
  },

  'reasoning-echo': {
    params: shortRequest,
    chunks: [
      delta({ role: 'assistant', content: 'The ninth, ' }),
      delta({ content: 'by the stamp.' }),
      delta({ reasoning: 'The ninth, ' }),
      delta({ reasoning: 'by the stamp.' }),
      delta({}, 'stop'),
      usageChunk(usage()),
    ],
    completion: completion({ content: 'The ninth.', reasoning: 'The ninth.' }, 'stop', usage()),
  },

  'reasoning-late': {
    params: shortRequest,
    chunks: [
      delta({ role: 'assistant', content: 'Yes.' }),
      delta({ reasoning: 'Ye' }),
      delta({ reasoning: 's, because the stamp is clear.' }),
      delta({ reasoning_content: ' Done.' }),
      delta({}, 'stop'),
      usageChunk(usage()),
    ],
    completion: completion({ content: 'Yes.', reasoning_content: 'Because the stamp is clear.' }, 'stop', usage()),
  },

  'tool-call': {
    params: { ...toolLoopRequest, toolChoice: 'auto' },
    chunks: [
      delta({ role: 'assistant', content: 'Asking the service.' }),
      delta({ tool_calls: [{ index: 0, id: 'call_b1', type: 'function', function: { name: 'get_weather', arguments: '' } }] }),
      delta({ tool_calls: [{ index: 0, function: { arguments: '{"town":' } }] }),
      delta({ tool_calls: [{ index: 0, function: { arguments: '"Tinmouth"}' } }] }),
      delta({ tool_calls: [{ index: 1, id: 'call_b2', type: 'function', function: { name: 'get_weather', arguments: '{"town":"Brassford"}' } }] }),
      delta({}, 'tool_calls'),
      usageChunk(usage()),
    ],
    completion: completion(
      {
        content: null,
        tool_calls: [
          { id: 'call_c1', type: 'function', function: { name: 'get_weather', arguments: '{"town":"Tinmouth"}' } },
          { id: 'call_c2', type: 'function', function: { name: 'get_weather', arguments: { town: 'Brassford' } } },
        ],
      },
      'tool_calls',
      usage()
    ),
  },

  'nameless-tool-call': {
    params: toolLoopRequest,
    chunks: [
      delta({ role: 'assistant', content: '' }),
      delta({ tool_calls: [{ index: 0, id: 'call_d1', type: 'function', function: { name: 'get_weather', arguments: '{"town":"Tinmouth"}' } }] }),
      delta({ tool_calls: [{ index: 1, function: { arguments: '{"town":' } }] }),
      delta({ tool_calls: [{ index: 1, function: { arguments: '"Nowhere"}' } }] }),
      delta({}, 'tool_calls'),
      usageChunk(usage()),
    ],
    completion: completion(
      {
        content: '',
        tool_calls: [
          { id: 'call_e1', type: 'function', function: { name: 'get_weather', arguments: '{"town":"Tinmouth"}' } },
          { id: 'call_e2', type: 'function', function: { arguments: '{"town":"Nowhere"}' } },
        ],
      },
      'tool_calls',
      usage()
    ),
  },

  'cache-openai': {
    params: shortRequest,
    chunks: [
      delta({ role: 'assistant', content: 'Cached.' }),
      delta({}, 'stop'),
      usageChunk(usage({ prompt_tokens: 1000, total_tokens: 1030, prompt_tokens_details: { cached_tokens: 800 } })),
    ],
    completion: completion(
      { content: 'Cached.' },
      'stop',
      usage({ prompt_tokens: 1000, total_tokens: 1030, prompt_tokens_details: { cached_tokens: 800 } })
    ),
  },

  'cache-deepseek': {
    params: shortRequest,
    chunks: [
      delta({ role: 'assistant', content: 'Cached.' }),
      delta({}, 'stop'),
      usageChunk(usage({ prompt_tokens: 1000, total_tokens: 1030, prompt_cache_hit_tokens: 700, prompt_cache_miss_tokens: 300 })),
    ],
    completion: completion(
      { content: 'Cached.' },
      'stop',
      usage({ prompt_tokens: 1000, total_tokens: 1030, prompt_cache_hit_tokens: 700, prompt_cache_miss_tokens: 300 })
    ),
  },

  'cache-anthropic': {
    params: shortRequest,
    chunks: [
      delta({ role: 'assistant', content: 'Cached.' }),
      delta({}, 'stop'),
      usageChunk(
        usage({
          prompt_tokens: 1000,
          total_tokens: 1030,
          cache_read_input_tokens: 600,
          cache_creation_input_tokens: 200,
          prompt_tokens_details: { cached_tokens: 500 },
        })
      ),
    ],
    completion: completion(
      { content: 'Cached.' },
      'stop',
      usage({ prompt_tokens: 1000, total_tokens: 1030, cache_creation_input_tokens: 200 })
    ),
  },

  'no-usage': {
    params: shortRequest,
    chunks: [delta({ role: 'assistant', content: 'No count.' }), delta({}, 'stop')],
    completion: completion({ content: 'No count.' }, 'stop'),
  },

  'usage-on-choice-chunk': {
    params: shortRequest,
    chunks: [
      delta({ role: 'assistant', content: 'Counted ' }),
      { ...delta({ content: 'inline.' }, 'stop'), usage: usage({ prompt_tokens_details: { cached_tokens: 20 } }) },
    ],
    completion: completion({ content: 'Counted inline.' }, 'length', usage()),
  },

  'stream-error': {
    params: shortRequest,
    chunks: [
      delta({ role: 'assistant', reasoning_content: 'Thinking', content: 'Half an ' }),
      delta({ content: 'answer' }),
      { throws: 'upstream connection reset' },
    ],
    completion: { choices: [] },
  },

  'request-options': {
    params: {
      messages: [
        { role: 'system', content: 'You are a patient archivist.' },
        { role: 'assistant', content: 'Good evening.' },
        {
          role: 'user',
          content: 'Read these.',
          attachments: [
            { id: 'att-1', filepath: '/files/a.png', filename: 'a.png', mimeType: 'image/png', size: 4, data: 'iVBORw==' },
            { id: 'att-2', filepath: '/files/b.pdf', filename: 'b.pdf', mimeType: 'application/pdf', size: 4, data: 'JVBERg==' },
            { id: 'att-3', filepath: '/files/c.jpg', filename: 'c.jpg', mimeType: 'image/jpeg', size: 4, url: 'https://images.example.test/c.jpg' },
            { id: 'att-4', filepath: '/files/d.jpg', filename: 'd.jpg', mimeType: 'image/jpeg', size: 4, url: '/api/v1/files/d' },
          ],
        },
      ],
      temperature: 0.2,
      maxTokens: 200000,
      stop: ['###'],
      cacheKey: 'qt-character-0123456789',
      requestTimeoutMs: 45000,
      webSearchEnabled: true,
      responseFormat: {
        type: 'json_schema',
        jsonSchema: { name: 'ledger', strict: true, schema: { type: 'object', properties: { date: { type: 'string' } } } },
      },
      tools: [weatherTool],
      toolChoice: 'required',
      profileParameters: {
        thinking: 'disabled',
        reasoning_effort: 'low',
        enablePromptCaching: true,
        cacheTTL: '1h',
        webSearchProvider: 'tavily',
        webSearchDepth: 'deep',
        top_k: '20',
        frequency_penalty: 0.3,
        chat_template_kwargs: '{"enable_thinking":false}',
        do_sample: false,
        unknown_key: 'never sent',
      },
    },
    models: { deepseek: 'deepseek-v4-pro', 'z-ai': 'glm-4.6' },
    chunks: [delta({ role: 'assistant', content: '{"date":"the ninth"}' }, 'stop'), usageChunk(usage())],
    completion: completion({ content: '{"date":"the ninth"}' }, 'stop', usage()),
  },
}

/** What a fake OpenAI client saw for one call. */
export interface OpenAIClientCall {
  clientOptions: Record<string, unknown>
  body: Record<string, unknown>
  requestOptions: Record<string, unknown> | undefined
}

/** The request as the server and the budget see it. */
export interface RecordedRequest {
  body: unknown
  /** The budget the call runs under: the request's own options, else the client's. */
  budget: { timeout: unknown; maxRetries: unknown }
  client: { apiKey: unknown; baseURL: unknown; quilltapUserAgent: boolean }
}

/** One recorded exchange; `error` in place of the output when the provider threw. */
export interface RecordedCase {
  stream: { request: RecordedRequest | null; chunks?: unknown[]; error?: string }
  send: { request: RecordedRequest | null; response?: unknown; error?: string }
}

/** A JSON round trip: what a reader of the value can tell apart, and nothing else. */
export function plain<T>(value: T): unknown {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function recordRequest(call: OpenAIClientCall | undefined): RecordedRequest | null {
  if (!call) return null
  const headers = (call.clientOptions.defaultHeaders ?? {}) as Record<string, unknown>
  const ua = headers['User-Agent']
  return {
    body: plain(call.body),
    budget: {
      timeout: call.requestOptions?.timeout ?? call.clientOptions.timeout,
      maxRetries: call.requestOptions?.maxRetries ?? call.clientOptions.maxRetries,
    },
    client: {
      apiKey: call.clientOptions.apiKey,
      baseURL: call.clientOptions.baseURL,
      quilltapUserAgent: typeof ua === 'string' && ua.startsWith('Quilltap/'),
    },
  }
}

/**
 * Send one case through a provider, streaming and not, and record both.
 *
 * @param provider The provider under test
 * @param model The model to ask for
 * @param testCase The case
 * @param answer Makes the fake client answer the next call with `response`,
 *   and returns what that client saw once the call is made
 */
export async function runOpenAIStreamCase(
  provider: TextProvider,
  model: string,
  testCase: OpenAIStreamCase,
  answer: (response: () => unknown) => () => OpenAIClientCall | undefined
): Promise<RecordedCase> {
  const params = { ...testCase.params, model } as LLMParams
  const result: RecordedCase = { stream: { request: null }, send: { request: null } }

  const streamCall = answer(() =>
    (async function* () {
      for (const chunk of testCase.chunks) {
        const throws = (chunk as { throws?: string }).throws
        if (throws !== undefined) throw new Error(throws)
        yield JSON.parse(JSON.stringify(chunk))
      }
    })()
  )
  const chunks: StreamChunk[] = []
  try {
    for await (const chunk of provider.streamMessage(params, 'sk-test-key')) chunks.push(chunk)
  } catch (error) {
    result.stream.error = error instanceof Error ? error.message : String(error)
  }
  result.stream.chunks = plain(chunks) as unknown[]
  result.stream.request = recordRequest(streamCall())

  const sendCall = answer(() => JSON.parse(JSON.stringify(testCase.completion)))
  try {
    result.send.response = plain(await provider.sendMessage(params, 'sk-test-key'))
  } catch (error) {
    result.send.error = error instanceof Error ? error.message : String(error)
  }
  result.send.request = recordRequest(sendCall())

  return result
}
