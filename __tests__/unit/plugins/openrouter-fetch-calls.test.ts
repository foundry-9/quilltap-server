/**
 * @jest-environment node
 *
 * OpenRouter's model lists, key checks and embeddings without the SDK
 * (refactor 4.17, spec 2 Phase 4; #484 for OpenRouter).
 *
 * Each is one `fetch` to `https://openrouter.ai/api/v1/…` bounded by its
 * kind's budget in the SDK's call-budget table (15 s for model lists and key
 * checks, 120 s for an embedding; spec 2 Phase 10), with no retries. The
 * embeddings go through the SDK's shared OpenAI-style embedding client
 * (Phase 10). Every call is checked on success, on an HTTP error and on a
 * server that never answers.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

import { OpenRouterProvider } from '@/plugins/dist/qtap-plugin-openrouter/provider'
import { OpenRouterImageProvider } from '@/plugins/dist/qtap-plugin-openrouter/image-provider'
import { createOpenRouterEmbeddingProvider } from '@/plugins/dist/qtap-plugin-openrouter/embedding-provider'
import { callBudgetMs, type CallKind } from '@quilltap/plugin-sdk/runtime'

const MODEL_LIST_MS = callBudgetMs('modelList')
const KEY_CHECK_MS = callBudgetMs('keyCheck')
const EMBEDDING_MS = callBudgetMs('embedding')

const KEY = 'sk-or-test'

let fetchMock: jest.Mock
let originalFetch: typeof fetch
let requestedTimeouts: number[]

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

function errorResponse(status: number, text: string): Response {
  return {
    ok: false,
    status,
    json: async () => { throw new Error('not JSON') },
    text: async () => text,
  } as unknown as Response
}

/** A fetch that never answers and rejects only when its signal fires. */
function hangingFetch(_input: unknown, init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const signal = init?.signal
    if (!signal) return
    signal.addEventListener('abort', () => reject(signal.reason))
  })
}

function call(index = 0): { url: string; init: RequestInit } {
  const [url, init] = fetchMock.mock.calls[index] as [string, RequestInit]
  return { url, init }
}

beforeEach(() => {
  requestedTimeouts = []
  originalFetch = global.fetch
  fetchMock = jest.fn()
  global.fetch = fetchMock as unknown as typeof fetch
  const realTimeout = AbortSignal.timeout.bind(AbortSignal)
  jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
    requestedTimeouts.push(ms)
    return realTimeout(ms)
  })
})

afterEach(() => {
  global.fetch = originalFetch
  jest.restoreAllMocks()
})

describe('success', () => {
  it('lists chat models from GET /models with the key, bounded at the model-list budget', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [{ id: 'openai/gpt-4o' }, { id: 'anthropic/claude-sonnet-4.5' }] }))

    await expect(new OpenRouterProvider().getAvailableModels(KEY)).resolves.toEqual([
      'openai/gpt-4o',
      'anthropic/claude-sonnet-4.5',
    ])

    const { url, init } = call()
    expect(url).toBe('https://openrouter.ai/api/v1/models')
    expect(init.method).toBe('GET')
    expect(init.headers).toMatchObject({ Authorization: `Bearer ${KEY}`, 'X-Title': 'Quilltap' })
    expect((init.headers as Record<string, string>)['User-Agent']).toMatch(/^Quilltap\//)
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(requestedTimeouts).toEqual([MODEL_LIST_MS])
  })

  it('checks a key with the same request, for chat and for images', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [] }))

    await expect(new OpenRouterProvider().validateApiKey(KEY)).resolves.toBe(true)
    await expect(new OpenRouterImageProvider().validateApiKey(KEY)).resolves.toBe(true)
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://openrouter.ai/api/v1/models',
      'https://openrouter.ai/api/v1/models',
    ])
    expect(requestedTimeouts).toEqual([KEY_CHECK_MS, KEY_CHECK_MS])
  })

  it('lists embedding models from GET /embeddings/models', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [{ id: 'openai/text-embedding-3-small' }] }))

    await expect(createOpenRouterEmbeddingProvider().getAvailableModels!(KEY)).resolves.toEqual([
      'openai/text-embedding-3-small',
    ])
    expect(call().url).toBe('https://openrouter.ai/api/v1/embeddings/models')
    expect(call().init.headers).toMatchObject({ Authorization: `Bearer ${KEY}`, 'X-Title': 'Quilltap' })
    expect(requestedTimeouts).toEqual([MODEL_LIST_MS])
  })

  it('embeds one text through POST /embeddings and reads the OpenAI-shaped answer', async () => {
    fetchMock.mockResolvedValue(jsonResponse({
      model: 'openai/text-embedding-3-small',
      data: [{ index: 0, embedding: [0.25, -0.5, 1] }],
      usage: { prompt_tokens: 3, total_tokens: 3, cost: 0.00001 },
    }))

    const result = await createOpenRouterEmbeddingProvider().generateEmbedding(
      'hello', 'openai/text-embedding-3-small', KEY, { dimensions: 3 },
    )

    expect(result).toEqual({
      embedding: [0.25, -0.5, 1],
      model: 'openai/text-embedding-3-small',
      dimensions: 3,
      usage: { promptTokens: 3, totalTokens: 3 },
    })
    const { url, init } = call()
    expect(url).toBe('https://openrouter.ai/api/v1/embeddings')
    expect(init.method).toBe('POST')
    expect(init.headers).toMatchObject({
      Authorization: `Bearer ${KEY}`,
      'Content-Type': 'application/json',
      'X-Title': 'Quilltap',
    })
    expect((init.headers as Record<string, string>)['User-Agent']).toMatch(/^Quilltap\//)
    expect(JSON.parse(init.body as string)).toEqual({
      input: 'hello',
      model: 'openai/text-embedding-3-small',
      dimensions: 3,
    })
    expect(requestedTimeouts).toEqual([EMBEDDING_MS])
  })

  it('embeds a batch and sends no dimensions when none is asked', async () => {
    fetchMock.mockResolvedValue(jsonResponse({
      model: 'openai/text-embedding-3-small',
      data: [{ index: 0, embedding: [1, 2] }, { index: 1, embedding: [0.5, 2] }],
    }))

    const results = await createOpenRouterEmbeddingProvider().generateBatchEmbeddings!(
      ['a', 'b'], 'openai/text-embedding-3-small', KEY,
    )

    expect(results.map((r) => r.embedding)).toEqual([[1, 2], [0.5, 2]])
    expect(results.every((r) => r.usage === undefined)).toBe(true)
    expect(JSON.parse(call().init.body as string)).toEqual({
      input: ['a', 'b'],
      model: 'openai/text-embedding-3-small',
    })
  })
})

describe('an HTTP error', () => {
  it('gives an empty chat model list and an invalid key', async () => {
    fetchMock.mockResolvedValue(errorResponse(401, '{"error":{"message":"No auth credentials found"}}'))

    await expect(new OpenRouterProvider().getAvailableModels(KEY)).resolves.toEqual([])
    await expect(new OpenRouterProvider().validateApiKey(KEY)).resolves.toBe(false)
    await expect(new OpenRouterImageProvider().validateApiKey(KEY)).resolves.toBe(false)
  })

  it('makes image model discovery throw, so the host labels its built-in list', async () => {
    fetchMock.mockResolvedValue(errorResponse(500, 'upstream exploded'))

    await expect(new OpenRouterImageProvider().getAvailableModels(KEY)).rejects.toThrow(
      'OpenRouter API error: 500 - upstream exploded',
    )
  })

  it('gives an empty embedding model list', async () => {
    fetchMock.mockResolvedValue(errorResponse(503, 'unavailable'))

    await expect(createOpenRouterEmbeddingProvider().getAvailableModels!(KEY)).resolves.toEqual([])
  })

  it('makes an embedding throw with the provider’s reason and the contract’s code, once (no retry)', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: { message: 'rate limited' } }, 429))

    await expect(
      createOpenRouterEmbeddingProvider().generateEmbedding('hello', 'openai/text-embedding-3-small', KEY),
    ).rejects.toMatchObject({ message: 'OpenRouter embedding failed: rate limited', code: 'RATE_LIMIT' })
    await expect(
      createOpenRouterEmbeddingProvider().generateBatchEmbeddings!(['a'], 'openai/text-embedding-3-small', KEY),
    ).rejects.toMatchObject({ message: 'OpenRouter batch embedding failed: rate limited', code: 'RATE_LIMIT' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('rejects an answer with no vector', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: 'odd' }))

    await expect(
      createOpenRouterEmbeddingProvider().generateEmbedding('hello', 'openai/text-embedding-3-small', KEY),
    ).rejects.toThrow('No embedding returned from OpenRouter')
    await expect(new OpenRouterImageProvider().getAvailableModels(KEY)).rejects.toThrow(
      'OpenRouter /models response had no data array',
    )
  })
})

describe('a server that never answers settles at its call budget', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      requestedTimeouts.push(ms)
      const controller = new AbortController()
      setTimeout(() => controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), ms)
      return controller.signal
    })
    fetchMock.mockImplementation(hangingFetch as never)
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  /** Pending one millisecond before the budget; settled at it, with the outcome. */
  async function settleAtBudget<T>(run: () => Promise<T>, kind: CallKind): Promise<{ value?: T; error?: unknown }> {
    const budgetMs = callBudgetMs(kind)
    let outcome: { value?: T; error?: unknown } | undefined
    const done = run().then(
      (value) => { outcome = { value } },
      (error) => { outcome = { error } },
    )
    await jest.advanceTimersByTimeAsync(budgetMs - 1)
    expect(outcome).toBeUndefined()
    await jest.advanceTimersByTimeAsync(1)
    await done
    expect(outcome).toBeDefined()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    return outcome!
  }

  it('chat model list: empty', async () => {
    expect(await settleAtBudget(() => new OpenRouterProvider().getAvailableModels(KEY), 'modelList')).toEqual({ value: [] })
  })

  it('key check: invalid', async () => {
    expect(await settleAtBudget(() => new OpenRouterProvider().validateApiKey(KEY), 'keyCheck')).toEqual({ value: false })
  })

  it('image model list: throws the timeout', async () => {
    const { error } = await settleAtBudget(() => new OpenRouterImageProvider().getAvailableModels(KEY), 'modelList')
    expect((error as DOMException).name).toBe('TimeoutError')
  })

  it('embedding model list: empty', async () => {
    expect(await settleAtBudget(() => createOpenRouterEmbeddingProvider().getAvailableModels!(KEY), 'modelList')).toEqual({ value: [] })
  })

  it('embedding: fails as a network error naming the timeout', async () => {
    const { error } = await settleAtBudget(() =>
      createOpenRouterEmbeddingProvider().generateEmbedding('hello', 'openai/text-embedding-3-small', KEY),
    'embedding')
    expect(error).toMatchObject({ code: 'NETWORK', message: expect.stringMatching(/^OpenRouter embedding failed: .*timeout/i) })
  })

  it('batch embedding: fails as a network error naming the timeout', async () => {
    const { error } = await settleAtBudget(() =>
      createOpenRouterEmbeddingProvider().generateBatchEmbeddings!(['a', 'b'], 'openai/text-embedding-3-small', KEY),
    'embedding')
    expect(error).toMatchObject({ code: 'NETWORK', message: expect.stringMatching(/^OpenRouter batch embedding failed: .*timeout/i) })
  })
})
