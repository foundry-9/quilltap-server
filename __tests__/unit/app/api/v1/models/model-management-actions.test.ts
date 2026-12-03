/**
 * POST /api/v1/models?action=server-state|load|unload|download|remove — the
 * one door to a provider server's own model cache (llama.cpp in router mode).
 *
 * Asserted: only a provider whose plugin manages models is served; the stored
 * key a request names is resolved (and a missing one refused); the base URL
 * reaches the plugin; a plugin failure comes back as a 400 carrying its own
 * sentence; and an unknown action is a 400, never a default.
 */

const mockDescribe = jest.fn()
const mockRun = jest.fn()
const mockManages = jest.fn()

jest.mock('@/lib/llm/model-management', () => ({
  describeModelServer: (...args: unknown[]) => mockDescribe(...args),
  runModelManagementAction: (...args: unknown[]) => mockRun(...args),
  providerManagesModels: (...args: unknown[]) => mockManages(...args),
}))
jest.mock('@/lib/plugins/provider-validation', () => ({
  requiresBaseUrl: jest.fn(() => true),
  requiresApiKey: jest.fn(() => false),
}))

import { POST } from '../../../../../../app/api/v1/models/route'
import { getServerSession } from '../../../../../../lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '../../../../../../lib/repositories/factory'
import { createMockRepositoryContainer, setupAuthMocks } from '../../../../lib/fixtures/mock-repositories'

const KEY_ID = '44444444-4444-4444-8444-444444444444'
const mockRepos = createMockRepositoryContainer() as any

function req(action: string | null, body: unknown) {
  const url = `http://localhost/api/v1/models${action ? `?action=${action}` : ''}`
  return { url, nextUrl: new URL(url), method: 'POST', headers: new Headers(), json: async () => body } as any
}

const SERVER = { provider: 'LLAMA_CPP', baseUrl: 'http://localhost:9931' }

beforeEach(() => {
  jest.clearAllMocks()
  ;(getRepositories as jest.Mock).mockReturnValue(mockRepos)
  ;(getRepositoriesSafe as jest.Mock).mockResolvedValue(mockRepos)
  setupAuthMocks(getServerSession as jest.Mock, mockRepos)
  mockRepos.connections.findApiKeyByIdAndUserId = jest.fn(async (id: string) =>
    id === KEY_ID ? { id, provider: 'LLAMA_CPP', key_value: 'sekrit' } : null
  )
  mockManages.mockImplementation((provider: string) => provider === 'LLAMA_CPP')
  mockDescribe.mockResolvedValue({ manageable: true, maxLoaded: 4, models: [{ id: 'a/b', status: 'unloaded', canRemove: true }] })
  mockRun.mockResolvedValue(undefined)
})

describe('POST /api/v1/models?action=server-state', () => {
  it('returns what the server holds', async () => {
    const res = await POST(req('server-state', SERVER))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ provider: 'LLAMA_CPP', manageable: true, models: [{ id: 'a/b' }] })
    expect(mockDescribe).toHaveBeenCalledWith('LLAMA_CPP', '', 'http://localhost:9931')
  })

  it('resolves the stored key the request names', async () => {
    await POST(req('server-state', { ...SERVER, apiKeyId: KEY_ID }))
    expect(mockDescribe).toHaveBeenCalledWith('LLAMA_CPP', 'sekrit', 'http://localhost:9931')
  })

  it('refuses a key that does not exist', async () => {
    const res = await POST(req('server-state', { ...SERVER, apiKeyId: '55555555-5555-4555-8555-555555555555' }))
    expect(res.status).toBe(404)
    expect(mockDescribe).not.toHaveBeenCalled()
  })

  it('refuses a provider that does not manage models', async () => {
    const res = await POST(req('server-state', { provider: 'OPENAI', baseUrl: 'http://x' }))
    expect(res.status).toBe(400)
    expect(mockDescribe).not.toHaveBeenCalled()
  })

  it('refuses a request with no address', async () => {
    const res = await POST(req('server-state', { provider: 'LLAMA_CPP' }))
    expect(res.status).toBe(400)
  })

  it('passes on the provider sentence when the server cannot be read', async () => {
    mockDescribe.mockRejectedValue(new Error('No llama-server answered at http://localhost:9931'))
    const res = await POST(req('server-state', SERVER))
    expect(res.status).toBe(400)
    expect(JSON.stringify(await res.json())).toContain('No llama-server answered')
  })
})

describe('POST /api/v1/models?action=load|unload|download|remove', () => {
  it.each(['load', 'unload', 'download', 'remove'])('runs %s on the named model', async (action) => {
    const res = await POST(req(action, { ...SERVER, apiKeyId: KEY_ID, model: 'a/b:Q4_K_M' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ success: true, action, model: 'a/b:Q4_K_M' })
    expect(mockRun).toHaveBeenCalledWith(action, 'LLAMA_CPP', 'sekrit', 'http://localhost:9931', 'a/b:Q4_K_M')
  })

  it('requires a model name', async () => {
    const res = await POST(req('load', SERVER))
    expect(res.status).toBe(400)
    expect(mockRun).not.toHaveBeenCalled()
  })

  it('passes on the server sentence when it refuses', async () => {
    mockRun.mockRejectedValue(new Error('llama.cpp API error: 400 model is already running'))
    const res = await POST(req('load', { ...SERVER, model: 'a/b' }))
    expect(res.status).toBe(400)
    expect(JSON.stringify(await res.json())).toContain('model is already running')
  })

  it('answers an unknown action with a 400, never a default', async () => {
    const res = await POST(req('obliterate', { ...SERVER, model: 'a/b' }))
    expect(res.status).toBe(400)
    expect(mockRun).not.toHaveBeenCalled()
    expect(mockDescribe).not.toHaveBeenCalled()
  })
})
