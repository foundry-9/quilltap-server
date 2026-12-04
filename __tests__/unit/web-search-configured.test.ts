/**
 * @jest-environment node
 *
 * `isWebSearchConfigured(userId)` — whether a web search would have a backend
 * to run on. A registered provider that needs an API key and has none is not
 * configured: offering `search_web` then only buys a failure on every call.
 */

import { executeWebSearchTool, isWebSearchConfigured } from '@/lib/tools/handlers/web-search-handler'

jest.mock('@/lib/plugins/search-provider-registry', () => ({
  searchProviderRegistry: { getAllProviders: jest.fn() },
}))
jest.mock('@/lib/repositories/user-scoped', () => ({
  getUserRepositories: jest.fn(),
}))

import { searchProviderRegistry } from '@/lib/plugins/search-provider-registry'
import { getUserRepositories } from '@/lib/repositories/user-scoped'

const provider = (requiresApiKey: boolean, providerName = 'SERPER') =>
  ({
    metadata: { providerName, displayName: `${providerName} Search` },
    config: { requiresApiKey },
    executeSearch: jest.fn(async (query: string) => ({ success: true, results: [], totalFound: 0, query })),
  }) as never

const registered = (...providers: never[]) =>
  jest.mocked(searchProviderRegistry.getAllProviders).mockReturnValue(providers)

const withKeys = (keys: Array<{ provider: string; isActive: boolean; key_value: string }>) =>
  jest.mocked(getUserRepositories).mockReturnValue({
    connections: { getAllApiKeys: jest.fn(async () => keys) },
  } as never)

const originalEnv = process.env

beforeEach(() => {
  jest.clearAllMocks()
  process.env = { ...originalEnv }
  delete process.env.SERPER_API_KEY
})

afterAll(() => {
  process.env = originalEnv
})

describe('isWebSearchConfigured', () => {
  it('is true for a provider that needs a key and has an active one', async () => {
    registered(provider(true))
    withKeys([{ provider: 'SERPER', isActive: true, key_value: 'k' }])
    await expect(isWebSearchConfigured('user-1')).resolves.toBe(true)
    expect(getUserRepositories).toHaveBeenCalledWith('user-1')
  })

  it('is false for a registered provider with no key, an inactive key, or another provider\'s key', async () => {
    registered(provider(true))
    withKeys([])
    await expect(isWebSearchConfigured('user-1')).resolves.toBe(false)
    withKeys([{ provider: 'SERPER', isActive: false, key_value: 'k' }])
    await expect(isWebSearchConfigured('user-1')).resolves.toBe(false)
    withKeys([{ provider: 'OPENAI', isActive: true, key_value: 'k' }])
    await expect(isWebSearchConfigured('user-1')).resolves.toBe(false)
  })

  it('does not let the legacy env var stand in for a registered provider\'s missing key', async () => {
    // The tool itself never falls back to the env var once a provider is registered.
    process.env.SERPER_API_KEY = 'legacy'
    registered(provider(true))
    withKeys([])
    await expect(isWebSearchConfigured('user-1')).resolves.toBe(false)
  })

  it('is true for a provider that needs no key, without reading any', async () => {
    registered(provider(false))
    await expect(isWebSearchConfigured('user-1')).resolves.toBe(true)
    expect(getUserRepositories).not.toHaveBeenCalled()
  })

  it('reads as not configured when the key lookup fails', async () => {
    registered(provider(true))
    jest.mocked(getUserRepositories).mockImplementation(() => {
      throw new Error('database closed')
    })
    await expect(isWebSearchConfigured('user-1')).resolves.toBe(false)
  })

  it('with no provider registered, follows the legacy env var', async () => {
    registered()
    await expect(isWebSearchConfigured('user-1')).resolves.toBe(false)
    process.env.SERPER_API_KEY = 'legacy'
    await expect(isWebSearchConfigured('user-1')).resolves.toBe(true)
  })

  it('is true when a later-registered provider is the one with a key', async () => {
    registered(provider(true, 'BRAVE'), provider(true, 'SERPER'))
    withKeys([{ provider: 'SERPER', isActive: true, key_value: 'k' }])
    await expect(isWebSearchConfigured('user-1')).resolves.toBe(true)
  })

  it('is false when several providers are registered and none has a key', async () => {
    registered(provider(true, 'BRAVE'), provider(true, 'SERPER'))
    withKeys([])
    await expect(isWebSearchConfigured('user-1')).resolves.toBe(false)
  })
})

describe('executeWebSearchTool provider choice', () => {
  it('searches with the provider that has a key, not the first one registered', async () => {
    const brave = provider(true, 'BRAVE')
    const serper = provider(true, 'SERPER')
    registered(brave, serper)
    withKeys([{ provider: 'SERPER', isActive: true, key_value: 'serper-key' }])

    const result = await executeWebSearchTool({ query: 'quills' }, { userId: 'user-1' })

    expect(result.success).toBe(true)
    expect((serper as { executeSearch: jest.Mock }).executeSearch).toHaveBeenCalledWith('quills', 5, 'serper-key', undefined)
    expect((brave as { executeSearch: jest.Mock }).executeSearch).not.toHaveBeenCalled()
  })

  it('prefers the first registered provider when several have keys', async () => {
    const brave = provider(true, 'BRAVE')
    const serper = provider(true, 'SERPER')
    registered(brave, serper)
    withKeys([
      { provider: 'SERPER', isActive: true, key_value: 'serper-key' },
      { provider: 'BRAVE', isActive: true, key_value: 'brave-key' },
    ])

    await executeWebSearchTool({ query: 'quills' }, { userId: 'user-1' })

    expect((brave as { executeSearch: jest.Mock }).executeSearch).toHaveBeenCalledWith('quills', 5, 'brave-key', undefined)
    expect((serper as { executeSearch: jest.Mock }).executeSearch).not.toHaveBeenCalled()
  })

  it('names every registered provider when none has a key', async () => {
    registered(provider(true, 'BRAVE'), provider(true, 'SERPER'))
    withKeys([])

    const result = await executeWebSearchTool({ query: 'quills' }, { userId: 'user-1' })

    expect(result.success).toBe(false)
    expect(result.error).toContain('BRAVE Search, SERPER Search')
  })

  it('names the one provider when it is the only one and has no key', async () => {
    registered(provider(true))
    withKeys([])

    const result = await executeWebSearchTool({ query: 'quills' }, { userId: 'user-1' })

    expect(result.error).toBe('No API key configured for SERPER Search. Please add your API key in Settings > API Keys.')
  })
})
