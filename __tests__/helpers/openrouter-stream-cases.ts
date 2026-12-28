/**
 * Scripted Chat Completions exchanges for the OpenRouter text provider, and
 * the one way to drive it through them, for the stream-parity test
 * (refactor-4-17-first-party-plugins.md §7 Phase 10: "the Phase 8 and 9
 * parity tests extended to the batch").
 *
 * OpenRouter speaks Chat Completions over a plain `fetch` and a hand SSE
 * reader, not an OpenAI client, so each case is a request (`LLMParams`, less
 * the model), the server-sent events the fake server streams back, and the
 * JSON it would answer without streaming. `runOpenRouterStreamCase` replaces
 * `global.fetch`, sends the case through the provider's `streamMessage` and
 * `sendMessage`, and records every fetch the provider made (URL, method,
 * headers, body, whether it carried a signal) and what it gave the host
 * (every stream chunk, the response, or the error).
 *
 * The stream body is delivered in byte chunks cut at awkward places (mid-line,
 * mid-character) so the reader's buffering is exercised, not just its parser.
 *
 * The outputs of the provider as it was before it moved onto the plugin SDK
 * were recorded into `__tests__/fixtures/plugins/openrouter-stream/<case>.json`.
 * Changing a case here means recording the fixtures again from code known to
 * be right.
 */

import type { LLMParams, StreamChunk, TextProvider } from '@quilltap/plugin-sdk'

/** The model asked for, unless a case names its own. */
export const DEFAULT_OPENROUTER_MODEL = 'openai/gpt-5-mini'

/** The key every case is sent with. */
export const OPENROUTER_TEST_KEY = 'sk-or-test'

/** `process.env.BASE_URL` while a case runs (the HTTP-Referer header reads it). */
export const OPENROUTER_TEST_BASE_URL = 'https://quilltap.example.test'

/**
 * One thing the fake server streams:
 * - an object: written as `data: <json>\n\n`;
 * - `{ raw: text }`: written verbatim (comments, `[DONE]`, malformed lines,
 *   other framings — include your own line endings);
 * - `{ throws: message }`: the body reader fails there with `Error(message)`.
 */
export type OpenRouterStreamEvent = Record<string, unknown> | { raw: string } | { throws: string }

/** An HTTP error the fake server answers with in place of a body. */
export interface OpenRouterHttpError {
  status: number
  body: string
}

export interface OpenRouterStreamCase {
  /** The request, less the model. */
  params: Omit<LLMParams, 'model'>
  /** The model, in place of `DEFAULT_OPENROUTER_MODEL`. */
  model?: string
  /** What the server streams. */
  events: OpenRouterStreamEvent[]
  /** What the server answers without streaming. */
  completion: unknown
  /** Answer the streaming call with this HTTP error instead. */
  streamHttpError?: OpenRouterHttpError
  /** Answer the non-streaming call with this HTTP error instead. */
  sendHttpError?: OpenRouterHttpError
}

const weatherTool = {
  type: 'function',
  function: {
    name: 'get_weather',
    description: 'The weather in a town',
    parameters: { type: 'object', properties: { town: { type: 'string' } }, required: ['town'] },
  },
}

/** A tool in the flat (non-OpenAI) shape, which the body builder reshapes. */
const flatTool = {
  name: 'roll_dice',
  description: 'Roll some dice',
  parameters: { type: 'object', properties: { sides: { type: 'number' } } },
}

const shortRequest: Omit<LLMParams, 'model'> = {
  messages: [
    { role: 'system', content: 'You are a patient archivist.' },
    { role: 'user', content: 'What is the date on the ledger?' },
  ],
}

/** A tool loop in progress: two system blocks, an earlier call, its result and an orphan result. */
const toolLoopRequest: Omit<LLMParams, 'model'> = {
  messages: [
    { role: 'system', content: 'You are a patient archivist.' },
    { role: 'system', content: 'Weather lookups are allowed.' },
    { role: 'user', content: 'What is the weather in Coppergate?' },
    {
      role: 'assistant',
      content: '',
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
  return {
    id: 'gen-1',
    provider: 'OpenAI',
    model: 'openai/gpt-5-mini',
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: d, finish_reason: finish }],
  }
}

function usageChunk(u: Record<string, unknown>): Record<string, unknown> {
  return { id: 'gen-1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: '' }, finish_reason: null }], usage: u }
}

function completion(message: Record<string, unknown>, finish: string, u?: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 'gen-2',
    object: 'chat.completion',
    choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: finish }],
    ...(u ? { usage: u } : {}),
  }
}

const DONE = { raw: 'data: [DONE]\n\n' }
const KEEP_ALIVE = { raw: ': OPENROUTER PROCESSING\n\n' }

/** A long history (over twenty messages) ending in a tool loop, for the mid-history breakpoint. */
function longHistory(): LLMParams['messages'] {
  const messages: LLMParams['messages'] = [
    { role: 'system', content: 'You are Wilberforce Plumtree, a clockwork butler.' },
    { role: 'system', content: 'The household is in Brassford.' },
  ]
  for (let i = 1; i <= 10; i++) {
    messages.push({ role: 'user', content: `Question ${i} about the boiler.` })
    messages.push({ role: 'assistant', content: `Answer ${i}: the boiler hums.` })
  }
  messages.push({ role: 'user', content: 'Check the weather in Tinmouth.', cacheControl: { type: 'ephemeral' } })
  messages.push({
    role: 'assistant',
    content: '',
    toolCalls: [{ id: 'call_h1', type: 'function', function: { name: 'get_weather', arguments: '{"town":"Tinmouth"}' } }],
  })
  messages.push({ role: 'tool', content: 'Rain, 7 degrees', toolCallId: 'call_h1' })
  return messages
}

export const OPENROUTER_STREAM_CASES: Readonly<Record<string, OpenRouterStreamCase>> = {
  'plain-text': {
    params: shortRequest,
    events: [
      KEEP_ALIVE,
      delta({ role: 'assistant', content: '' }),
      delta({ content: 'The ledger — café ' }),
      { raw: 'data: {"not json\n\n' },
      delta({ content: 'reads the ninth ✓.' }),
      delta({ content: '' }, 'stop'),
      usageChunk(usage({ cost: 0.00042 })),
      DONE,
    ],
    completion: completion({ content: 'The ledger — café reads the ninth ✓.' }, 'stop', usage({ cost: 0.00042 })),
  },

  'reasoning-field': {
    params: shortRequest,
    events: [
      delta({ role: 'assistant', content: '', reasoning: 'Weighing ' }),
      delta({ reasoning: 'the pages', reasoning_details: [{ type: 'reasoning.text', text: 'the pages' }] }),
      delta({ reasoning: '' }),
      delta({ reasoning: ' and the binding.' }),
      delta({ content: 'The ninth.' }),
      delta({}, 'stop'),
      usageChunk(usage({ completion_tokens_details: { reasoning_tokens: 12 } })),
      DONE,
    ],
    completion: completion(
      { content: 'The ninth.', reasoning: 'Weighing the pages and the binding.' },
      'stop',
      usage({ completion_tokens_details: { reasoning_tokens: 12 } })
    ),
  },

  'reasoning-details': {
    params: shortRequest,
    model: 'google/gemini-3-pro',
    events: [
      delta({ role: 'assistant', content: '', reasoning_details: [{ type: 'reasoning.text', text: 'First, ', format: 'unknown', index: 0 }] }),
      delta({ reasoning_details: [{ type: 'reasoning.summary', summary: 'the stamp; ', index: 1 }] }),
      delta({ reasoning_details: [{ type: 'reasoning.summary', text: 'then the ink; ', index: 2 }] }),
      delta({ reasoning_details: [{ type: 'reasoning.encrypted', data: 'ZW5jcnlwdGVk', index: 3 }] }),
      delta({
        reasoning_details: [
          { type: 'reasoning.text', text: 'last, ' },
          { type: 'reasoning.encrypted', data: 'c2VjcmV0' },
          { type: 'reasoning.text', text: 'the seal.' },
          { type: 'reasoning.unknown', text: 'never read' },
        ],
      }),
      delta({ content: 'Sealed on the ninth.' }, 'stop'),
      usageChunk(usage()),
      DONE,
    ],
    completion: completion(
      {
        content: 'Sealed on the ninth.',
        reasoning_details: [{ type: 'reasoning.text', text: 'The seal.' }],
      },
      'stop',
      usage()
    ),
  },

  'tool-call': {
    params: { ...toolLoopRequest, toolChoice: 'auto' },
    events: [
      delta({ role: 'assistant', content: 'Asking the service.' }),
      delta({ tool_calls: [{ index: 0, id: 'call_b1', type: 'function', function: { name: 'get_', arguments: '' } }] }),
      delta({ tool_calls: [{ index: 0, function: { name: 'weather', arguments: '{"town":' } }] }),
      delta({ tool_calls: [{ index: 0, function: { arguments: '"Tinmouth"}' } }] }),
      delta({ tool_calls: [{ index: 1, id: 'call_b2', type: 'function', function: { name: 'get_weather', arguments: '{"town":"Brassford"}' } }] }),
      delta({}, 'tool_calls'),
      usageChunk(usage()),
      DONE,
    ],
    completion: completion(
      {
        content: null,
        tool_calls: [
          { id: 'call_c1', type: 'function', function: { name: 'get_weather', arguments: '{"town":"Tinmouth"}' } },
          { id: 'call_c2', type: 'function', function: { name: 'get_weather', arguments: '{"town":"Brassford"}' } },
        ],
      },
      'tool_calls',
      usage()
    ),
  },

  'nameless-tool-call': {
    params: toolLoopRequest,
    events: [
      delta({ role: 'assistant', content: '' }),
      delta({ tool_calls: [{ index: 0, id: 'call_d1', type: 'function', function: { name: 'get_weather', arguments: '{"town":"Tinmouth"}' } }] }),
      delta({ tool_calls: [{ index: 1, function: { arguments: '{"town":' } }] }),
      delta({ tool_calls: [{ index: 1, function: { arguments: '"Nowhere"}' } }] }),
      delta({}, 'tool_calls'),
      usageChunk(usage()),
      DONE,
    ],
    completion: completion(
      {
        content: '',
        tool_calls: [
          { id: 'call_e1', type: 'function', function: { name: 'get_weather', arguments: '{"town":"Tinmouth"}' } },
          { id: 'call_e2', type: 'function', function: { name: '', arguments: '{"town":"Nowhere"}' } },
        ],
      },
      'tool_calls',
      usage()
    ),
  },

  'cache-usage': {
    params: shortRequest,
    model: 'anthropic/claude-sonnet-4.5',
    events: [
      delta({ role: 'assistant', content: 'Cached.' }),
      delta({}, 'stop'),
      usageChunk(
        usage({
          prompt_tokens: 1000,
          total_tokens: 1030,
          cost: 0.0123,
          prompt_tokens_details: { cached_tokens: 800, cache_write_tokens: 150 },
        })
      ),
      DONE,
    ],
    completion: completion(
      { content: 'Cached.' },
      'stop',
      usage({ prompt_tokens: 1000, total_tokens: 1030, cost: 0.0123, prompt_tokens_details: { cached_tokens: 800, cache_write_tokens: 150 } })
    ),
  },

  'cache-write-only': {
    params: shortRequest,
    model: 'anthropic/claude-sonnet-4.5',
    events: [
      delta({ role: 'assistant', content: 'Written.' }, 'stop'),
      usageChunk(usage({ prompt_tokens: 1000, total_tokens: 1030, prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 900 } })),
      DONE,
    ],
    completion: completion(
      { content: 'Written.' },
      'stop',
      usage({ prompt_tokens: 1000, total_tokens: 1030, prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 900 } })
    ),
  },

  'no-usage': {
    params: shortRequest,
    events: [delta({ role: 'assistant', content: 'No count.' }), delta({}, 'stop'), DONE],
    completion: completion({ content: 'No count.' }, 'stop'),
  },

  refusal: {
    params: shortRequest,
    events: [
      delta({ role: 'assistant', content: '' }),
      delta({ refusal: 'I cannot help ' }),
      delta({ refusal: 'with that ledger.' }),
      delta({}, 'stop'),
      usageChunk(usage()),
      DONE,
    ],
    completion: completion({ content: null, refusal: 'I cannot help with that ledger.' }, 'stop', usage()),
  },

  'content-filter': {
    params: shortRequest,
    events: [
      delta({ role: 'assistant', content: 'The ledger says' }),
      delta({}, 'content_filter'),
      usageChunk(usage()),
      DONE,
    ],
    completion: completion({ content: 'The ledger says' }, 'content_filter', usage()),
  },

  'finish-length': {
    params: shortRequest,
    events: [
      delta({ role: 'assistant', content: 'The ledger reads the' }, 'length'),
      delta({ content: '' }, null),
      usageChunk(usage()),
      DONE,
    ],
    completion: { id: 'gen-2', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'The ledger reads the' } }], usage: usage() },
  },

  'sse-framing': {
    params: shortRequest,
    events: [
      { raw: 'event: message\nid: 1\nretry: 1000\n' },
      { raw: `data: ${JSON.stringify(delta({ role: 'assistant', content: 'One, ' }))}\r\n\r\n` },
      { raw: `data:${JSON.stringify(delta({ content: 'two (no space), ' }))}\n\n` },
      { raw: `data: ${JSON.stringify(delta({ content: 'three, ' }))}\n` },
      { raw: `data: ${JSON.stringify(delta({ content: 'four.' }, 'stop'))}\n\n` },
      { raw: 'data: [DONE]\n\n' },
      { raw: `data: ${JSON.stringify(usageChunk(usage()))}` },
    ],
    completion: completion({ content: 'One, two, three, four.' }, 'stop', usage()),
  },

  'http-error': {
    params: shortRequest,
    events: [],
    completion: completion({ content: 'never sent' }, 'stop'),
    streamHttpError: { status: 429, body: '{"error":{"message":"Rate limit exceeded","code":429}}' },
    sendHttpError: { status: 502, body: 'Bad gateway' },
  },

  'stream-error': {
    params: shortRequest,
    events: [
      delta({ role: 'assistant', reasoning: 'Thinking', content: 'Half an ' }),
      delta({ content: 'answer' }),
      { raw: 'data: {"choices":[{"delta":{"content":"cut' },
      { throws: 'upstream connection reset' },
    ],
    completion: { choices: [] },
  },

  // OpenRouter's documented shape for a provider that fails after the reply
  // has begun: HTTP 200, a top-level `error`, and finish reason `error`.
  'error-mid-stream': {
    params: toolLoopRequest,
    events: [
      delta({ role: 'assistant', content: 'Half an ' }),
      delta({ content: 'answer' }),
      delta({ tool_calls: [{ index: 0, id: 'call_e1', type: 'function', function: { name: 'get_weather', arguments: '{"town":"Tinmouth"}' } }] }),
      { ...delta({ content: '' }, 'error'), error: { code: 'server_error', message: 'Provider disconnected unexpectedly' } },
      DONE,
    ],
    completion: {
      ...completion({ content: 'Half an answer' }, 'error', usage()),
      error: { code: 502, message: 'Provider returned error', metadata: { provider_name: 'Together', raw: 'upstream closed' } },
    },
  },

  'request-options': {
    model: 'anthropic/claude-opus-4.5',
    params: {
      messages: [
        { role: 'system', content: 'You are Hortensia Gearwright, an inventor.' },
        { role: 'system', content: 'Earlier, the workshop flooded.', cacheControl: { type: 'ephemeral' } },
        { role: 'assistant', content: 'Good evening.' },
        { role: 'user', content: 'Look at the plans.' },
        { role: 'assistant', content: 'I see them.' },
        {
          role: 'user',
          content: 'Read these.',
          attachments: [
            { id: 'att-1', filepath: '/files/a.png', filename: 'a.png', mimeType: 'image/png', size: 4, data: 'iVBORw==' },
            { id: 'att-2', filepath: '/files/b.pdf', filename: 'b.pdf', mimeType: 'application/pdf', size: 4, data: 'JVBERg==' },
            { id: 'att-3', filepath: '/files/c.jpg', filename: 'c.jpg', mimeType: 'image/jpeg', size: 4, url: 'https://images.example.test/c.jpg' },
            { id: 'att-4', filepath: '/files/d.webp', filename: 'd.webp', mimeType: 'image/webp', size: 4 },
          ],
        },
      ],
      temperature: 0.2,
      maxTokens: 2000,
      topP: 0.8,
      stop: ['###', 'END'],
      cacheKey: 'qt-character-0123456789',
      requestTimeoutMs: 45000,
      webSearchEnabled: true,
      responseFormat: {
        type: 'json_schema',
        jsonSchema: { name: 'plans', schema: { type: 'object', properties: { verdict: { type: 'string' } } } },
      },
      tools: [weatherTool, flatTool],
      toolChoice: 'required',
      profileParameters: {
        enablePromptCaching: true,
        cacheTTL: '1h',
        fallbackModels: ['anthropic/claude-sonnet-4.5', 'openai/gpt-5'],
        providerPreferences: {
          order: ['Anthropic', 'Amazon Bedrock'],
          allowFallbacks: false,
          requireParameters: true,
          ignore: ['Google Vertex'],
          only: ['Anthropic', 'Amazon Bedrock'],
          dataCollection: 'allow',
        },
        enableZDR: true,
        useCustomModel: true,
        reasoningEffort: 'high',
        unknown_key: 'never sent',
      },
    },
    events: [delta({ role: 'assistant', content: '{"verdict":"sound"}' }, 'stop'), usageChunk(usage()), DONE],
    completion: completion({ content: '{"verdict":"sound"}' }, 'stop', usage()),
  },

  'long-cache-key': {
    params: {
      ...shortRequest,
      cacheKey: `qt-character-${'x'.repeat(250)}`,
      responseFormat: { type: 'json_object' },
      profileParameters: {
        // Caching asked for, but the model is not Claude: no breakpoints.
        enablePromptCaching: true,
        providerPreferences: { allowFallbacks: true, requireParameters: false },
        reasoningEffort: '',
      },
    },
    events: [delta({ role: 'assistant', content: '{}' }, 'stop'), usageChunk(usage()), DONE],
    completion: completion({ content: '{}' }, 'stop', usage()),
  },

  'response-format-text': {
    params: {
      ...shortRequest,
      responseFormat: { type: 'text' },
      tools: [],
      webSearchEnabled: false,
      profileParameters: { enableZDR: true, fallbackModels: [] },
    },
    events: [delta({ role: 'assistant', content: 'Plain.' }, 'stop'), usageChunk(usage()), DONE],
    completion: completion({ content: 'Plain.' }, 'stop', usage()),
  },

  'claude-cache-tool-loop': {
    model: '~anthropic/claude-sonnet-latest',
    params: {
      messages: longHistory(),
      tools: [weatherTool],
      profileParameters: { enablePromptCaching: true },
    },
    events: [delta({ role: 'assistant', content: 'Rain in Tinmouth.' }, 'stop'), usageChunk(usage()), DONE],
    completion: completion({ content: 'Rain in Tinmouth.' }, 'stop', usage()),
  },
}

/** One fetch the provider made, as the server sees it. */
export interface RecordedFetch {
  url: string
  method: unknown
  /** Every header, names lower-cased; the Quilltap version in the User-Agent is masked. */
  headers: Record<string, string>
  body: unknown
  hasSignal: boolean
}

/** One recorded exchange; `error` in place of the output when the provider threw. */
export interface RecordedOpenRouterCase {
  stream: { requests: RecordedFetch[]; chunks?: unknown[]; error?: string }
  send: { requests: RecordedFetch[]; response?: unknown; error?: string }
}

/** A JSON round trip: what a reader of the value can tell apart, and nothing else. */
export function plain<T>(value: T): unknown {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function headersOf(init: Record<string, unknown> | undefined): Record<string, string> {
  const raw = init?.headers
  const entries: Array<[string, string]> =
    raw instanceof Headers
      ? [...raw.entries()]
      : Array.isArray(raw)
        ? (raw as Array<[string, string]>)
        : Object.entries((raw ?? {}) as Record<string, string>)
  const headers: Record<string, string> = {}
  for (const [name, value] of entries.sort(([a], [b]) => a.toLowerCase().localeCompare(b.toLowerCase()))) {
    const key = name.toLowerCase()
    headers[key] = key === 'user-agent' && String(value).startsWith('Quilltap/') ? 'Quilltap/<version>' : String(value)
  }
  return headers
}

function recordFetch(input: unknown, init: Record<string, unknown> | undefined): RecordedFetch {
  const body = init?.body
  return {
    url: typeof input === 'string' ? input : input instanceof URL ? input.href : String((input as { url?: string })?.url ?? input),
    method: init?.method ?? 'GET',
    headers: headersOf(init),
    body: typeof body === 'string' ? JSON.parse(body) : body === undefined ? null : String(body),
    hasSignal: init?.signal instanceof AbortSignal,
  }
}

/** Byte-chunk sizes, cycled, so lines and multi-byte characters are cut mid-way. */
const CUTS = [7, 13, 1, 29, 3, 64, 2, 41]

/** The SSE body of a case: its events, in byte chunks, failing where a `throws` entry stands. */
function sseBody(events: OpenRouterStreamEvent[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const pieces: Array<Uint8Array | Error> = []
  let pending = ''
  let cut = 0
  const flush = () => {
    const bytes = encoder.encode(pending)
    pending = ''
    for (let at = 0; at < bytes.length; ) {
      const size = CUTS[cut++ % CUTS.length]
      pieces.push(bytes.slice(at, at + size))
      at += size
    }
  }
  for (const event of events) {
    if ('throws' in event && typeof event.throws === 'string') {
      flush()
      pieces.push(new Error(event.throws))
      break
    }
    pending += 'raw' in event && typeof event.raw === 'string' ? event.raw : `data: ${JSON.stringify(event)}\n\n`
  }
  flush()
  let next = 0
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const piece = pieces[next++]
      if (piece === undefined) controller.close()
      else if (piece instanceof Error) controller.error(piece)
      else controller.enqueue(piece)
    },
  })
}

function httpError(error: OpenRouterHttpError): Response {
  return new Response(error.body, { status: error.status, headers: { 'Content-Type': 'text/plain' } })
}

/**
 * Send one case through the provider, streaming and not, and record both.
 * `global.fetch` and `process.env.BASE_URL` are replaced for the run and put
 * back afterwards.
 */
export async function runOpenRouterStreamCase(
  provider: TextProvider,
  testCase: OpenRouterStreamCase
): Promise<RecordedOpenRouterCase> {
  const params = { ...testCase.params, model: testCase.model ?? DEFAULT_OPENROUTER_MODEL } as LLMParams
  const result: RecordedOpenRouterCase = { stream: { requests: [] }, send: { requests: [] } }

  const originalFetch = global.fetch
  const hadBaseUrl = Object.prototype.hasOwnProperty.call(process.env, 'BASE_URL')
  const originalBaseUrl = process.env.BASE_URL
  process.env.BASE_URL = OPENROUTER_TEST_BASE_URL

  let requests: RecordedFetch[] = result.stream.requests
  let respond: () => Response = () => {
    throw new Error('no answer scripted')
  }
  global.fetch = (async (input: unknown, init?: Record<string, unknown>) => {
    requests.push(recordFetch(input, init))
    return respond()
  }) as unknown as typeof fetch

  try {
    respond = () =>
      testCase.streamHttpError
        ? httpError(testCase.streamHttpError)
        : new Response(sseBody(testCase.events), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    const chunks: StreamChunk[] = []
    try {
      for await (const chunk of provider.streamMessage(params, OPENROUTER_TEST_KEY)) chunks.push(chunk)
    } catch (error) {
      result.stream.error = error instanceof Error ? error.message : String(error)
    }
    result.stream.chunks = plain(chunks) as unknown[]

    requests = result.send.requests
    respond = () =>
      testCase.sendHttpError
        ? httpError(testCase.sendHttpError)
        : new Response(JSON.stringify(testCase.completion), { status: 200, headers: { 'Content-Type': 'application/json' } })
    try {
      result.send.response = plain(await provider.sendMessage(params, OPENROUTER_TEST_KEY))
    } catch (error) {
      result.send.error = error instanceof Error ? error.message : String(error)
    }
  } finally {
    global.fetch = originalFetch
    if (hadBaseUrl) process.env.BASE_URL = originalBaseUrl
    else delete process.env.BASE_URL
  }

  return result
}
