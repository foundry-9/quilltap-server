/**
 * `isWebSearchConfigured(userId)` — whether a web search would have a backend
 * to run on. A registered provider that needs an API key and has none is not
 * configured: offering `search_web` then only buys a failure on every call.
 */

import {
  executeWebSearchTool,
  formatWebSearchResults,
  isWebSearchConfigured,
  listWebSearchProviders,
} from '@/lib/tools/handlers/web-search-handler'

jest.mock('@/lib/plugins/loader', () => ({
  PLUGIN_CHOICES_RETRY_MS: 5_000,
  isPluginSystemInitialized: jest.fn(() => true),
  initializePlugins: jest.fn(),
}))
jest.mock('@/lib/plugins/search-provider-registry', () => ({
  // No owning plugin: these providers declare no base URL (#579 is in web-search-base-url.test.ts)
  searchProviderRegistry: { getAllProviders: jest.fn(), getProvider: jest.fn(), getOwningPluginName: jest.fn(() => null) },
}))
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))
jest.mock('@/lib/instance-settings', () => ({
  getWebSearchSettings: jest.fn(async () => ({ providerName: null })),
}))

import { searchProviderRegistry } from '@/lib/plugins/search-provider-registry'
import { initializePlugins, isPluginSystemInitialized } from '@/lib/plugins/loader'
import { getRepositories } from '@/lib/repositories/factory'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { failedRead } from '../../../../helpers/failed-read'
import { plainRepositoryMocks } from '../../../../helpers/plain-repository-mocks'
import { getWebSearchSettings } from '@/lib/instance-settings'

const provider = (requiresApiKey: boolean, providerName = 'SERPER') =>
  ({
    metadata: { providerName, displayName: `${providerName} Search` },
    config: { requiresApiKey },
    executeSearch: jest.fn(async (query: string) => ({ success: true, results: [], totalFound: 0, query })),
  }) as never

const registered = (...providers: never[]) => {
  jest.mocked(searchProviderRegistry.getAllProviders).mockReturnValue(providers)
  jest.mocked(searchProviderRegistry.getProvider).mockImplementation(
    (name: string) =>
      (providers as Array<{ metadata: { providerName: string } }>).find((p) => p.metadata.providerName === name) as never ?? null,
  )
}

const getApiKeys = jest.fn()
const withKeys = (keys: Array<{ provider: string; isActive: boolean; key_value: string }>) => {
  getApiKeys.mockImplementation(async () => keys)
  jest.mocked(getRepositories).mockReturnValue({
    connections: { getApiKeys },
  } as never)
}

const originalEnv = process.env

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(isPluginSystemInitialized).mockReturnValue(true)
  jest.mocked(getWebSearchSettings).mockResolvedValue({ providerName: null })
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
    expect(getApiKeys).toHaveBeenCalledWith()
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
    expect(getRepositories).not.toHaveBeenCalled()
  })

  it('reads as not configured when the key lookup fails', async () => {
    registered(provider(true))
    jest.mocked(getRepositories).mockImplementation(() => {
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

// ---------------------------------------------------------------------------
// Choosing the provider: chat, then project, then global, then automatic (#433)
// ---------------------------------------------------------------------------

type MockProvider = { metadata: { providerName: string; displayName: string }; executeSearch: jest.Mock; formatResults?: jest.Mock }

const search = (p: unknown) => (p as MockProvider).executeSearch

/** Keys for every named provider, plus the chat and project rows the resolver reads. */
const withScope = (opts: {
  keys: string[]
  chat?: { webSearchProviderName?: string | null; projectId?: string | null } | null
  project?: { webSearchProviderName?: string | null } | null
}) => {
  const chats = { findById: jest.fn(async () => opts.chat ?? null) }
  const projects = { findById: jest.fn(async () => opts.project ?? null) }
  jest.mocked(getRepositories).mockReturnValue(plainRepositoryMocks({}, {
    connections: {
      getApiKeys: jest.fn(async () => opts.keys.map((provider) => ({ provider, isActive: true, key_value: `${provider}-key` }))),
    },
    chats,
    projects,
  }) as never)
  return { chats, projects }
}

const globalChoice = (providerName: string | null) =>
  jest.mocked(getWebSearchSettings).mockResolvedValue({ providerName })

it('does not ask for an API key when the stored ones could not be read', async () => {
  registered(provider(true))
  withKeys([])
  const search = () => executeWebSearchTool({ query: 'quills' }, { userId: 'user-1' })
  expect((await search()).error).toContain('No API key configured')

  getApiKeys.mockImplementation(() => failedRead([]))
  // As the finder behaves once it throws (S1.P27).
  const { success, error } = await withStrictRepositoryFailures(search)
  expect(success).toBe(false)
  expect(error).toContain('could not be read')
  expect(error).not.toContain('No API key configured')
})

describe('executeWebSearchTool provider selection', () => {
  it('uses the global choice over the first registered provider', async () => {
    const brave = provider(true, 'BRAVE')
    const serper = provider(true, 'SERPER')
    registered(brave, serper)
    withScope({ keys: ['BRAVE', 'SERPER'] })
    globalChoice('SERPER')

    const result = await executeWebSearchTool({ query: 'quills' }, { userId: 'user-1' })

    expect(result.success).toBe(true)
    expect(result.providerName).toBe('SERPER')
    expect(search(serper)).toHaveBeenCalledWith('quills', 5, 'SERPER-key', undefined)
    expect(search(brave)).not.toHaveBeenCalled()
  })

  it('lets the project choice beat the global one', async () => {
    const brave = provider(true, 'BRAVE')
    const serper = provider(true, 'SERPER')
    registered(brave, serper)
    const { projects } = withScope({ keys: ['BRAVE', 'SERPER'], project: { webSearchProviderName: 'BRAVE' } })
    globalChoice('SERPER')

    const result = await executeWebSearchTool({ query: 'quills' }, { userId: 'user-1', projectId: 'project-1' })

    expect(result.providerName).toBe('BRAVE')
    expect(projects.findById).toHaveBeenCalledWith('project-1')
    expect(search(serper)).not.toHaveBeenCalled()
  })

  it('lets the chat choice beat the project and global ones', async () => {
    const brave = provider(true, 'BRAVE')
    const serper = provider(true, 'SERPER')
    const tavily = provider(false, 'TAVILY')
    registered(brave, serper, tavily)
    withScope({
      keys: ['BRAVE', 'SERPER'],
      chat: { webSearchProviderName: 'TAVILY', projectId: 'project-1' },
      project: { webSearchProviderName: 'BRAVE' },
    })
    globalChoice('SERPER')

    const result = await executeWebSearchTool({ query: 'quills' }, { userId: 'user-1', chatId: 'chat-1', projectId: 'project-1' })

    expect(result.providerName).toBe('TAVILY')
    expect(search(tavily)).toHaveBeenCalledWith('quills', 5, '', undefined)
    expect(search(brave)).not.toHaveBeenCalled()
    expect(search(serper)).not.toHaveBeenCalled()
  })

  it("reads the chat's own project when no project is passed", async () => {
    const brave = provider(true, 'BRAVE')
    const serper = provider(true, 'SERPER')
    registered(brave, serper)
    const { projects } = withScope({
      keys: ['BRAVE', 'SERPER'],
      chat: { webSearchProviderName: null, projectId: 'project-9' },
      project: { webSearchProviderName: 'SERPER' },
    })

    const result = await executeWebSearchTool({ query: 'quills' }, { userId: 'user-1', chatId: 'chat-1' })

    expect(projects.findById).toHaveBeenCalledWith('project-9')
    expect(result.providerName).toBe('SERPER')
  })

  it('passes over a chosen provider with no key, to the next level', async () => {
    const brave = provider(true, 'BRAVE')
    const serper = provider(true, 'SERPER')
    registered(brave, serper)
    withScope({ keys: ['SERPER'], chat: { webSearchProviderName: 'BRAVE' } })
    globalChoice('SERPER')

    const result = await executeWebSearchTool({ query: 'quills' }, { userId: 'user-1', chatId: 'chat-1' })

    expect(result.providerName).toBe('SERPER')
    expect(search(brave)).not.toHaveBeenCalled()
  })

  it('passes over a chosen provider that is no longer installed', async () => {
    const brave = provider(true, 'BRAVE')
    registered(brave)
    withScope({ keys: ['BRAVE'] })
    globalChoice('SERPER')

    const result = await executeWebSearchTool({ query: 'quills' }, { userId: 'user-1' })

    expect(result.success).toBe(true)
    expect(result.providerName).toBe('BRAVE')
  })

  it('falls through to the next provider when the chosen one reports a failure', async () => {
    const brave = provider(true, 'BRAVE')
    const serper = provider(true, 'SERPER')
    registered(brave, serper)
    withScope({ keys: ['BRAVE', 'SERPER'] })
    globalChoice('SERPER')
    search(serper).mockResolvedValueOnce({ success: false, error: 'Invalid API key', results: [], totalFound: 0, query: 'quills' })

    const result = await executeWebSearchTool({ query: 'quills' }, { userId: 'user-1' })

    expect(result.success).toBe(true)
    expect(result.providerName).toBe('BRAVE')
    expect(search(serper)).toHaveBeenCalled()
    expect(search(brave)).toHaveBeenCalled()
  })

  it('falls through when the chosen provider throws', async () => {
    const brave = provider(true, 'BRAVE')
    const serper = provider(true, 'SERPER')
    registered(brave, serper)
    withScope({ keys: ['BRAVE', 'SERPER'], project: { webSearchProviderName: 'BRAVE' } })
    search(brave).mockRejectedValueOnce(new Error('connection reset'))

    const result = await executeWebSearchTool({ query: 'quills' }, { userId: 'user-1', projectId: 'project-1' })

    expect(result.success).toBe(true)
    expect(result.providerName).toBe('SERPER')
  })

  it('names every provider tried when all of them fail', async () => {
    const brave = provider(true, 'BRAVE')
    const serper = provider(true, 'SERPER')
    registered(brave, serper)
    withScope({ keys: ['BRAVE', 'SERPER'] })
    search(brave).mockRejectedValueOnce(new Error('connection reset'))
    search(serper).mockResolvedValueOnce({ success: false, error: 'rate limited', results: [], totalFound: 0, query: 'quills' })

    const result = await executeWebSearchTool({ query: 'quills' }, { userId: 'user-1' })

    expect(result.success).toBe(false)
    expect(result.error).toContain('BRAVE Search (connection reset)')
    expect(result.error).toContain('SERPER Search (rate limited)')
  })

  it('keeps the provider\'s own error when only one provider could run', async () => {
    const serper = provider(true, 'SERPER')
    registered(serper)
    withScope({ keys: ['SERPER'] })
    search(serper).mockResolvedValueOnce({ success: false, error: 'rate limited', results: [], totalFound: 0, query: 'quills' })

    const result = await executeWebSearchTool({ query: 'quills' }, { userId: 'user-1' })

    expect(result.error).toBe('rate limited')
  })

  it('ignores a selection that cannot be read and searches on the automatic rule', async () => {
    const brave = provider(true, 'BRAVE')
    registered(brave)
    const { chats } = withScope({ keys: ['BRAVE'] })
    chats.findById.mockRejectedValueOnce(new Error('database closed'))
    jest.mocked(getWebSearchSettings).mockRejectedValueOnce(new Error('database closed'))

    const result = await executeWebSearchTool({ query: 'quills' }, { userId: 'user-1', chatId: 'chat-1' })

    expect(result.success).toBe(true)
    expect(result.providerName).toBe('BRAVE')
  })
})

describe('isWebSearchConfigured with a selection', () => {
  it('is true when the chosen provider has no key but another can run', async () => {
    registered(provider(true, 'BRAVE'), provider(true, 'SERPER'))
    withScope({ keys: ['BRAVE'] })
    globalChoice('SERPER')
    await expect(isWebSearchConfigured('user-1')).resolves.toBe(true)
  })

  it('is false when the chosen provider and every other lack a key', async () => {
    registered(provider(true, 'BRAVE'), provider(true, 'SERPER'))
    withScope({ keys: [] })
    globalChoice('SERPER')
    await expect(isWebSearchConfigured('user-1')).resolves.toBe(false)
  })
})

describe('formatWebSearchResults', () => {
  const results = [{ title: 'Quill', url: 'https://example.com', snippet: 'A pen.' }]

  it('formats with the provider that ran the search', () => {
    const brave = provider(true, 'BRAVE') as unknown as MockProvider
    const serper = provider(true, 'SERPER') as unknown as MockProvider
    brave.formatResults = jest.fn(() => 'brave formatted')
    serper.formatResults = jest.fn(() => 'serper formatted')
    registered(brave as never, serper as never)

    expect(formatWebSearchResults(results, 'SERPER')).toBe('serper formatted')
    expect(brave.formatResults).not.toHaveBeenCalled()
  })

  it('uses the built-in formatter when no provider is named', () => {
    const brave = provider(true, 'BRAVE') as unknown as MockProvider
    brave.formatResults = jest.fn(() => 'brave formatted')
    registered(brave as never)

    expect(formatWebSearchResults(results)).toContain('Found 1 search results')
    expect(brave.formatResults).not.toHaveBeenCalled()
  })
})

describe('resolveSearchProvider ensures plugins are loaded (#1464)', () => {
  it('calls initializePlugins once before searchProviderRegistry.getAllProviders when uninitialized', async () => {
    const order: string[] = []
    jest.mocked(isPluginSystemInitialized).mockReturnValue(false)
    jest.mocked(initializePlugins).mockImplementationOnce(async () => {
      order.push('initializePlugins')
      return { kind: 'loaded', stats: { total: 1, enabled: 1, disabled: 0, errors: 0 }, warnings: [], errors: [], unreadFolders: [] }
    })
    jest.mocked(searchProviderRegistry.getAllProviders).mockImplementationOnce(() => {
      order.push('getAllProviders')
      return []
    })

    await executeWebSearchTool({ query: 'quilltap' }, { userId: 'user-1' })

    expect(initializePlugins).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['initializePlugins', 'getAllProviders'])
  })

  it('listWebSearchProviders calls initializePlugins once before searchProviderRegistry.getAllProviders when uninitialized (#1470)', async () => {
    const order: string[] = []
    jest.mocked(isPluginSystemInitialized).mockReturnValue(false)
    jest.mocked(initializePlugins).mockImplementationOnce(async () => {
      order.push('initializePlugins')
      return { kind: 'loaded', stats: { total: 1, enabled: 1, disabled: 0, errors: 0 }, warnings: [], errors: [], unreadFolders: [] }
    })
    jest.mocked(searchProviderRegistry.getAllProviders).mockImplementationOnce(() => {
      order.push('getAllProviders')
      return []
    })

    await listWebSearchProviders()

    expect(initializePlugins).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['initializePlugins', 'getAllProviders'])
  })
})
