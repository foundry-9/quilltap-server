/**
 * lib/llm/pricing-fetcher.ts — an OpenRouter profile's prices, read with its
 * own key through the same bounded `GET /api/v1/models` fetch as the public
 * catalog (refactor 4.17, spec 2 Phase 4). Before, this went through the
 * OpenRouter SDK with no time limit.
 */

import {
  findOpenRouterPublicModel,
  findOpenRouterPublicSiblings,
  getModelPricing,
  getOpenRouterPricingForModel,
  getProviderPricing,
} from '@/lib/llm/pricing-fetcher'
import { hasModelCatalog } from '@/lib/plugins/provider-registry'
import { getRepositories } from '@/lib/repositories/factory'
import { fakeRepositories } from '@/__tests__/helpers/fake-repositories'

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn().mockReturnThis() },
}))

jest.mock('@/lib/plugins/provider-registry', () => ({
  getProviderModelCatalog: jest.fn(),
  hasModelCatalog: jest.fn(),
}))

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

const MODELS_URL = 'https://openrouter.ai/api/v1/models'
/** The fail-fast budget both OpenRouter price fetches use. */
const BUDGET_MS = 3000

const CATALOG = {
  data: [
    {
      id: 'vendor/dear',
      name: 'Dear',
      pricing: { prompt: '0.00001', completion: '0.00003' },
      context_length: 128000,
      top_provider: { max_completion_tokens: 16000 },
      architecture: { modality: 'text+image->text' },
      supported_parameters: ['tools', 'temperature'],
    },
    {
      id: 'vendor/cheap',
      name: 'Cheap',
      pricing: { prompt: '0.0000001', completion: '0.0000002' },
      context_length: 32000,
      architecture: { modality: 'text->text' },
      supported_parameters: ['temperature'],
    },
    { id: 'openai/gpt-4o', name: 'GPT-4o', pricing: { prompt: '0.0000025', completion: '0.00001' } },
  ],
}

let fetchMock: jest.Mock
let originalFetch: typeof fetch
let now = 1_900_000_000_000

beforeEach(() => {
  jest.clearAllMocks()
  // Each test starts past the previous test's cache lifetimes.
  now += 48 * 60 * 60 * 1000
  jest.spyOn(Date, 'now').mockImplementation(() => now)
  jest.mocked(hasModelCatalog).mockReturnValue(false)
  jest.mocked(getRepositories).mockReturnValue({
    connections: {
      findAll: jest.fn().mockResolvedValue([{ id: 'p1', provider: 'OPENROUTER', apiKeyId: 'key-1', baseUrl: null }]),
      findApiKeyById: jest.fn().mockResolvedValue({ key_value: 'sk-or-key' }),
    },
  } as never)
  originalFetch = global.fetch
  fetchMock = jest.fn()
  global.fetch = fetchMock as unknown as typeof fetch
})

afterEach(() => {
  global.fetch = originalFetch
  jest.useRealTimers()
  jest.restoreAllMocks()
})

describe("an OpenRouter profile's prices", () => {
  it("are read from GET /models with the profile's key, in the budget, mapped and sorted", async () => {
    const timeouts: number[] = []
    const realTimeout = AbortSignal.timeout.bind(AbortSignal)
    jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      timeouts.push(ms)
      return realTimeout(ms)
    })
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => CATALOG })

    const dear = await getModelPricing('OPENROUTER', 'vendor/dear')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(MODELS_URL)
    expect(init.method).toBe('GET')
    expect(init.headers).toMatchObject({ Authorization: 'Bearer sk-or-key' })
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(timeouts).toEqual([BUDGET_MS])

    expect(dear).toMatchObject({
      modelId: 'vendor/dear',
      provider: 'OPENROUTER',
      name: 'Dear',
      promptCostPer1M: 10,
      completionCostPer1M: 30,
      contextLength: 128000,
      maxCompletionTokens: 16000,
      supportsVision: true,
      supportsTools: true,
    })
    // Cheapest first, as before.
    const all = await getProviderPricing('OPENROUTER')
    expect(all.map(m => m.modelId)).toEqual(['vendor/cheap', 'openai/gpt-4o', 'vendor/dear'])
    expect(all[0]).toMatchObject({ supportsVision: false, supportsTools: false })
  })

  it('are read with the next profile\'s key when the first one\'s is switched off', async () => {
    jest.mocked(getRepositories).mockReturnValue(fakeRepositories({
      connections: {
        findAll: async () => [
          { id: 'p1', provider: 'OPENROUTER', apiKeyId: 'off', baseUrl: null },
          { id: 'p2', provider: 'OPENROUTER', apiKeyId: 'on', baseUrl: null },
        ] as never,
        findApiKeyById: async (id) => ({ id, label: id, key_value: `key-${id}`, isActive: id === 'on' }) as never,
      },
    }).container)
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => CATALOG })

    await getModelPricing('OPENROUTER', 'vendor/dear')

    expect(fetchMock.mock.calls.map(([, init]) => init.headers.Authorization)).toEqual(['Bearer key-on'])
  })

  it('are empty on an HTTP error, so no price is found', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 401, json: async () => ({}) })

    await expect(getModelPricing('OPENROUTER', 'vendor/dear')).resolves.toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('give up at the budget when openrouter.ai never answers', async () => {
    jest.useFakeTimers({ doNotFake: ['Date'] })
    jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      const controller = new AbortController()
      setTimeout(() => controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), ms)
      return controller.signal
    })
    fetchMock.mockImplementation((_url: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))
    }))

    let settled = false
    let result: unknown
    const done = getModelPricing('OPENROUTER', 'vendor/dear').then((r) => {
      settled = true
      result = r
    })
    await jest.advanceTimersByTimeAsync(BUDGET_MS - 1)
    expect(settled).toBe(false)
    await jest.advanceTimersByTimeAsync(1)
    await done
    expect(settled).toBe(true)
    expect(result).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('a failed OpenRouter price fetch (#539)', () => {
  it('is retried after five minutes, not a day', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) })

    await expect(getModelPricing('OPENROUTER', 'vendor/dear')).resolves.toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => CATALOG })

    // Within the retry window the empty entry is served from the cache.
    now += 60 * 1000
    await expect(getModelPricing('OPENROUTER', 'vendor/dear')).resolves.toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Past it, OpenRouter alone is fetched again and its prices are stored.
    now += 5 * 60 * 1000
    const dear = await getModelPricing('OPENROUTER', 'vendor/dear')
    expect(dear?.promptCostPer1M).toBe(10)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // A success clears the retry: the next read is a cache hit.
    now += 10 * 60 * 1000
    await getModelPricing('OPENROUTER', 'vendor/dear')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe('the public catalog', () => {
  it('is the same request without a key', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => CATALOG })

    const match = await getOpenRouterPricingForModel('OPENAI', 'gpt-4o')

    expect(match).toMatchObject({ modelId: 'openai/gpt-4o', provider: 'OPENROUTER', promptCostPer1M: 2.5 })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(MODELS_URL)
    expect(init.headers).not.toHaveProperty('Authorization')
  })

  it("lists a model's siblings: the same maker's other models, never the model itself (#776)", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => CATALOG })

    const dear = await findOpenRouterPublicModel('SOME_AGGREGATOR', 'vendor/dear')
    expect(dear?.modelId).toBe('vendor/dear')

    const siblings = await findOpenRouterPublicSiblings(dear!)
    expect(siblings.map((m) => m.modelId)).toEqual(['vendor/cheap'])
  })

  it('has no siblings for an id with no maker prefix', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => CATALOG })
    const bare = { modelId: 'local-model', provider: 'OLLAMA', name: 'Local', promptCostPer1M: 0, completionCostPer1M: 0 }
    expect(await findOpenRouterPublicSiblings(bare as never)).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
