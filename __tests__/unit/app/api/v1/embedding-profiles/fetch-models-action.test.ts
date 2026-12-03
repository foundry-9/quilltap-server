/**
 * GET /api/v1/embedding-profiles?action=fetch-models asks a local embedding
 * server what it serves. A llama-server may sit behind `--api-key`, so the
 * caller can name a stored key by id; the key itself never travels in the URL.
 */

const mockCreateEmbeddingProvider = jest.fn()

jest.mock('@/lib/plugins/provider-validation', () => ({
  getEmbeddingProviders: jest.fn(() => ['OLLAMA', 'LLAMA_CPP', 'OPENAI']),
  getEmbeddingModels: jest.fn(() => []),
  getAllEmbeddingModels: jest.fn(() => ({})),
  requiresBaseUrl: jest.fn(() => false),
  requiresApiKey: jest.fn((provider: string) => provider === 'OPENAI'),
}))
jest.mock('@/lib/plugins/provider-registry', () => ({
  providerRegistry: { createEmbeddingProvider: (...args: unknown[]) => mockCreateEmbeddingProvider(...args) },
}))

import { GET } from '../../../../../../app/api/v1/embedding-profiles/route'
import { requiresBaseUrl } from '../../../../../../lib/plugins/provider-validation'
import { getServerSession } from '../../../../../../lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '../../../../../../lib/repositories/factory'
import { createMockRepositoryContainer, setupAuthMocks } from '../../../../lib/fixtures/mock-repositories'

const KEY_ID = '44444444-4444-4444-8444-444444444444'
const mockRepos = createMockRepositoryContainer() as any
const getAvailableModels = jest.fn()

function fetchReq(query: string) {
  const url = `http://localhost/api/v1/embedding-profiles?action=fetch-models&${query}`
  return { url, nextUrl: new URL(url), method: 'GET', headers: new Headers() } as any
}

beforeEach(() => {
  jest.clearAllMocks()
  ;(getRepositories as jest.Mock).mockReturnValue(mockRepos)
  ;(getRepositoriesSafe as jest.Mock).mockResolvedValue(mockRepos)
  setupAuthMocks(getServerSession as jest.Mock, mockRepos)
  mockRepos.connections.findApiKeyByIdAndUserId = jest.fn(async (id: string) =>
    id === KEY_ID ? { id, provider: 'LLAMA_CPP', label: 'k', key_value: 'sekrit' } : null,
  )
  getAvailableModels.mockResolvedValue(['nomic-embed-text'])
  mockCreateEmbeddingProvider.mockReturnValue({ generateEmbedding: jest.fn(), getAvailableModels })
})

describe('GET /api/v1/embedding-profiles?action=fetch-models', () => {
  it('lists the server models with no key when none is named', async () => {
    const res = await GET(fetchReq('provider=LLAMA_CPP&baseUrl=http%3A%2F%2Flocalhost%3A9932'))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ provider: 'LLAMA_CPP', models: [{ id: 'nomic-embed-text', installed: true }] })
    expect(mockCreateEmbeddingProvider).toHaveBeenCalledWith('LLAMA_CPP', 'http://localhost:9932')
    expect(getAvailableModels).toHaveBeenCalledWith('')
  })

  it('uses the stored key the caller names', async () => {
    const res = await GET(fetchReq(`provider=LLAMA_CPP&apiKeyId=${KEY_ID}`))
    expect(res.status).toBe(200)
    expect(getAvailableModels).toHaveBeenCalledWith('sekrit')
  })

  it('refuses a key that does not exist rather than ask unauthenticated', async () => {
    const res = await GET(fetchReq('provider=LLAMA_CPP&apiKeyId=55555555-5555-4555-8555-555555555555'))
    expect(res.status).toBe(404)
    expect(getAvailableModels).not.toHaveBeenCalled()
  })

  it('asks a provider that needs a base URL at its default address when none is given', async () => {
    // The editor says "Leave empty for default URL": a blank Base URL is not a refusal here.
    jest.mocked(requiresBaseUrl).mockReturnValueOnce(true)
    const res = await GET(fetchReq('provider=LLAMA_CPP'))
    expect(res.status).toBe(200)
    expect(mockCreateEmbeddingProvider).toHaveBeenCalledWith('LLAMA_CPP', undefined)
    expect(getAvailableModels).toHaveBeenCalledWith('')
  })

  it('refuses a provider that offers no embeddings', async () => {
    const res = await GET(fetchReq('provider=ANTHROPIC'))
    expect(res.status).toBe(400)
  })

  it('refuses a provider that needs a key when none is named, before asking it', async () => {
    const res = await GET(fetchReq('provider=OPENAI'))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/API key is required for OPENAI/)
    expect(getAvailableModels).not.toHaveBeenCalled()
  })
})
