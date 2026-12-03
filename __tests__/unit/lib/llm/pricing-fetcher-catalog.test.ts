/**
 * @jest-environment node
 *
 * lib/llm/pricing-fetcher.ts — prices read from a provider plugin's live
 * model catalog (NanoGPT's states them).
 */

import { getModelPricing } from '@/lib/llm/pricing-fetcher'
import { getProviderModelCatalog, hasModelCatalog } from '@/lib/plugins/provider-registry'
import { getRepositories } from '@/lib/repositories/factory'

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}))

jest.mock('@/lib/plugins/provider-registry', () => ({
  getProviderModelCatalog: jest.fn(),
  hasModelCatalog: jest.fn(),
  getModelPricing: jest.fn(),
}))

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

const mockCatalog = jest.mocked(getProviderModelCatalog)
const mockHasCatalog = jest.mocked(hasModelCatalog)

describe('pricing from a provider model catalog', () => {
  let now = 1_800_000_000_000

  beforeEach(() => {
    jest.clearAllMocks()
    // Each test starts past the previous test's cache lifetime.
    now += 48 * 60 * 60 * 1000
    jest.spyOn(Date, 'now').mockImplementation(() => now)
    mockHasCatalog.mockImplementation(provider => provider === 'NANOGPT')
    jest.mocked(getRepositories).mockReturnValue({
      connections: {
        findAll: jest.fn().mockResolvedValue([
          { id: 'p0', provider: 'NANOGPT', apiKeyId: null },
          { id: 'p1', provider: 'NANOGPT', apiKeyId: 'key-1', baseUrl: null },
        ]),
        findApiKeyByIdAndUserId: jest.fn().mockResolvedValue({ key_value: 'ngpt-key' }),
      },
    } as never)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('prices a model from the catalog entry and skips entries without a price', async () => {
    mockCatalog.mockResolvedValue([
      {
        id: 'vendor/priced',
        name: 'Priced',
        contextWindow: 200000,
        maxOutputTokens: 8000,
        supportsTools: true,
        pricing: { input: 1.5, output: 6 },
      },
      { id: 'vendor/unpriced', name: 'Unpriced' },
    ] as never)

    const priced = await getModelPricing('NANOGPT' as never, 'vendor/priced', 'user-1')
    expect(mockCatalog).toHaveBeenCalledWith('NANOGPT', 'ngpt-key', undefined)
    expect(priced).toMatchObject({
      modelId: 'vendor/priced',
      provider: 'NANOGPT',
      promptCostPer1M: 1.5,
      completionCostPer1M: 6,
      contextLength: 200000,
      maxCompletionTokens: 8000,
      supportsTools: true,
    })

    await expect(getModelPricing('NANOGPT' as never, 'vendor/unpriced', 'user-1')).resolves.toBeNull()
    // The second lookup is served from the cache.
    expect(mockCatalog).toHaveBeenCalledTimes(1)
  })

  it('retries a failed catalog read after five minutes, not a day', async () => {
    mockCatalog.mockRejectedValueOnce(new Error('NanoGPT is down'))
    await expect(getModelPricing('NANOGPT' as never, 'vendor/priced', 'user-1')).resolves.toBeNull()

    mockCatalog.mockResolvedValue([
      { id: 'vendor/priced', name: 'Priced', pricing: { input: 1, output: 2 } },
    ] as never)

    now += 60 * 1000
    await expect(getModelPricing('NANOGPT' as never, 'vendor/priced', 'user-1')).resolves.toBeNull()
    expect(mockCatalog).toHaveBeenCalledTimes(1)

    now += 5 * 60 * 1000
    const priced = await getModelPricing('NANOGPT' as never, 'vendor/priced', 'user-1')
    expect(priced?.promptCostPer1M).toBe(1)
    expect(mockCatalog).toHaveBeenCalledTimes(2)
  })

  it('does not read a catalog when no profile carries a key', async () => {
    jest.mocked(getRepositories).mockReturnValue({
      connections: {
        findAll: jest.fn().mockResolvedValue([{ id: 'p0', provider: 'NANOGPT', apiKeyId: null }]),
        findApiKeyByIdAndUserId: jest.fn(),
      },
    } as never)

    await expect(getModelPricing('NANOGPT' as never, 'vendor/priced', 'user-1')).resolves.toBeNull()
    expect(mockCatalog).not.toHaveBeenCalled()
  })
})
