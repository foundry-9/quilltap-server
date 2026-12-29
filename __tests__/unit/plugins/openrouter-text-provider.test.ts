/**
 * OpenRouterProvider text-send tests.
 *
 * Bug 31 regression: the non-streaming send path (regenerate / continuation
 * legs) must carry image attachments to OpenRouter. The OpenRouter SDK's
 * chat.send() request path rejected OpenAI content-parts (image_url) messages at
 * client-side validation, so vision sends were routed around it through a
 * direct Chat Completions fetch. Every send now takes that fetch, and since
 * refactor 4.17 (spec 2 Phase 4) the plugin uses no SDK at all.
 *
 * #145: every streaming turn (plain, tool, image) goes through the same direct
 * fetch, and both fetch paths build their body in one place.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

import { OpenRouterProvider, isAnthropicRoutedModel } from '@/plugins/dist/qtap-plugin-openrouter/provider'
import { classifyFallbackTrigger } from '@/lib/llm/fallback'
import { isTokenLimitError } from '@/lib/llm/errors'
import type { LLMParams } from '@quilltap/plugin-sdk'

// 1x1 red PNG.
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

function imageParams(): LLMParams {
  return {
    model: 'openai/gpt-4o',
    messages: [
      {
        role: 'user',
        content: 'What is in this image?',
        attachments: [
          {
            id: 'att-1',
            filename: 'red.png',
            mimeType: 'image/png',
            size: 68,
            data: PNG_B64,
          },
        ],
      },
    ],
  } as unknown as LLMParams
}

describe('OpenRouterProvider.sendMessage — non-streaming vision (Bug 31)', () => {
  let provider: OpenRouterProvider
  let fetchMock: jest.Mock
  const originalFetch = global.fetch

  beforeEach(() => {
    jest.clearAllMocks()
    provider = new OpenRouterProvider()
    fetchMock = jest.fn()
    global.fetch = fetchMock as unknown as typeof fetch
  })

  afterEach(() => {
    global.fetch = originalFetch
  })

  it('routes an image send through a direct Chat Completions fetch carrying the image_url part', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: 'a single red pixel' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 },
      }),
      text: async () => '',
    })

    const res = await provider.sendMessage(imageParams(), 'sk-test')

    expect(fetchMock).toHaveBeenCalledTimes(1)

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions')
    const body = JSON.parse(init.body as string)
    expect(body.stream).toBe(false)

    const userMsg = body.messages.find((m: any) => m.role === 'user')
    expect(Array.isArray(userMsg.content)).toBe(true)
    const imagePart = userMsg.content.find((p: any) => p.type === 'image_url')
    expect(imagePart).toBeDefined()
    expect(imagePart.image_url.url).toBe(`data:image/png;base64,${PNG_B64}`)
    // Text is preserved as its own part alongside the image.
    expect(userMsg.content.some((p: any) => p.type === 'text' && p.text === 'What is in this image?')).toBe(true)

    // Response is surfaced and the image is accounted as sent.
    expect(res.content).toBe('a single red pixel')
    expect(res.finishReason).toBe('stop')
    expect(res.usage.promptTokens).toBe(20)
    expect(res.attachmentResults?.sent).toContain('att-1')
    expect(res.attachmentResults?.failed).toHaveLength(0)
    expect(res.raw).toBeDefined()
  })

  it('forwards ZDR (data_collection: deny) on the vision path', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
      text: async () => '',
    })

    const params = imageParams()
    ;(params as any).profileParameters = { enableZDR: true }
    await provider.sendMessage(params, 'sk-test')

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    const body = JSON.parse(init.body as string)
    expect(body.provider?.data_collection).toBe('deny')
  })

  it('sends text-only turns through the same fetch, never the SDK, reading cache usage', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: 'hello there' }, finish_reason: 'stop' }],
        usage: {
          prompt_tokens: 1000,
          completion_tokens: 2,
          total_tokens: 1002,
          prompt_tokens_details: { cached_tokens: 900, cache_write_tokens: 50 },
        },
      }),
      text: async () => '',
    })

    const params = {
      model: 'openai/gpt-4o',
      messages: [{ role: 'user', content: 'hi' }],
    } as unknown as LLMParams

    const res = await provider.sendMessage(params, 'sk-test')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(res.content).toBe('hello there')
    expect(res.cacheUsage).toEqual({ cacheReadInputTokens: 900, cachedTokens: 900, cacheCreationInputTokens: 50 })
    expect(res.usage.promptTokens).toBe(100)
    expect(res.usage.totalTokens).toBe(102)
  })
})

// ---------------------------------------------------------------------------
// Streaming (#145)
// ---------------------------------------------------------------------------

/** A fetch Response whose body is an SSE stream of the given chunks. */
function sseResponse(chunks: unknown[]) {
  const encoder = new TextEncoder()
  const text = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n'
  // Split mid-line so the reader's buffering is exercised.
  const mid = Math.floor(text.length / 2)
  const parts = [text.slice(0, mid), text.slice(mid)]
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const p of parts) controller.enqueue(encoder.encode(p))
      controller.close()
    },
  })
  return { ok: true, status: 200, body, text: async () => '' }
}

async function collect(gen: AsyncGenerator<any>) {
  const out: any[] = []
  for await (const c of gen) out.push(c)
  return out
}

function fullParams(extra: Partial<LLMParams> = {}): LLMParams {
  return {
    model: 'openai/gpt-4o',
    messages: [
      { role: 'system', content: 'be nice' },
      { role: 'user', content: 'hi' },
    ],
    cacheKey: 'char-123',
    webSearchEnabled: true,
    responseFormat: {
      type: 'json_schema',
      jsonSchema: { name: 'answer', schema: { type: 'object' } },
    },
    profileParameters: {
      fallbackModels: ['anthropic/claude-3.5-sonnet'],
      providerPreferences: {
        order: ['OpenAI'],
        allowFallbacks: false,
        requireParameters: true,
        ignore: ['Azure'],
        only: ['OpenAI', 'Anthropic'],
      },
      enableZDR: true,
      reasoningEffort: 'high',
    },
    ...extra,
  } as unknown as LLMParams
}

describe('OpenRouterProvider.streamMessage — one Chat Completions path (#145)', () => {
  let provider: OpenRouterProvider
  let fetchMock: jest.Mock
  const originalFetch = global.fetch

  beforeEach(() => {
    jest.clearAllMocks()
    provider = new OpenRouterProvider()
    fetchMock = jest.fn()
    global.fetch = fetchMock as unknown as typeof fetch
  })

  afterEach(() => {
    global.fetch = originalFetch
  })

  it('streams a plain turn through fetch without constructing the SDK client', async () => {
    fetchMock.mockResolvedValue(sseResponse([
      { choices: [{ delta: { content: 'Hello' } }] },
      { choices: [{ delta: { content: ' World' } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
      {
        choices: [],
        usage: {
          prompt_tokens: 100,
          completion_tokens: 5,
          total_tokens: 105,
          prompt_tokens_details: { cached_tokens: 40 },
          cost: 0.001,
        },
      },
    ]))

    const chunks = await collect(provider.streamMessage(
      { model: 'openai/gpt-4o', messages: [{ role: 'user', content: 'hi' }] } as unknown as LLMParams,
      'sk-test',
    ))

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions')
    expect(JSON.parse(init.body as string).stream).toBe(true)

    const text = chunks.filter((c) => !c.done).map((c) => c.content).join('')
    expect(text).toBe('Hello World')

    const final = chunks[chunks.length - 1]
    expect(final.done).toBe(true)
    expect(final.usage).toEqual({ promptTokens: 60, completionTokens: 5, totalTokens: 65 })
    expect(final.cacheUsage).toEqual({ cacheReadInputTokens: 40, cachedTokens: 40 })
    expect(final.rawResponse.choices[0].finish_reason).toBe('stop')
  })

  it('builds the same body for streaming and non-streaming sends, save `stream`', async () => {
    fetchMock.mockResolvedValueOnce(sseResponse([{ choices: [{ delta: { content: 'x' }, finish_reason: 'stop' }] }]))
    await collect(provider.streamMessage(fullParams(), 'sk-test'))

    // An image forces sendMessage onto the fetch path.
    const withImage = fullParams({
      messages: [
        { role: 'system', content: 'be nice' },
        { role: 'user', content: 'hi', attachments: [{ id: 'a', filename: 'r.png', mimeType: 'image/png', size: 68, data: PNG_B64 }] },
      ],
    } as any)
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: {} }),
      text: async () => '',
    })
    await provider.sendMessage(withImage, 'sk-test')
    fetchMock.mockResolvedValueOnce(sseResponse([{ choices: [{ delta: { content: 'x' }, finish_reason: 'stop' }] }]))
    await collect(provider.streamMessage(withImage, 'sk-test'))

    const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string))
    const [plainStream, imageSend, imageStream] = bodies

    const { stream: s1, ...restStream } = imageStream
    const { stream: s2, ...restSend } = imageSend
    expect(s1).toBe(true)
    expect(s2).toBe(false)
    expect(restStream).toEqual(restSend)

    for (const body of [plainStream, imageSend, imageStream]) {
      expect(body.user).toBe('char-123')
      expect(body.response_format.json_schema.name).toBe('answer')
      expect(body.models).toEqual(['openai/gpt-4o', 'anthropic/claude-3.5-sonnet'])
      expect(body).not.toHaveProperty('model')
      expect(body).not.toHaveProperty('route')
      expect(body.provider).toEqual({
        order: ['OpenAI'],
        allow_fallbacks: false,
        require_parameters: true,
        data_collection: 'deny',
        ignore: ['Azure'],
        only: ['OpenAI', 'Anthropic'],
      })
      expect(body.plugins).toEqual([{ id: 'web', max_results: 5 }])
      expect(body.reasoning).toEqual({ effort: 'high', exclude: false })
      expect(JSON.stringify(body)).not.toContain('web_search_preview')
    }
  })

  it('sends ZDR on a streaming tool turn', async () => {
    fetchMock.mockResolvedValue(sseResponse([{ choices: [{ delta: { content: 'x' }, finish_reason: 'stop' }] }]))
    await collect(provider.streamMessage({
      model: 'openai/gpt-4o',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [{ type: 'function', function: { name: 'roll', description: 'roll dice', parameters: { type: 'object' } } }],
      profileParameters: { enableZDR: true },
    } as unknown as LLMParams, 'sk-test'))

    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)
    expect(body.provider.data_collection).toBe('deny')
    expect(body.tools[0]).toEqual({
      type: 'function',
      function: { name: 'roll', description: 'roll dice', parameters: { type: 'object' } },
    })
    expect(body.tool_choice).toBe('auto')
  })

  it('streams cumulative reasoning from delta.reasoning', async () => {
    fetchMock.mockResolvedValue(sseResponse([
      { choices: [{ delta: { reasoning: 'Think' } }] },
      { choices: [{ delta: { reasoning: 'ing.' } }] },
      { choices: [{ delta: { content: 'Answer' }, finish_reason: 'stop' }] },
    ]))
    const chunks = await collect(provider.streamMessage(
      { model: 'x/y', messages: [{ role: 'user', content: 'q' }] } as unknown as LLMParams, 'sk-test'))
    const reasoningYields = chunks.filter((c) => !c.done && c.reasoningContent).map((c) => c.reasoningContent)
    expect(reasoningYields).toEqual(['Think', 'Thinking.'])
    expect(chunks[chunks.length - 1].reasoningContent).toBe('Thinking.')
  })

  it('falls back to delta.reasoning_details, skipping encrypted entries', async () => {
    fetchMock.mockResolvedValue(sseResponse([
      { choices: [{ delta: { reasoning_details: [{ type: 'reasoning.text', text: 'Step one. ' }] } }] },
      { choices: [{ delta: { reasoning_details: [{ type: 'reasoning.encrypted', data: 'opaque' }] } }] },
      { choices: [{ delta: { reasoning_details: [{ type: 'reasoning.summary', summary: 'Step two.' }] } }] },
      { choices: [{ delta: { content: 'Answer' }, finish_reason: 'stop' }] },
    ]))
    const chunks = await collect(provider.streamMessage(
      { model: 'x/y', messages: [{ role: 'user', content: 'q' }] } as unknown as LLMParams, 'sk-test'))
    const reasoningYields = chunks.filter((c) => !c.done && c.reasoningContent).map((c) => c.reasoningContent)
    expect(reasoningYields).toEqual(['Step one. ', 'Step one. Step two.'])
    const final = chunks[chunks.length - 1]
    expect(final.reasoningContent).toBe('Step one. Step two.')
    expect(JSON.stringify(final)).not.toContain('opaque')
  })

  it('reports a streamed refusal as finish_reason refusal', async () => {
    fetchMock.mockResolvedValue(sseResponse([
      { choices: [{ delta: { refusal: "I can't help " } }] },
      { choices: [{ delta: { refusal: 'with that.' }, finish_reason: 'stop' }] },
    ]))
    const chunks = await collect(provider.streamMessage(
      { model: 'openai/gpt-4o', messages: [{ role: 'user', content: 'q' }] } as unknown as LLMParams, 'sk-test'))
    const final = chunks[chunks.length - 1]
    expect(final.rawResponse.choices[0].finish_reason).toBe('refusal')
    expect(final.rawResponse.choices[0].finishReason).toBe('refusal')
  })

  it.each([
    ['prose', { content: 'The ledger reads the' }],
    ['a tool call', { tool_calls: [{ index: 0, id: 'c1', function: { name: 'roll', arguments: '{"si' } }] }],
  ])('claims no finish reason when a stream of %s ends without one (#1091)', async (_what, delta) => {
    fetchMock.mockResolvedValue(sseResponse([{ choices: [{ delta, finish_reason: null }] }]))
    const chunks = await collect(provider.streamMessage(
      { model: 'x/y', messages: [{ role: 'user', content: 'q' }] } as unknown as LLMParams, 'sk-test'))
    const final = chunks[chunks.length - 1]
    expect(final.done).toBe(true)
    expect(final.rawResponse.choices[0].finish_reason).toBeNull()
    expect(final.rawResponse.choices[0].finishReason).toBeNull()
  })

  it('passes a content_filter finish reason through', async () => {
    fetchMock.mockResolvedValue(sseResponse([
      { choices: [{ delta: { content: 'partial' }, finish_reason: 'content_filter' }] },
    ]))
    const chunks = await collect(provider.streamMessage(
      { model: 'openai/gpt-4o', messages: [{ role: 'user', content: 'q' }] } as unknown as LLMParams, 'sk-test'))
    expect(chunks[chunks.length - 1].rawResponse.choices[0].finish_reason).toBe('content_filter')
  })

  it('accumulates streamed tool calls and reports tool_calls', async () => {
    fetchMock.mockResolvedValue(sseResponse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'roll', arguments: '{"si' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'des":6}' } }] } }] },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ]))
    const chunks = await collect(provider.streamMessage({
      model: 'openai/gpt-4o',
      messages: [{ role: 'user', content: 'roll' }],
      tools: [{ type: 'function', function: { name: 'roll', parameters: { type: 'object' } } }],
    } as unknown as LLMParams, 'sk-test'))
    const raw = chunks[chunks.length - 1].rawResponse
    expect(raw.choices[0].finish_reason).toBe('tool_calls')
    expect(raw.choices[0].delta.toolCalls).toEqual([
      { id: 'call_1', type: 'function', function: { name: 'roll', arguments: '{"sides":6}' } },
    ])
  })

  it('keeps content_filter when the filter ended the reply in its second call (L325)', async () => {
    fetchMock.mockResolvedValue(sseResponse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'roll', arguments: '{"sides":6}' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 1, id: 'call_2', function: { name: 'roll', arguments: '{"si' } }] } }] },
      { choices: [{ delta: {}, finish_reason: 'content_filter' }] },
    ]))
    const chunks = await collect(provider.streamMessage({
      model: 'openai/gpt-4o',
      messages: [{ role: 'user', content: 'roll' }],
      tools: [{ type: 'function', function: { name: 'roll', parameters: { type: 'object' } } }],
    } as unknown as LLMParams, 'sk-test'))
    const raw = chunks[chunks.length - 1].rawResponse
    expect(raw.choices[0].finish_reason).toBe('content_filter')
    expect(raw.choices[0].finishReason).toBe('content_filter')
    expect(raw.choices[0].delta.toolCalls).toHaveLength(2)
  })

  it('reads a plain stop with tool calls as tool_calls', async () => {
    fetchMock.mockResolvedValue(sseResponse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'roll', arguments: '{}' } }] }, finish_reason: 'stop' }] },
    ]))
    const chunks = await collect(provider.streamMessage({ model: 'openai/gpt-4o', messages: [{ role: 'user', content: 'roll' }] } as unknown as LLMParams, 'sk-test'))
    expect(chunks[chunks.length - 1].rawResponse.choices[0].finish_reason).toBe('tool_calls')
  })

  it('reports length, not tool_calls, when the reply was cut off in its second call (#949)', async () => {
    const params = {
      model: 'openai/gpt-4o',
      messages: [{ role: 'user', content: 'roll' }],
      tools: [{ type: 'function', function: { name: 'roll', parameters: { type: 'object' } } }],
    } as unknown as LLMParams
    const calls = [
      { index: 0, id: 'call_1', type: 'function', function: { name: 'roll', arguments: '{"sides":6}' } },
      { index: 1, id: 'call_2', type: 'function', function: { name: 'roll', arguments: '{"si' } },
    ]

    fetchMock.mockResolvedValue(sseResponse([
      { choices: [{ delta: { tool_calls: calls } }] },
      { choices: [{ delta: {}, finish_reason: 'length' }] },
    ]))
    const chunks = await collect(provider.streamMessage(params, 'sk-test'))
    const raw = chunks[chunks.length - 1].rawResponse
    expect(raw.choices[0].finish_reason).toBe('length')
    expect(raw.choices[0].finishReason).toBe('length')
    expect(raw.choices[0].delta.toolCalls).toHaveLength(2)

    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: null, tool_calls: calls }, finish_reason: 'length' }] }),
      text: async () => '',
    })
    expect((await provider.sendMessage(params, 'sk-test')).finishReason).toBe('length')
  })
})

// ---------------------------------------------------------------------------
// Prompt caching
// ---------------------------------------------------------------------------

describe('OpenRouterProvider prompt caching', () => {
  let provider: OpenRouterProvider
  let fetchMock: jest.Mock
  const originalFetch = global.fetch

  beforeEach(() => {
    jest.clearAllMocks()
    provider = new OpenRouterProvider()
    fetchMock = jest.fn()
    fetchMock.mockResolvedValue(sseResponse([{ choices: [{ delta: { content: 'x' }, finish_reason: 'stop' }] }]))
    global.fetch = fetchMock as unknown as typeof fetch
  })

  afterEach(() => {
    global.fetch = originalFetch
  })

  async function bodyFor(params: LLMParams) {
    await collect(provider.streamMessage(params, 'sk-test'))
    return JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)
  }

  function chat(model: string, profileParameters: Record<string, unknown> = {}, messages?: unknown[]): LLMParams {
    return {
      model,
      cacheKey: 'quilltap:char:abc:v4',
      profileParameters,
      messages: messages ?? [
        { role: 'system', content: 'identity stack' },
        { role: 'system', content: 'reminder' },
        { role: 'user', content: 'first' },
        { role: 'assistant', content: 'reply' },
        { role: 'user', content: 'newest, wrapped in this turn' },
      ],
    } as unknown as LLMParams
  }

  const marked = (body: any) =>
    body.messages
      .map((m: any, i: number) => (Array.isArray(m.content) && m.content.some((p: any) => p.cache_control) ? i : -1))
      .filter((i: number) => i >= 0)

  it('sends the cache key as session_id, prompt_cache_key and user', async () => {
    const body = await bodyFor(chat('openai/gpt-4.1-mini'))
    expect(body.session_id).toBe('quilltap:char:abc:v4')
    expect(body.prompt_cache_key).toBe('quilltap:char:abc:v4')
    expect(body.user).toBe('quilltap:char:abc:v4')
  })

  it('places no breakpoints unless Prompt Caching is on', async () => {
    const body = await bodyFor(chat('anthropic/claude-haiku-4.5'))
    expect(marked(body)).toEqual([])
    expect(body).not.toHaveProperty('cache_control')
  })

  it('places no breakpoints on non-Claude models even when on', async () => {
    const body = await bodyFor(chat('openai/gpt-4.1-mini', { enablePromptCaching: true }))
    expect(marked(body)).toEqual([])
  })

  it('marks the first system message and the history tail, never the newest line', async () => {
    const body = await bodyFor(chat('anthropic/claude-haiku-4.5', { enablePromptCaching: true }))
    expect(body).not.toHaveProperty('cache_control')
    expect(marked(body)).toEqual([0, 3])
    expect(body.messages[0].content).toEqual([{ type: 'text', text: 'identity stack', cache_control: { type: 'ephemeral' } }])
    expect(body.messages[4].content).toEqual([{ type: 'text', text: 'newest, wrapped in this turn' }])
  })

  it('renders every message as a list, marked or not, so a mark never changes the prefix', async () => {
    const body = await bodyFor(chat('anthropic/claude-haiku-4.5', { enablePromptCaching: true }))
    for (const m of body.messages) expect(Array.isArray(m.content)).toBe(true)
  })

  it('looks past a multi-character prefill to the newest user line', async () => {
    const body = await bodyFor(chat('anthropic/claude-haiku-4.5', { enablePromptCaching: true }, [
      { role: 'system', content: 'identity stack' },
      { role: 'user', content: 'older line' },
      { role: 'assistant', content: 'previous reply' },
      { role: 'user', content: 'vault whisper' },
      { role: 'user', content: 'newest, wrapped in this turn' },
      { role: 'assistant', content: '[Walt Pruitt]' },
    ]))
    expect(marked(body)).toEqual([0, 2, 3])
  })

  it('carries the one-hour TTL', async () => {
    const body = await bodyFor(chat('~anthropic/claude-sonnet-latest', { enablePromptCaching: true, cacheTTL: '1h' }))
    expect(body.messages[0].content[0].cache_control).toEqual({ type: 'ephemeral', ttl: '1h' })
  })

  it('marks the final tool result in a tool loop', async () => {
    const body = await bodyFor(chat('anthropic/claude-haiku-4.5', { enablePromptCaching: true }, [
      { role: 'system', content: 'identity stack' },
      { role: 'user', content: 'look it up' },
      { role: 'assistant', content: '', toolCalls: [{ id: 't1', type: 'function', function: { name: 'f', arguments: '{}' } }] },
      { role: 'tool', toolCallId: 't1', content: 'result' },
    ]))
    expect(marked(body)).toEqual([0, 3])
  })

  it('honours the host mark and never exceeds four breakpoints', async () => {
    const messages: any[] = [{ role: 'system', content: 'identity stack' }]
    messages.push({ role: 'user', content: 'SUMMARY', cacheControl: { type: 'ephemeral' } })
    for (let i = 0; i < 40; i++) messages.push({ role: i % 2 ? 'assistant' : 'user', content: `m${i}` })
    const body = await bodyFor(chat('anthropic/claude-haiku-4.5', { enablePromptCaching: true }, messages))
    const idx = marked(body)
    expect(idx.length).toBeLessThanOrEqual(4)
    // Final message is an assistant reply; the newest user line is the one before it.
    expect(idx).toEqual(expect.arrayContaining([0, 1, messages.length - 3]))
    expect(idx).not.toContain(messages.length - 2)
  })

  it('keeps OpenRouter\'s raw usage and cache-write tokens on the final chunk', async () => {
    const usage = { prompt_tokens: 500, completion_tokens: 3, total_tokens: 503, prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 480 } }
    fetchMock.mockResolvedValue(sseResponse([
      { choices: [{ delta: { content: 'x' }, finish_reason: 'stop' }] },
      { choices: [], usage },
    ]))
    const chunks = await collect(provider.streamMessage(chat('anthropic/claude-haiku-4.5', { enablePromptCaching: true }), 'sk-test'))
    const last = chunks[chunks.length - 1]
    expect(last.rawProviderUsage).toEqual(usage)
    expect(last.cacheUsage).toEqual({ cacheCreationInputTokens: 480 })
    expect(last.usage.promptTokens).toBe(500)
  })

  it('recognises Anthropic-routed model ids', () => {
    expect(isAnthropicRoutedModel('anthropic/claude-haiku-4.5')).toBe(true)
    expect(isAnthropicRoutedModel('~anthropic/claude-sonnet-latest')).toBe(true)
    expect(isAnthropicRoutedModel('openai/gpt-4o')).toBe(false)
    expect(isAnthropicRoutedModel(undefined)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// An error OpenRouter reports inside an HTTP 200
// ---------------------------------------------------------------------------

describe('OpenRouterProvider: an error in a 200 answer is an error', () => {
  const provider = new OpenRouterProvider()
  const originalFetch = global.fetch
  const params = { model: 'openai/gpt-4o', messages: [{ role: 'user', content: 'hi' }] } as unknown as LLMParams

  afterEach(() => {
    global.fetch = originalFetch
  })

  type Failure = Error & { code?: string }

  /** Streams `events` and gives what came out before the error, and the error. */
  async function streamed(events: unknown[]): Promise<{ chunks: any[]; error?: Failure }> {
    global.fetch = jest.fn(async () => sseResponse(events)) as unknown as typeof fetch
    const chunks: any[] = []
    try {
      for await (const chunk of provider.streamMessage(params, 'sk-test')) chunks.push(chunk)
    } catch (error) {
      return { chunks, error: error as Failure }
    }
    return { chunks }
  }

  async function sent(body: unknown): Promise<Failure | undefined> {
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => body })) as unknown as typeof fetch
    return provider.sendMessage(params, 'sk-test').then(() => undefined, (error) => error as Failure)
  }

  const text = { choices: [{ delta: { content: 'Once upon' } }] }

  it.each<[string, unknown, string | undefined, string | null]>([
    ['a rate limit', { code: 429, message: 'Rate limit exceeded' }, 'RATE_LIMIT', 'rate-limit'],
    ['a refused key', { code: 401, message: 'User not found' }, 'AUTH', 'auth'],
    ['a key without permission', { code: 403, message: 'Key limit reached' }, 'AUTH', 'auth'],
    ['a provider that is down', { code: 502, message: 'Provider returned error' }, 'NETWORK', 'network'],
    ['a timeout', { code: 408, message: 'Request timed out' }, 'NETWORK', 'network'],
    ['a lost provider, by name', { code: 'server_error', message: 'Provider disconnected' }, 'NETWORK', 'network'],
    ['a rate limit, by name', { code: 'rate_limit_exceeded', message: 'Slow down' }, 'RATE_LIMIT', 'rate-limit'],
    ['an error with no details', {}, 'NETWORK', 'network'],
    ['an error that is only text', 'upstream fell over', undefined, 'provider-error'],
    [
      'a moderated prompt',
      { code: 403, message: 'This model requires moderation', metadata: { reasons: ['violence'], flagged_input: 'a private line' } },
      'MODERATION_REJECTED',
      'moderation-refusal',
    ],
    [
      "an upstream's refusal, in its own words",
      { code: 400, message: 'Provider returned error', metadata: { provider_name: 'OpenAI', raw: { error: { code: 'content_policy_violation' } } } },
      'MODERATION_REJECTED',
      'moderation-refusal',
    ],
    ['a content filter, by name', { code: 'content_filter', message: 'Stopped' }, 'MODERATION_REJECTED', 'moderation-refusal'],
    ['an empty account', { code: 402, message: 'Insufficient credits' }, undefined, 'rate-limit'],
    ['a malformed request', { code: 400, message: 'Bad field' }, undefined, null],
  ])('%s: thrown with its kind, streamed or not', async (_what, error, code, trigger) => {
    const { chunks, error: thrown } = await streamed([text, { choices: [{ delta: { content: '' }, finish_reason: 'error' }], error }])
    expect(chunks).toEqual([{ content: 'Once upon', done: false }])
    const answered = await sent({ error })
    for (const failure of [thrown, answered]) {
      expect(failure).toBeInstanceOf(Error)
      expect(failure?.code).toBe(code)
      expect(classifyFallbackTrigger(failure)).toBe(trigger)
      expect(failure?.message).toMatch(/^OpenRouter API error: /)
      expect(failure?.message).not.toContain('a private line')
    }
  })

  it('a prompt that is too long still reaches the too-long recovery', async () => {
    const error = {
      code: 400,
      message: 'Provider returned error',
      metadata: { raw: "This model's maximum context length is 8192 tokens" },
    }
    expect(isTokenLimitError(await sent({ error }))).toBe(true)
    expect(isTokenLimitError((await streamed([{ error }])).error)).toBe(true)
  })

  it.each<[string, unknown]>([
    ['finish reason error and nothing else', { choices: [{ delta: {}, message: { content: 'Once' }, finish_reason: 'error' }] }],
    ['an error on the choice', { choices: [{ delta: {}, message: { content: 'Once' }, finish_reason: 'stop', error: { code: 503, message: 'No provider' } }] }],
    ['an error event with no choices', { error: { code: 502, message: 'Gone' } }],
  ])('%s: thrown', async (_what, body) => {
    expect((await streamed([text, body])).error?.code).toBe('NETWORK')
    expect((await sent(body))?.code).toBe('NETWORK')
  })

  it('never hands over the tool calls gathered before the error', async () => {
    const call = { index: 0, id: 'call_1', function: { name: 'write_file', arguments: '{"path":"a.md"}' } }
    const { chunks, error } = await streamed([
      { choices: [{ delta: { tool_calls: [call] } }] },
      { choices: [{ delta: {}, finish_reason: 'error' }] },
    ])
    expect(error?.code).toBe('NETWORK')
    expect(chunks).toEqual([])
  })

  it('keeps the text that came in the same event as the error', async () => {
    const { chunks } = await streamed([{ choices: [{ delta: { content: 'last words' }, finish_reason: 'error' }], error: { code: 502, message: 'Gone' } }])
    expect(chunks).toEqual([{ content: 'last words', done: false }])
  })

  it('takes a null error for no error', async () => {
    const { chunks, error } = await streamed([{ error: null, choices: [{ delta: { content: 'Whole.' }, finish_reason: 'stop', error: null }] }])
    expect(error).toBeUndefined()
    expect(chunks.at(-1).done).toBe(true)
    expect(await sent({ error: null, choices: [{ message: { content: 'Whole.' }, finish_reason: 'stop' }] })).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// An HTTP error status
// ---------------------------------------------------------------------------

describe('OpenRouterProvider: an HTTP error status is read like an error in the answer (S12.P39)', () => {
  const provider = new OpenRouterProvider()
  const originalFetch = global.fetch
  const params = { model: 'openai/gpt-4o', messages: [{ role: 'user', content: 'hi' }] } as unknown as LLMParams

  afterEach(() => {
    global.fetch = originalFetch
  })

  type Failure = Error & { code?: string; statusCode?: number; retryAfterMs?: number }

  /** What the non-streaming call and the stream each throw. */
  async function failures(status: number, body: unknown, headers: Record<string, string> = {}): Promise<Failure[]> {
    const text = typeof body === 'string' ? body : JSON.stringify(body)
    global.fetch = jest.fn(async () => new Response(text, { status, headers })) as unknown as typeof fetch
    const answered = await provider.sendMessage(params, 'sk-test').then(() => undefined, (error) => error)
    let streamed: unknown
    try {
      for await (const _chunk of provider.streamMessage(params, 'sk-test')) { /* nothing is expected */ }
    } catch (error) {
      streamed = error
    }
    return [answered, streamed] as Failure[]
  }

  it("a prompt OpenRouter's own moderation blocked reaches the Concierge, and is not quoted", async () => {
    const logged: unknown[] = []
    for (const level of ['debug', 'info', 'warn', 'error'] as const) {
      jest.spyOn(console, level).mockImplementation((...args: unknown[]) => { logged.push(...args) })
    }
    for (const code of [403, undefined]) {
      const error = {
        ...(code ? { code } : {}),
        message: 'Your chosen model requires review and your input was flagged',
        metadata: { reasons: ['violence'], flagged_input: 'a private line', provider_name: 'OpenAI' },
      }
      for (const failure of await failures(403, { error })) {
        expect(failure.code).toBe('MODERATION_REJECTED')
        expect(failure.statusCode).toBe(403)
        expect(classifyFallbackTrigger(failure)).toBe('moderation-refusal')
        expect(failure.message).toBe(
          'OpenRouter API error: 403 - Your chosen model requires review and your input was flagged',
        )
      }
    }
    jest.restoreAllMocks()
    expect(logged.join('\n')).toContain('OpenRouter API error')
    expect(logged.join('\n')).not.toContain('a private line')
  })

  it.each<[string, number, unknown, string | undefined, string | null]>([
    ['a plain 403', 403, { error: { code: 403, message: 'Key limit reached' } }, 'AUTH', 'auth'],
    ['a 401 whose body gives no code', 401, { error: { message: 'User not found' } }, 'AUTH', 'auth'],
    ['a 502', 502, { error: { code: 502, message: 'Provider returned error' } }, 'NETWORK', 'network'],
    ['a 503 that is a page', 503, '<html>Service down</html>', 'NETWORK', 'network'],
    ['a 500 with nothing in it', 500, '', 'NETWORK', 'network'],
    ['an empty account', 402, { error: { code: 402, message: 'Insufficient credits' } }, undefined, 'rate-limit'],
    ['a malformed request', 400, { error: { code: 400, message: 'Bad field' } }, undefined, null],
  ])('%s keeps its status and its kind', async (_what, status, body, code, trigger) => {
    for (const failure of await failures(status, body)) {
      expect(failure).toBeInstanceOf(Error)
      expect(failure.code).toBe(code)
      expect(classifyFallbackTrigger(failure)).toBe(trigger)
      expect(failure.message.startsWith(`OpenRouter API error: ${status} - `)).toBe(true)
    }
  })

  it('keeps the status beside a code in words', async () => {
    for (const failure of await failures(400, { error: { code: 'context_length_exceeded', message: 'Too much' } })) {
      expect(failure.message).toBe('OpenRouter API error: 400 context_length_exceeded - Too much')
      expect(isTokenLimitError(failure)).toBe(true)
    }
    for (const failure of await failures(401, { error: { code: 'invalid_api_key', message: 'No' } })) {
      expect(failure.code).toBe('AUTH')
    }
  })

  it('keeps the words of a body that is not JSON', async () => {
    for (const failure of await failures(503, 'upstream connect error')) {
      expect(failure.message).toBe('OpenRouter API error: 503 - upstream connect error')
    }
  })

  it('a rate limit says how long to wait', async () => {
    for (const failure of await failures(429, { error: { code: 429, message: 'Slow down' } }, { 'retry-after': '7' })) {
      expect(failure.code).toBe('RATE_LIMIT')
      expect(failure.retryAfterMs).toBe(7000)
    }
  })

  it('a prompt that is too long still reaches the too-long recovery', async () => {
    const error = {
      code: 400,
      message: 'Provider returned error',
      metadata: { raw: "This model's maximum context length is 8192 tokens" },
    }
    for (const failure of await failures(400, { error })) expect(isTokenLimitError(failure)).toBe(true)
  })
})
