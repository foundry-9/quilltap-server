/**
 * Issue #432: metadata requests (connection checks, model lists, /api/show,
 * the NanoGPT catalog) must settle when the server accepts the connection and
 * never answers. The fetch mock below honors `signal` and otherwise hangs;
 * AbortSignal.timeout is shortened so the real deadline is not waited out.
 *
 * Issue #484: the same holds for every other non-chat `fetch` a plugin makes —
 * key checks, model lists, embeddings, image generation and web search. Those
 * cases run on fake timers and prove the call settles exactly at its kind's
 * budget in the SDK's call-budget table (spec 2 §5.5). The SDK-backed sites are in `sdk-call-timeouts.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { callBudgetMs } from '@quilltap/plugin-sdk/runtime'

import { OllamaProvider } from '@/plugins/dist/qtap-plugin-ollama/provider'
import { OllamaEmbeddingProvider } from '@/plugins/dist/qtap-plugin-ollama/embedding-provider'
import { fetchOllamaModelCatalog } from '@/plugins/dist/qtap-plugin-ollama/model-catalog'
import { fetchNanoGPTModelCatalog } from '@/plugins/dist/qtap-plugin-nanogpt/model-catalog'
import { NANOGPT_CHECK_TIMEOUT_MS } from '@/plugins/dist/qtap-plugin-nanogpt/models'
import { OllamaEmbeddingProvider as OllamaEmbeddings } from '@/plugins/dist/qtap-plugin-ollama/embedding-provider'
import { createOpenAIEmbeddingProvider } from '@/plugins/dist/qtap-plugin-openai/embedding-provider'
import { createNanoGPTEmbeddingProvider } from '@/plugins/dist/qtap-plugin-nanogpt/embedding-provider'
import { NanoGPTImageProvider } from '@/plugins/dist/qtap-plugin-nanogpt/image-provider'
import { GoogleImagenProvider } from '@/plugins/dist/qtap-plugin-google/image-provider'
import { GoogleProvider } from '@/plugins/dist/qtap-plugin-google/provider'
import { fetchGoogleModelCatalog } from '@/plugins/dist/qtap-plugin-google/model-catalog'
import { GrokImageProvider } from '@/plugins/dist/qtap-plugin-grok/image-provider'
import { OpenRouterImageProvider } from '@/plugins/dist/qtap-plugin-openrouter/image-provider'
import { fetchOpenRouterModelCatalog } from '@/plugins/dist/qtap-plugin-openrouter/model-catalog'
import { plugin as bravePlugin } from '@/plugins/dist/qtap-plugin-search-brave/index'
import { plugin as serperPlugin } from '@/plugins/dist/qtap-plugin-search-serper/index'

const realTimeout = AbortSignal.timeout.bind(AbortSignal)
let requestedTimeouts: number[]
let fetchUrls: string[]
/** A canned answer for some URLs; every other request hangs. */
let answer: ((url: string) => Response | undefined) | null
let originalFetch: typeof fetch

beforeEach(() => {
  requestedTimeouts = []
  fetchUrls = []
  answer = null
  originalFetch = global.fetch
  jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
    requestedTimeouts.push(ms)
    return realTimeout(20)
  })
  // Never answers; rejects only when its signal fires.
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    fetchUrls.push(String(input))
    const canned = answer?.(String(input))
    if (canned) return Promise.resolve(canned)
    return new Promise((_resolve, reject) => {
      const signal = init?.signal
      if (!signal) return // an unbounded request would hang here
      signal.addEventListener('abort', () => reject(signal.reason))
    })
  }) as unknown as typeof fetch
})

afterEach(() => {
  global.fetch = originalFetch
  jest.restoreAllMocks()
})

describe('Ollama metadata requests time out', () => {
  const base = 'http://localhost:11434'

  it('validateApiKey answers false', async () => {
    await expect(new OllamaProvider(base).validateApiKey('')).resolves.toBe(false)
    expect(requestedTimeouts).toHaveLength(1)
  })

  it('getAvailableModels answers an empty list', async () => {
    await expect(new OllamaProvider(base).getAvailableModels('')).resolves.toEqual([])
    expect(requestedTimeouts).toHaveLength(1)
  })

  it('embedding getAvailableModels answers an empty list', async () => {
    await expect(new OllamaEmbeddingProvider(base).getAvailableModels()).resolves.toEqual([])
    expect(requestedTimeouts).toHaveLength(1)
  })

  it('embedding isAvailable answers false', async () => {
    await expect(new OllamaEmbeddingProvider(base).isAvailable()).resolves.toBe(false)
    expect(requestedTimeouts).toHaveLength(1)
  })

  it('embedding /api/show lookup falls back to the default context length', async () => {
    const provider = new OllamaEmbeddingProvider(base) as unknown as {
      fetchModelNumCtx(model: string): Promise<{ numCtx: number; derived: boolean }>
    }
    const result = await provider.fetchModelNumCtx('nomic-embed-text')
    expect(result.derived).toBe(false)
    expect(requestedTimeouts).toHaveLength(1)
  })

  it('the model catalog rejects', async () => {
    await expect(fetchOllamaModelCatalog(base)).rejects.toBeDefined()
    expect(requestedTimeouts).toHaveLength(1)
  })
})

describe('NanoGPT model catalog', () => {
  it('rejects when the endpoint never answers, using the check timeout', async () => {
    await expect(fetchNanoGPTModelCatalog('key')).rejects.toBeDefined()
    expect(requestedTimeouts).toEqual([NANOGPT_CHECK_TIMEOUT_MS])
  })

  it("honors a profile's Base URL", async () => {
    await expect(fetchNanoGPTModelCatalog('key', 'https://proxy.example/v1/')).rejects.toBeDefined()
    expect(fetchUrls).toEqual(['https://proxy.example/v1/models?detailed=true'])
  })

  it('uses the default gateway when no Base URL is given', async () => {
    await expect(fetchNanoGPTModelCatalog('')).rejects.toBeDefined()
    expect(fetchUrls[0]).toBe('https://api.nano-gpt.com/api/v1/models?detailed=true')
  })
})

describe('non-chat provider calls settle at their call budget (#484)', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    // A timeout signal on the fake clock, so the five-minute budget can be
    // walked to the millisecond.
    jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      requestedTimeouts.push(ms)
      const controller = new AbortController()
      setTimeout(() => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms)
      return controller.signal
    })
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  /**
   * Unsettled one millisecond before the budget, settled at it. A plugin moved
   * onto the SDK's call-budget table passes its kind's budget (S2.P6).
   */
  async function settlesAtBudget(run: () => Promise<unknown>, budgetMs: number): Promise<void> {
    let settled = false
    const done = run().then(
      () => { settled = true },
      () => { settled = true },
    )
    await jest.advanceTimersByTimeAsync(budgetMs - 1)
    expect(settled).toBe(false)
    await jest.advanceTimersByTimeAsync(1)
    expect(settled).toBe(true)
    await done
    expect(requestedTimeouts).toContain(budgetMs)
  }

  describe('key check', () => {
    it('Google validateApiKey', () => settlesAtBudget(() => new GoogleProvider().validateApiKey('k'), callBudgetMs('keyCheck')))
    it('Google image validateApiKey', () => settlesAtBudget(() => new GoogleImagenProvider().validateApiKey('k'), callBudgetMs('keyCheck')))
    it('Brave validateApiKey', () => settlesAtBudget(() => bravePlugin.validateApiKey!('k'), callBudgetMs('keyCheck')))
    it('Serper validateApiKey', () => settlesAtBudget(() => serperPlugin.validateApiKey!('k'), callBudgetMs('keyCheck')))
  })

  describe('model list', () => {
    it('Google models', () => settlesAtBudget(() => new GoogleProvider().getAvailableModels('k'), callBudgetMs('modelList')))
    it('Google model catalog', () => settlesAtBudget(() => fetchGoogleModelCatalog('k'), callBudgetMs('modelList')))
    it('Google image models', () => settlesAtBudget(() => new GoogleImagenProvider().getAvailableModels('k'), callBudgetMs('modelList')))
    it('OpenRouter model catalog', () => settlesAtBudget(() => fetchOpenRouterModelCatalog('k'), callBudgetMs('modelList')))
    it('Grok image models', () => settlesAtBudget(() => new GrokImageProvider().getAvailableModels('k'), callBudgetMs('modelList')))
    it('NanoGPT image models', () =>
      settlesAtBudget(() => new NanoGPTImageProvider().getAvailableModels('k'), callBudgetMs('modelList')))
    it('OpenAI embedding models', () => settlesAtBudget(() => createOpenAIEmbeddingProvider().getAvailableModels!('k'), callBudgetMs('modelList')))
    it('NanoGPT embedding models', () =>
      settlesAtBudget(() => createNanoGPTEmbeddingProvider().getAvailableModels!('k'), callBudgetMs('modelList')))
  })

  describe('embedding', () => {
    it('OpenAI single text', () =>
      settlesAtBudget(() => createOpenAIEmbeddingProvider().generateEmbedding('hello', 'text-embedding-3-small', 'k'), callBudgetMs('embedding')))
    it('OpenAI batch', () =>
      settlesAtBudget(() => createOpenAIEmbeddingProvider().generateBatchEmbeddings!(['a', 'b'], 'text-embedding-3-small', 'k'), callBudgetMs('embedding')))
    it('NanoGPT single text', () =>
      settlesAtBudget(
        () => createNanoGPTEmbeddingProvider().generateEmbedding('hello', 'text-embedding-3-small', 'k'),
        callBudgetMs('embedding'),
      ))
    it('NanoGPT batch', () =>
      settlesAtBudget(
        () => createNanoGPTEmbeddingProvider().generateBatchEmbeddings!(['a', 'b'], 'text-embedding-3-small', 'k'),
        callBudgetMs('embedding'),
      ))
    it('Ollama', () => {
      // The /api/show lookup answers at once, so only /api/embed is left hanging.
      answer = (url) => (url.endsWith('/api/show') ? ({ ok: false, status: 404 } as Response) : undefined)
      return settlesAtBudget(
        () => new OllamaEmbeddings('http://localhost:11434').generateEmbedding('hello', 'nomic-embed-text', ''),
        callBudgetMs('embedding'),
      )
    })
  })

  describe('image', () => {
    it('Google Imagen', () =>
      settlesAtBudget(() => new GoogleImagenProvider().generateImage({ prompt: 'a lighthouse', model: 'imagen-4' }, 'k'), callBudgetMs('image')))
    it('Google Gemini image', () =>
      settlesAtBudget(() => new GoogleImagenProvider().generateImage({ prompt: 'a lighthouse', model: 'gemini-2.5-flash-image' }, 'k'), callBudgetMs('image')))
    it('OpenRouter', () =>
      settlesAtBudget(() => new OpenRouterImageProvider().generateImage({ prompt: 'a lighthouse' }, 'k'), callBudgetMs('image')))
  })

  describe('search', () => {
    it('Brave', () => settlesAtBudget(() => bravePlugin.executeSearch('lighthouses', 3, 'k'), callBudgetMs('search')))
    it('Serper', () => settlesAtBudget(() => serperPlugin.executeSearch('lighthouses', 3, 'k'), callBudgetMs('search')))
  })
})
