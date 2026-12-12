/**
 * Scripted Responses API exchanges for the two Responses-API providers
 * (OpenAI and Grok), and the one way to drive a provider through them, for
 * the stream-parity test (refactor-4-17-first-party-plugins.md §7 Phase 10:
 * "the Phase 8 and 9 parity tests extended to the batch").
 *
 * Each case is a request (`LLMParams`, less the model, which is the
 * provider's), the events a server streams back, the response it would answer
 * without streaming, and optionally errors the first `responses.create` calls
 * throw before the server answers (the prompt-cache-control retry).
 * `runResponsesStreamCase` sends the case through a provider's `streamMessage`
 * and `sendMessage` over a fake OpenAI client and records what the provider
 * asked for (every request body, in order, and the client) and what it gave
 * the host (every stream chunk, the response, or the error).
 *
 * The outputs of the providers as they were before they moved onto the plugin
 * SDK were recorded into
 * `__tests__/fixtures/plugins/responses-stream/<provider>-<case>.json`.
 * Changing a case here means recording the fixtures again from code known to
 * be right.
 */

import type { LLMParams, StreamChunk, TextProvider } from '@quilltap/plugin-sdk'

/** The two providers, by the short name the fixtures use. */
export const RESPONSES_STREAM_PROVIDERS = ['openai', 'grok'] as const
export type ResponsesStreamProvider = (typeof RESPONSES_STREAM_PROVIDERS)[number]

/** The model each provider is asked for, unless a case names its own. */
export const DEFAULT_MODELS: Readonly<Record<ResponsesStreamProvider, string>> = {
  openai: 'gpt-4.1',
  grok: 'grok-4',
}

/** An error a `responses.create` call throws before the server answers. */
export interface ScriptedRejection {
  message: string
  status?: number
  param?: string
}

export interface ResponsesStreamCase {
  /** The request, less the model. */
  params: Omit<LLMParams, 'model'>
  /** A model for a provider, in place of `DEFAULT_MODELS`. */
  models?: Partial<Record<ResponsesStreamProvider, string>>
  /** The providers the case is sent through; every provider when absent. */
  providers?: readonly ResponsesStreamProvider[]
  /** What the server streams; a `{ throws: message }` entry fails the stream there. */
  events: unknown[]
  /** What the server answers without streaming. */
  response: unknown
  /**
   * Errors thrown, in order, by the first `responses.create` calls of each of
   * the stream and the send, before the server answers the next one.
   */
  rejections?: ScriptedRejection[]
}

/** The providers a case is sent through. */
export function providersFor(testCase: ResponsesStreamCase): readonly ResponsesStreamProvider[] {
  return testCase.providers ?? RESPONSES_STREAM_PROVIDERS
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

const weatherTool = {
  type: 'function',
  function: {
    name: 'get_weather',
    description: 'The weather in a town',
    parameters: { type: 'object', properties: { town: { type: 'string' } }, required: ['town'] },
  },
}

const ledgerTool = {
  type: 'function',
  function: {
    name: 'read_ledger',
    parameters: { type: 'object', properties: { page: { type: 'number' } } },
  },
}

const shortRequest: Omit<LLMParams, 'model'> = {
  messages: [
    { role: 'system', content: 'You are a patient archivist.' },
    { role: 'user', content: 'What is the date on the ledger?' },
  ],
}

/** A tool loop in progress: two system blocks, an earlier call and its results. */
const toolLoopRequest: Omit<LLMParams, 'model'> = {
  messages: [
    { role: 'system', content: 'You are a patient archivist.' },
    { role: 'system', content: 'Weather lookups are allowed.' },
    { role: 'user', content: 'What is the weather in Coppergate?' },
    {
      role: 'assistant',
      content: 'Let me ask.',
      toolCalls: [
        { id: 'call_a1', type: 'function', function: { name: 'get_weather', arguments: '{"town":"Coppergate"}' } },
        { id: 'call_a2', type: 'function', function: { name: 'read_ledger', arguments: '{"page":9}' } },
      ],
    },
    { role: 'tool', content: 'Fog, 9 degrees', toolCallId: 'call_a1' },
    { role: 'tool', content: 'Page nine: the tithe paid.', toolCallId: 'call_a2' },
    { role: 'tool', content: 'A result with no call to answer' },
    { role: 'user', content: 'And in Tinmouth?' },
  ],
  temperature: 0.5,
  maxTokens: 1024,
  topP: 0.9,
  tools: [weatherTool, ledgerTool],
}

const textBase64 = Buffer.from('Coppergate ledger, page nine.\nThe tithe paid in full.', 'utf-8').toString('base64')

/** Every option a request can carry. */
const everyOptionRequest: Omit<LLMParams, 'model'> = {
  messages: [
    { role: 'system', content: 'You are a patient archivist.' },
    { role: 'system', content: 'Answer in JSON.' },
    { role: 'assistant', content: 'Good evening.' },
    {
      role: 'user',
      content: 'Read these.',
      attachments: [
        { id: 'att-1', filepath: '/files/a.png', filename: 'a.png', mimeType: 'image/png', size: 4, data: 'iVBORw==' },
        { id: 'att-2', filepath: '/files/b.zip', filename: 'b.zip', mimeType: 'application/zip', size: 4, data: 'UEsDBA==' },
        { id: 'att-3', filepath: '/files/c.jpg', filename: 'c.jpg', mimeType: 'image/jpeg', size: 4 },
        { id: 'att-4', filepath: '/files/d.txt', filename: 'd.txt', mimeType: 'text/plain', size: 52, data: textBase64 },
        {
          id: 'att-5',
          filepath: '/files/e.md',
          filename: 'e.md',
          mimeType: 'text/markdown',
          size: 40,
          data: 'Tinmouth tide table: high water at noon.',
        },
        { id: 'att-6', filepath: '/files/f.pdf', filename: 'f.pdf', mimeType: 'application/pdf', size: 4, data: 'JVBERg==' },
      ],
    },
    { role: 'user', content: '' },
  ],
  temperature: 0.2,
  topP: 0.8,
  maxTokens: 2000,
  stop: ['###', 'END'],
  cacheKey: 'qt-character-0123456789',
  requestTimeoutMs: 45000,
  webSearchEnabled: true,
  responseFormat: {
    type: 'json_schema',
    jsonSchema: { name: 'ledger', strict: false, schema: { type: 'object', properties: { date: { type: 'string' } } } },
  },
  tools: [weatherTool],
  toolChoice: 'required',
  profileParameters: {
    verbosity: 'low',
    reasoningEffort: 'high',
    reasoningSummary: true,
    unknown_key: 'never sent',
  },
}

// ---------------------------------------------------------------------------
// Server shapes
// ---------------------------------------------------------------------------

function usage(input = 120, output = 30, cached = 0): Record<string, unknown> {
  return {
    input_tokens: input,
    input_tokens_details: { cached_tokens: cached },
    output_tokens: output,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: input + output,
  }
}

function message(text: string, id = 'msg_1'): Record<string, unknown> {
  return {
    id,
    type: 'message',
    status: 'completed',
    role: 'assistant',
    content: [{ type: 'output_text', text, annotations: [] }],
  }
}

function reasoningItem(summary: string[]): Record<string, unknown> {
  return {
    id: 'rs_1',
    type: 'reasoning',
    summary: summary.map((text) => ({ type: 'summary_text', text })),
  }
}

function functionCall(callId: string, name: string, args: string, id = `fc_${callId}`): Record<string, unknown> {
  return { id, type: 'function_call', status: 'completed', call_id: callId, name, arguments: args }
}

interface ResponseOptions {
  id?: string
  model?: string
  status?: string
  output_text?: string | null
  usage?: Record<string, unknown> | null
  incomplete_details?: Record<string, unknown> | null
  error?: Record<string, unknown> | null
}

/** A full Responses API response object. `output_text: null` leaves the field out. */
function response(output: unknown[], options: ResponseOptions = {}): Record<string, unknown> {
  const text =
    options.output_text === undefined
      ? (output as Array<Record<string, any>>)
          .filter((item) => item.type === 'message')
          .flatMap((item) => item.content as Array<Record<string, any>>)
          .filter((part) => part.type === 'output_text')
          .map((part) => part.text as string)
          .join('')
      : options.output_text
  return {
    id: options.id ?? 'resp_1',
    object: 'response',
    created_at: 1767225600,
    model: options.model ?? 'model-from-server',
    status: options.status ?? 'completed',
    error: options.error ?? null,
    incomplete_details: options.incomplete_details ?? null,
    output,
    ...(text === null ? {} : { output_text: text }),
    ...(options.usage === null ? {} : { usage: options.usage ?? usage() }),
  }
}

let sequence = 0
function event(type: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return { type, sequence_number: sequence++, ...fields }
}

const created = (): Record<string, unknown> =>
  event('response.created', { response: response([], { status: 'in_progress', usage: null, output_text: null }) })

const textDelta = (delta: string): Record<string, unknown> =>
  event('response.output_text.delta', { item_id: 'msg_1', output_index: 0, content_index: 0, delta })

const summaryDelta = (delta: string): Record<string, unknown> =>
  event('response.reasoning_summary_text.delta', { item_id: 'rs_1', output_index: 0, summary_index: 0, delta })

/**
 * A response as a stream event carries it. The server never sends
 * `output_text`: the SDK adds it to a non-streamed response only
 * (`responses.create` runs `addOutputText` on an `object: 'response'` body,
 * never on a stream's events).
 */
function streamed(r: Record<string, unknown>): Record<string, unknown> {
  const { output_text: _absent, ...rest } = r
  return rest
}

const completed = (r: Record<string, unknown>): Record<string, unknown> =>
  event('response.completed', { response: streamed(r) })

// ---------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------

const plainResponse = response([message('The ledger reads the ninth.')])

const toolCallResponse = response([
  message('Asking the service.'),
  functionCall('call_b1', 'get_weather', '{"town":"Tinmouth"}'),
  functionCall('call_b2', 'read_ledger', '{"page":10}'),
])

const namelessResponse = response([
  functionCall('call_d1', 'get_weather', '{"town":"Tinmouth"}'),
  functionCall('call_d2', '', '{"town":"Nowhere"}'),
])

export const RESPONSES_STREAM_CASES: Readonly<Record<string, ResponsesStreamCase>> = {
  'plain-text': {
    params: shortRequest,
    events: [
      created(),
      event('response.output_item.added', { output_index: 0, item: { ...message(''), status: 'in_progress', content: [] } }),
      textDelta('The ledger '),
      textDelta('reads the ninth.'),
      event('response.output_text.done', { item_id: 'msg_1', output_index: 0, content_index: 0, text: 'The ledger reads the ninth.' }),
      completed(plainResponse),
    ],
    response: plainResponse,
  },

  'reasoning-summary': {
    params: { ...shortRequest, profileParameters: { reasoningSummary: true, reasoningEffort: 'medium' } },
    models: { openai: 'gpt-5', grok: 'grok-4-fast-reasoning' },
    events: [
      created(),
      summaryDelta('The ledger '),
      summaryDelta('is on the desk.'),
      event('response.reasoning_summary_text.done', { item_id: 'rs_1', output_index: 0, summary_index: 0, text: 'The ledger is on the desk.' }),
      textDelta('The ninth.'),
      completed(response([reasoningItem(['The ledger ', 'is on the desk.']), message('The ninth.')], { usage: usage(120, 300) })),
    ],
    response: response([reasoningItem(['Weighing the pages. ', 'The binding agrees.']), message('The ninth.')], {
      usage: usage(120, 300),
    }),
  },

  'tool-call': {
    params: { ...toolLoopRequest, toolChoice: 'auto' },
    events: [
      created(),
      textDelta('Asking the service.'),
      event('response.output_item.added', { output_index: 1, item: { ...functionCall('call_b1', 'get_weather', ''), status: 'in_progress' } }),
      event('response.function_call_arguments.delta', { item_id: 'fc_call_b1', output_index: 1, delta: '{"town":' }),
      event('response.function_call_arguments.delta', { item_id: 'fc_call_b1', output_index: 1, delta: '"Tinmouth"}' }),
      event('response.function_call_arguments.done', { item_id: 'fc_call_b1', output_index: 1, arguments: '{"town":"Tinmouth"}' }),
      completed(toolCallResponse),
    ],
    response: toolCallResponse,
  },

  'nameless-tool-call': {
    params: toolLoopRequest,
    events: [created(), completed(namelessResponse)],
    response: namelessResponse,
  },

  'cache-read': {
    params: { ...shortRequest, cacheKey: 'qt-character-cafe' },
    events: [created(), textDelta('Cached.'), completed(response([message('Cached.')], { usage: usage(1000, 30, 800) }))],
    response: response([message('Cached.')], { usage: usage(1000, 30, 800) }),
  },

  'no-usage': {
    params: shortRequest,
    events: [created(), textDelta('No count.'), completed(response([message('No count.')], { usage: null }))],
    response: response([message('No count.')], { usage: null }),
  },

  'output-text-absent': {
    params: shortRequest,
    events: [
      created(),
      textDelta('From the items.'),
      completed(response([message('From the '), message('items.', 'msg_2')], { output_text: null })),
    ],
    response: response([message('From the '), message('items.', 'msg_2')], { output_text: null }),
  },

  'incomplete-content-filter': {
    params: shortRequest,
    events: [
      created(),
      textDelta('The ledger rea'),
      event('response.incomplete', {
        response: streamed(response([message('The ledger rea'), functionCall('call_f1', 'get_weather', '{"town":')], {
          status: 'incomplete',
          incomplete_details: { reason: 'content_filter' },
        })),
      }),
    ],
    response: response([message('The ledger rea')], {
      status: 'incomplete',
      incomplete_details: { reason: 'content_filter' },
    }),
  },

  'incomplete-no-reason': {
    params: shortRequest,
    events: [
      created(),
      textDelta('The ledger'),
      event('response.incomplete', {
        response: streamed(response([message('The ledger')], { status: 'incomplete', incomplete_details: null })),
      }),
    ],
    response: response([message('The ledger')], { status: 'incomplete', incomplete_details: {} }),
  },

  refusal: {
    params: shortRequest,
    events: [
      created(),
      event('response.refusal.delta', { item_id: 'msg_1', output_index: 0, content_index: 0, delta: 'I cannot help with that.' }),
      completed(
        response([
          {
            id: 'msg_1',
            type: 'message',
            status: 'completed',
            role: 'assistant',
            content: [{ type: 'refusal', refusal: 'I cannot help with that.' }],
          },
        ])
      ),
    ],
    response: response([
      {
        id: 'msg_1',
        type: 'message',
        status: 'completed',
        role: 'assistant',
        content: [{ type: 'refusal', refusal: 'I cannot help with that.' }],
      },
    ]),
  },

  'refusal-item': {
    params: shortRequest,
    events: [created(), completed(response([{ id: 'rf_1', type: 'refusal', refusal: 'No.' }]))],
    response: response([{ id: 'rf_1', type: 'refusal', refusal: 'No.' }]),
  },

  'failed-status': {
    params: shortRequest,
    events: [created(), completed(response([], { status: 'failed' }))],
    response: response([], { status: 'failed' }),
  },

  'no-completed-event': {
    params: shortRequest,
    events: [created(), textDelta('Half an '), summaryDelta('Thinking'), textDelta('answer')],
    response: plainResponse,
  },

  'stream-error': {
    params: shortRequest,
    events: [created(), summaryDelta('Thinking'), textDelta('Half an '), textDelta('answer'), { throws: 'upstream connection reset' }],
    response: plainResponse,
  },

  'response-error': {
    params: shortRequest,
    events: [
      created(),
      event('response.failed', {
        response: streamed(response([], { status: 'failed', error: { code: 'server_error', message: 'The archive is closed.' } })),
      }),
    ],
    response: response([], { status: 'failed', error: { code: 'server_error', message: 'The archive is closed.' } }),
  },

  'every-option': {
    params: everyOptionRequest,
    models: { openai: 'gpt-5' },
    events: [created(), textDelta('{"date":"the ninth"}'), completed(response([message('{"date":"the ninth"}')]))],
    response: response([message('{"date":"the ninth"}')]),
  },

  'every-option-non-reasoning': {
    params: {
      ...everyOptionRequest,
      stop: 'STOP',
      responseFormat: { type: 'json_object' },
      profileParameters: { verbosity: 'loud', reasoningEffort: 'high' },
      webSearchEnabled: false,
      requestTimeoutMs: 0,
    },
    events: [created(), textDelta('{}'), completed(response([message('{}')]))],
    response: response([message('{}')]),
  },

  'empty-stop-and-format': {
    params: {
      ...shortRequest,
      stop: [],
      responseFormat: { type: 'text' },
      cacheKey: '',
      webSearchEnabled: true,
      tools: [],
    },
    events: [created(), textDelta('Plain.'), completed(response([message('Plain.')]))],
    response: response([message('Plain.')]),
  },

  // OpenAI model families ------------------------------------------------------

  'reasoning-model': {
    params: {
      ...shortRequest,
      temperature: 0.7,
      topP: 0.5,
      maxTokens: 1000,
      profileParameters: { reasoningEffort: 'high', reasoningSummary: true },
    },
    models: { openai: 'gpt-5' },
    providers: ['openai'],
    events: [created(), textDelta('The ninth.'), completed(response([message('The ninth.')]))],
    response: response([message('The ninth.')]),
  },

  'reasoning-model-effort-only': {
    params: { ...shortRequest, maxTokens: 8000, profileParameters: { reasoningEffort: 'minimal' } },
    models: { openai: 'o4-mini' },
    providers: ['openai'],
    events: [created(), textDelta('The ninth.'), completed(response([message('The ninth.')]))],
    response: response([message('The ninth.')]),
  },

  'reasoning-model-summary-only': {
    params: { ...shortRequest, profileParameters: { reasoningEffort: 'extreme', reasoningSummary: true } },
    models: { openai: 'gpt-5-mini' },
    providers: ['openai'],
    events: [created(), textDelta('The ninth.'), completed(response([message('The ninth.')]))],
    response: response([message('The ninth.')]),
  },

  'reasoning-model-strict': {
    params: {
      ...shortRequest,
      temperature: 0.7,
      maxTokens: 500,
      strictMaxTokens: true,
      profileParameters: { reasoningEffort: 'high', reasoningSummary: true },
    },
    models: { openai: 'gpt-5' },
    providers: ['openai'],
    events: [created(), textDelta('Ninth.'), completed(response([message('Ninth.')]))],
    response: response([message('Ninth.')]),
  },

  'non-reasoning-model': {
    params: {
      ...shortRequest,
      temperature: 0.4,
      maxTokens: 300,
      strictMaxTokens: true,
      profileParameters: { reasoningEffort: 'high', reasoningSummary: true, verbosity: 'high' },
    },
    models: { openai: 'gpt-4o' },
    providers: ['openai'],
    events: [created(), textDelta('The ninth.'), completed(response([message('The ninth.')]))],
    response: response([message('The ninth.')]),
  },

  'explicit-cache-breakpoints': {
    params: { ...toolLoopRequest, cacheKey: 'qt-character-0123456789' },
    models: { openai: 'gpt-5.6' },
    providers: ['openai'],
    events: [created(), completed(toolCallResponse)],
    response: toolCallResponse,
  },

  'explicit-cache-lone-user': {
    params: { messages: [{ role: 'user', content: 'Good evening, archivist.' }] },
    models: { openai: 'gpt-6.1' },
    providers: ['openai'],
    events: [created(), textDelta('Good evening.'), completed(response([message('Good evening.')]))],
    response: response([message('Good evening.')]),
  },

  'explicit-cache-history': {
    params: {
      messages: [
        { role: 'system', content: 'You are a patient archivist.' },
        { role: 'system', content: 'The archive is in Coppergate.' },
        { role: 'user', content: 'Good evening.' },
        { role: 'assistant', content: 'Good evening to you.' },
        { role: 'system', content: 'The hour is late.' },
        { role: 'user', content: 'What is on page nine?' },
        { role: 'assistant', content: 'The tithe.' },
        { role: 'user', content: 'And page ten?' },
      ],
    },
    models: { openai: 'gpt-5.6-mini' },
    providers: ['openai'],
    events: [created(), textDelta('A map of Tinmouth.'), completed(response([message('A map of Tinmouth.')]))],
    response: response([message('A map of Tinmouth.')]),
  },

  'extended-cache-retention': {
    params: { ...shortRequest, cacheKey: 'qt-character-0123456789' },
    models: { openai: 'gpt-5.5' },
    providers: ['openai'],
    events: [created(), textDelta('Retained.'), completed(response([message('Retained.')]))],
    response: response([message('Retained.')]),
  },

  'extended-cache-retention-no-key': {
    params: shortRequest,
    models: { openai: 'gpt-5.5' },
    providers: ['openai'],
    events: [created(), textDelta('Not retained.'), completed(response([message('Not retained.')]))],
    response: response([message('Not retained.')]),
  },

  'cache-control-retry': {
    params: { ...shortRequest, cacheKey: 'qt-character-0123456789' },
    models: { openai: 'gpt-5.5' },
    providers: ['openai'],
    rejections: [{ message: "400 Unsupported parameter: 'prompt_cache_retention'.", status: 400, param: 'prompt_cache_retention' }],
    events: [created(), textDelta('Second time lucky.'), completed(response([message('Second time lucky.')]))],
    response: response([message('Second time lucky.')]),
  },

  'cache-control-retry-explicit': {
    params: toolLoopRequest,
    models: { openai: 'gpt-5.7' },
    providers: ['openai'],
    rejections: [{ message: 'prompt_cache_breakpoint is not supported with this model.' }],
    events: [created(), completed(toolCallResponse)],
    response: toolCallResponse,
  },

  'cache-control-retry-fails-again': {
    params: { ...shortRequest, cacheKey: 'qt-character-0123456789' },
    models: { openai: 'gpt-5.5' },
    providers: ['openai'],
    rejections: [
      { message: "400 Unsupported parameter: 'prompt_cache_retention'.", status: 400, param: 'prompt_cache_retention' },
      { message: '400 Still unhappy about prompt_cache_retention.', status: 400 },
    ],
    events: [created(), completed(plainResponse)],
    response: plainResponse,
  },

  'rejection-not-cache-control': {
    params: { ...shortRequest, cacheKey: 'qt-character-0123456789' },
    models: { openai: 'gpt-5.5' },
    rejections: [{ message: '500 prompt_cache_retention service unavailable', status: 500 }],
    events: [created(), completed(plainResponse)],
    response: plainResponse,
  },
}

// ---------------------------------------------------------------------------
// The runner
// ---------------------------------------------------------------------------

/** One `responses.create` call the fake client saw. */
export interface ResponsesCreateCall {
  body: unknown
  requestOptions?: unknown
}

/** What the fake client saw for one `streamMessage` or `sendMessage`. */
export interface ResponsesClientSeen {
  /** The constructor options of the last client built, if any. */
  clientOptions: Record<string, unknown> | undefined
  /** Every `responses.create` call, in order. */
  calls: ResponsesCreateCall[]
}

/** The client as recorded: only these fields. */
export interface RecordedClient {
  apiKey: unknown
  baseURL: unknown
  timeout: unknown
  maxRetries: unknown
  quilltapUserAgent: boolean
}

/** One recorded exchange; `error` in place of the output when the provider threw. */
export interface RecordedCase {
  stream: { requests: ResponsesCreateCall[]; client: RecordedClient | null; chunks?: unknown[]; error?: string }
  send: { requests: ResponsesCreateCall[]; client: RecordedClient | null; response?: unknown; error?: string }
}

/** A JSON round trip: what a reader of the value can tell apart, and nothing else. */
export function plain<T>(value: T): unknown {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function recordClient(options: Record<string, unknown> | undefined): RecordedClient | null {
  if (!options) return null
  const headers = (options.defaultHeaders ?? {}) as Record<string, unknown>
  const ua = headers['User-Agent']
  return plain({
    apiKey: options.apiKey,
    baseURL: options.baseURL,
    timeout: options.timeout,
    maxRetries: options.maxRetries,
    quilltapUserAgent: typeof ua === 'string' && ua.startsWith('Quilltap/'),
  }) as RecordedClient
}

function recordCalls(calls: ResponsesCreateCall[]): ResponsesCreateCall[] {
  return calls.map((call) => ({
    body: plain(call.body),
    ...(call.requestOptions !== undefined ? { requestOptions: plain(call.requestOptions) } : {}),
  }))
}

function rejecter(rejection: ScriptedRejection): () => never {
  return () => {
    const error = new Error(rejection.message) as Error & { status?: number; param?: string }
    if (rejection.status !== undefined) error.status = rejection.status
    if (rejection.param !== undefined) error.param = rejection.param
    throw error
  }
}

/**
 * Send one case through a provider, streaming and not, and record both.
 *
 * @param provider The provider under test
 * @param model The model to ask for
 * @param testCase The case
 * @param answer Makes the fake client answer its next `responses.create`
 *   calls with `responders`, in order (a responder may throw), and returns
 *   what that client saw once the calls are made
 */
export async function runResponsesStreamCase(
  provider: TextProvider,
  model: string,
  testCase: ResponsesStreamCase,
  answer: (responders: Array<() => unknown>) => () => ResponsesClientSeen
): Promise<RecordedCase> {
  const params = { ...testCase.params, model } as LLMParams
  const result: RecordedCase = { stream: { requests: [], client: null }, send: { requests: [], client: null } }
  const rejections = (testCase.rejections ?? []).map(rejecter)

  const streamSeen = answer([
    ...rejections,
    () =>
      (async function* () {
        for (const event of testCase.events) {
          const throws = (event as { throws?: string }).throws
          if (throws !== undefined) throw new Error(throws)
          yield JSON.parse(JSON.stringify(event))
        }
      })(),
  ])
  const chunks: StreamChunk[] = []
  try {
    for await (const chunk of provider.streamMessage(params, 'sk-test-key')) chunks.push(chunk)
  } catch (error) {
    result.stream.error = error instanceof Error ? error.message : String(error)
  }
  result.stream.chunks = plain(chunks) as unknown[]
  const streamCalls = streamSeen()
  result.stream.requests = recordCalls(streamCalls.calls)
  result.stream.client = recordClient(streamCalls.clientOptions)

  const sendSeen = answer([...rejections, () => JSON.parse(JSON.stringify(testCase.response))])
  try {
    result.send.response = plain(await provider.sendMessage(params, 'sk-test-key'))
  } catch (error) {
    result.send.error = error instanceof Error ? error.message : String(error)
  }
  const sendCalls = sendSeen()
  result.send.requests = recordCalls(sendCalls.calls)
  result.send.client = recordClient(sendCalls.clientOptions)

  return result
}
