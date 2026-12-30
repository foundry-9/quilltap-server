/**
 * #607: testing a search provider's key reaches the address its searches
 * reach. `POST /api/v1/api-keys/[id]?action=test` resolves a search
 * provider's base URL through `resolveSearchBaseUrl` (`lib/plugins/
 * search-base-url.ts`), the door the search itself uses (#579), and ignores a
 * `baseUrl` in the request body for a search provider: no setting holds a
 * search base URL, so the plugin's declared default is the only one.
 *
 * The route, the search handler and the door are the real ones; the
 * registries are stand-ins that hold one keyed search provider and hand the
 * key test to its `validateApiKey` as the real registry does.
 */

import { describe, it, expect, beforeEach } from '@jest/globals'

jest.mock('@/lib/plugins/loader', () => ({
  PLUGIN_CHOICES_RETRY_MS: 5_000,
  isPluginSystemInitialized: jest.fn(() => true),
  initializePlugins: jest.fn(),
}))
jest.mock('@/lib/plugins/search-provider-registry', () => ({
  searchProviderRegistry: {
    getAllProviders: jest.fn(),
    getProvider: jest.fn(),
    getOwningPluginName: jest.fn(),
    hasProvider: jest.fn(),
    validateApiKey: jest.fn(),
  },
}))
jest.mock('@/lib/plugins/provider-registry', () => ({
  providerRegistry: { hasProvider: jest.fn(() => false), validateApiKey: jest.fn() },
}))
jest.mock('@/lib/plugins/registry', () => ({
  pluginRegistry: { get: jest.fn() },
}))
jest.mock('@/lib/host-rewrite', () => ({
  rewriteLocalhostUrl: jest.fn((url: string) => url),
}))
jest.mock('@/lib/instance-settings', () => ({
  getWebSearchSettings: jest.fn(async () => ({ providerName: null })),
}))
jest.mock('@/lib/background-jobs/embedding-key-hold', () => ({
  releaseEmbeddingJobsAwaitingKey: jest.fn(async () => 0),
}))

import { POST } from '../../../../../../server/routes/v1/api-keys/[id]/route'
import { executeWebSearchTool } from '../../../../../../lib/tools/handlers/web-search-handler'
import { searchProviderRegistry } from '../../../../../../lib/plugins/search-provider-registry'
import { initializePlugins, isPluginSystemInitialized } from '@/lib/plugins/loader'
import { providerRegistry } from '../../../../../../lib/plugins/provider-registry'
import { pluginRegistry } from '../../../../../../lib/plugins/registry'
import { rewriteLocalhostUrl } from '../../../../../../lib/host-rewrite'
import { getWebSearchSettings } from '../../../../../../lib/instance-settings'
import { getServerSession } from '../../../../../../lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '../../../../../../lib/repositories/factory'
import { createMockRepositoryContainer, setupAuthMocks } from '../../../../lib/fixtures/mock-repositories'

const mockRepos = createMockRepositoryContainer() as any

const KEY_ROW = {
  id: 'key-1',
  provider: 'LIGHTHOUSE',
  label: 'Lighthouse',
  key_value: 'lh-invented-key',
  isActive: true,
  createdAt: '2026-12-12T00:00:00.000Z',
  updatedAt: '2026-12-12T00:00:00.000Z',
}

type ExecuteSearch = (query: string, maxResults: number, apiKey: string, baseUrl?: string) => Promise<unknown>
type ValidateApiKey = (apiKey: string, baseUrl?: string) => Promise<boolean>

/** A keyed search provider, owned by `qtap-plugin-lighthouse`, whose manifest and config may declare defaults. */
function registerProvider(options: { manifestDefault?: string; configDefault?: string }) {
  const executeSearch = jest.fn<ReturnType<ExecuteSearch>, Parameters<ExecuteSearch>>(
    async (query) => ({ success: true, results: [], totalFound: 0, query }),
  )
  const validateApiKey = jest.fn<ReturnType<ValidateApiKey>, Parameters<ValidateApiKey>>(async () => true)
  const provider = {
    metadata: { providerName: 'LIGHTHOUSE', displayName: 'Lighthouse Search', description: 'x', abbreviation: 'LH' },
    config: {
      requiresApiKey: true,
      requiresBaseUrl: false,
      ...(options.configDefault ? { baseUrlDefault: options.configDefault } : {}),
    },
    executeSearch,
    validateApiKey,
    formatResults: () => '',
  }
  jest.mocked(searchProviderRegistry.getAllProviders).mockReturnValue([provider] as never)
  jest.mocked(searchProviderRegistry.getProvider).mockImplementation(
    (name: string) => (name === 'LIGHTHOUSE' ? provider : null) as never,
  )
  jest.mocked(searchProviderRegistry.hasProvider).mockImplementation((name: string) => name === 'LIGHTHOUSE')
  jest
    .mocked(searchProviderRegistry.getOwningPluginName)
    .mockImplementation((name: string) => (name === 'LIGHTHOUSE' ? 'qtap-plugin-lighthouse' : null))
  // As the real registry: the plugin's own check, at the URL it was handed.
  jest
    .mocked(searchProviderRegistry.validateApiKey)
    .mockImplementation(async (_name: string, apiKey: string, baseUrl?: string) => provider.validateApiKey(apiKey, baseUrl))
  jest.mocked(pluginRegistry.get).mockImplementation(
    (name: string) =>
      (name === 'qtap-plugin-lighthouse'
        ? {
            manifest: {
              name,
              searchProviderConfig: {
                providerName: 'LIGHTHOUSE',
                requiresBaseUrl: false,
                ...(options.manifestDefault ? { baseUrlDefault: options.manifestDefault } : {}),
              },
            },
          }
        : null) as never,
  )
  return { executeSearch, validateApiKey }
}

function testKey(body?: unknown) {
  const url = 'http://localhost/api/v1/api-keys/key-1?action=test'
  const req = {
    url,
    method: 'POST',
    headers: new Headers(),
    json: async () => {
      if (body === undefined) throw new SyntaxError('Unexpected end of JSON input')
      return body
    },
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  } as any
  return (POST as any)(req, { params: Promise.resolve({ id: 'key-1' }) })
}

const search = () => executeWebSearchTool({ query: 'tide tables' }, { userId: 'user-1' })

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getRepositories).mockReturnValue(mockRepos)
  jest.mocked(getRepositoriesSafe).mockResolvedValue(mockRepos)
  setupAuthMocks(getServerSession as unknown as Parameters<typeof setupAuthMocks>[0], mockRepos)
  mockRepos.connections.findApiKeyById = jest.fn(async (id: string) => (id === 'key-1' ? { ...KEY_ROW } : null))
  mockRepos.connections.recordApiKeyUsage = jest.fn(async () => undefined)
  mockRepos.connections.getApiKeys = jest.fn(async () => [{ ...KEY_ROW }])
  jest.mocked(providerRegistry.hasProvider).mockReturnValue(false)
  jest.mocked(getWebSearchSettings).mockResolvedValue({ providerName: null })
  jest.mocked(rewriteLocalhostUrl).mockImplementation((url: string) => url)
})

describe('#607: a search key test uses the base URL its searches use', () => {
  it('the key test and the search both get the manifest default', async () => {
    const { executeSearch, validateApiKey } = registerProvider({ manifestDefault: 'https://search.lighthouse.test' })

    const res = await testKey()
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ valid: true, provider: 'LIGHTHOUSE' })
    expect(validateApiKey).toHaveBeenCalledWith('lh-invented-key', 'https://search.lighthouse.test')

    const result = await search()
    expect(result.success).toBe(true)
    expect(executeSearch).toHaveBeenCalledWith('tide tables', 5, 'lh-invented-key', 'https://search.lighthouse.test')
  })

  it('the key test and the search both get the plugin config default when the manifest declares none', async () => {
    const { executeSearch, validateApiKey } = registerProvider({ configDefault: 'https://other.lighthouse.test' })
    await testKey()
    await search()
    expect(validateApiKey.mock.calls[0][1]).toBe('https://other.lighthouse.test')
    expect(executeSearch.mock.calls[0][3]).toBe('https://other.lighthouse.test')
  })

  it('a baseUrl in the request body is ignored for a search provider', async () => {
    const { validateApiKey } = registerProvider({ manifestDefault: 'https://search.lighthouse.test' })
    await testKey({ baseUrl: 'https://elsewhere.invalid' })
    expect(validateApiKey).toHaveBeenCalledWith('lh-invented-key', 'https://search.lighthouse.test')
  })

  it('a provider that declares no base URL is tested with none, whatever the body says', async () => {
    const { executeSearch, validateApiKey } = registerProvider({})
    await testKey({ baseUrl: 'https://elsewhere.invalid' })
    await search()
    expect(validateApiKey.mock.calls[0][1]).toBeUndefined()
    expect(executeSearch.mock.calls[0][3]).toBeUndefined()
  })

  it('both go through the same localhost rewrite', async () => {
    jest.mocked(rewriteLocalhostUrl).mockImplementation((url: string) => url.replace('localhost', 'host.docker.internal'))
    const { executeSearch, validateApiKey } = registerProvider({ manifestDefault: 'http://localhost:8888' })
    await testKey()
    await search()
    expect(validateApiKey.mock.calls[0][1]).toBe('http://host.docker.internal:8888')
    expect(executeSearch.mock.calls[0][3]).toBe('http://host.docker.internal:8888')
  })

  it('a chat provider key test still passes the body baseUrl on', async () => {
    jest.mocked(providerRegistry.hasProvider).mockReturnValue(true)
    jest.mocked(providerRegistry.validateApiKey).mockResolvedValue(true)
    mockRepos.connections.findApiKeyById = jest.fn(async () => ({ ...KEY_ROW, provider: 'OLLAMA' }))
    const res = await testKey({ baseUrl: 'http://localhost:11434' })
    expect(res.status).toBe(200)
    expect(providerRegistry.validateApiKey).toHaveBeenCalledWith('OLLAMA', 'lh-invented-key', 'http://localhost:11434')
    expect(searchProviderRegistry.validateApiKey).not.toHaveBeenCalled()
  })

  it('calls initializePlugins once before checking registries when the plugin loader is not initialized (#1470)', async () => {
    const order: string[] = []
    jest.mocked(isPluginSystemInitialized).mockReturnValue(false)
    jest.mocked(initializePlugins).mockImplementationOnce(async () => {
      order.push('initializePlugins')
      return { kind: 'loaded', stats: { total: 1, enabled: 1, disabled: 0, errors: 0 }, warnings: [], errors: [], unreadFolders: [] }
    })
    jest.mocked(providerRegistry.hasProvider).mockImplementationOnce(() => {
      order.push('hasProvider')
      return true
    })
    jest.mocked(providerRegistry.validateApiKey).mockImplementationOnce(async () => {
      order.push('validateApiKey')
      return true
    })
    mockRepos.connections.findApiKeyById = jest.fn(async () => ({ ...KEY_ROW, provider: 'OLLAMA' }))

    try {
      const res = await testKey({ baseUrl: 'http://localhost:11434' })
      expect(res.status).toBe(200)
      expect(initializePlugins).toHaveBeenCalledTimes(1)
      expect(order).toEqual(['initializePlugins', 'hasProvider', 'validateApiKey'])
    } finally {
      jest.mocked(isPluginSystemInitialized).mockReturnValue(true)
    }
  })
})
