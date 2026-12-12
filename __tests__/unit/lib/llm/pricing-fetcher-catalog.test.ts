/**
 * @jest-environment node
 *
 * lib/llm/pricing-fetcher.ts — prices read from a provider plugin's live
 * model catalog (NanoGPT's states them; a local provider's are free), through
 * the cached reader in lib/llm/model-catalog.ts.
 */

import { getModelPricing } from '@/lib/llm/pricing-fetcher'
import { getProviderModelCatalog, hasModelCatalog } from '@/lib/plugins/provider-registry'
import { getRepositories } from '@/lib/repositories/factory'
import { clearModelCatalogCache } from '@/lib/llm/model-catalog'
import { scanBundledLocalProviders } from '../../../helpers/bundled-local-providers'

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

// Which providers run locally is read from the scanned plugin manifests;
// this file scans none, so it is told what the bundled ones declare.
beforeAll(() => {
  scanBundledLocalProviders()
})

describe('pricing from a provider model catalog', () => {
  let now = 1_800_000_000_000

  beforeEach(() => {
    jest.clearAllMocks()
    clearModelCatalogCache()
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
        findApiKeyById: jest.fn().mockResolvedValue({ key_value: 'ngpt-key' }),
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

    const priced = await getModelPricing('NANOGPT' as never, 'vendor/priced')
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

    await expect(getModelPricing('NANOGPT' as never, 'vendor/unpriced')).resolves.toBeNull()
    // The second lookup is served from the cache.
    expect(mockCatalog).toHaveBeenCalledTimes(1)
  })

  it('retries a failed catalog read after five minutes, not a day', async () => {
    mockCatalog.mockRejectedValueOnce(new Error('NanoGPT is down'))
    await expect(getModelPricing('NANOGPT' as never, 'vendor/priced')).resolves.toBeNull()

    mockCatalog.mockResolvedValue([
      { id: 'vendor/priced', name: 'Priced', pricing: { input: 1, output: 2 } },
    ] as never)

    now += 60 * 1000
    await expect(getModelPricing('NANOGPT' as never, 'vendor/priced')).resolves.toBeNull()
    expect(mockCatalog).toHaveBeenCalledTimes(1)

    now += 5 * 60 * 1000
    const priced = await getModelPricing('NANOGPT' as never, 'vendor/priced')
    expect(priced?.promptCostPer1M).toBe(1)
    expect(mockCatalog).toHaveBeenCalledTimes(2)
  })

  it('does not read a catalog when no profile carries a key', async () => {
    jest.mocked(getRepositories).mockReturnValue({
      connections: {
        findAll: jest.fn().mockResolvedValue([{ id: 'p0', provider: 'NANOGPT', apiKeyId: null }]),
        findApiKeyById: jest.fn(),
      },
    } as never)

    await expect(getModelPricing('NANOGPT' as never, 'vendor/priced')).resolves.toBeNull()
    expect(mockCatalog).not.toHaveBeenCalled()
  })

  it('prices a local provider from its catalog at zero, with the plugin default base URL', async () => {
    mockHasCatalog.mockImplementation(provider => provider === 'OLLAMA')
    jest.mocked(getRepositories).mockReturnValue({
      connections: {
        findAll: jest.fn().mockResolvedValue([{ id: 'p0', provider: 'OLLAMA', apiKeyId: null, baseUrl: null }]),
        findApiKeyById: jest.fn(),
      },
    } as never)
    mockCatalog.mockResolvedValue([
      { id: 'qwen3:8b', name: 'qwen3:8b', contextWindow: 40960, supportsTools: true, supportsImages: false },
    ] as never)

    const priced = await getModelPricing('OLLAMA' as never, 'qwen3:8b')
    expect(mockCatalog).toHaveBeenCalledWith('OLLAMA', '', undefined)
    expect(priced).toMatchObject({
      provider: 'OLLAMA',
      promptCostPer1M: 0,
      completionCostPer1M: 0,
      contextLength: 40960,
      supportsTools: true,
      supportsVision: false,
    })
  })

  it('retries only the provider whose catalog failed; the others keep their prices', async () => {
    mockHasCatalog.mockImplementation(provider => provider === 'NANOGPT' || provider === 'OLLAMA')
    jest.mocked(getRepositories).mockReturnValue({
      connections: {
        findAll: jest.fn().mockResolvedValue([
          { id: 'p1', provider: 'NANOGPT', apiKeyId: 'key-1', baseUrl: null },
          { id: 'p2', provider: 'OLLAMA', apiKeyId: null, baseUrl: 'http://localhost:11434' },
        ]),
        findApiKeyById: jest.fn().mockResolvedValue({ key_value: 'ngpt-key' }),
      },
    } as never)
    const nanoCalls = () => mockCatalog.mock.calls.filter(([provider]) => provider === 'NANOGPT').length
    mockCatalog.mockImplementation(async (provider: string) => {
      if (provider === 'OLLAMA') throw new Error('Ollama is not running')
      return [{ id: 'vendor/priced', name: 'Priced', pricing: { input: 1, output: 2 } }] as never
    })

    expect((await getModelPricing('NANOGPT' as never, 'vendor/priced'))?.promptCostPer1M).toBe(1)
    expect(nanoCalls()).toBe(1)

    // Past the retry delay: Ollama is asked again, NanoGPT is not.
    now += 6 * 60 * 1000
    mockCatalog.mockImplementation(async (provider: string) => {
      if (provider === 'OLLAMA') return [{ id: 'qwen3:8b', name: 'qwen3:8b' }] as never
      return [{ id: 'vendor/priced', name: 'Priced', pricing: { input: 9, output: 9 } }] as never
    })
    const local = await getModelPricing('OLLAMA' as never, 'qwen3:8b')
    expect(local?.promptCostPer1M).toBe(0)
    expect((await getModelPricing('NANOGPT' as never, 'vendor/priced'))?.promptCostPer1M).toBe(1)
    expect(nanoCalls()).toBe(1)
  })
})
