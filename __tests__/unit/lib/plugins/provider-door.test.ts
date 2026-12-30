/**
 * The provider door (`lib/plugins/provider-door.ts`): each capability's model
 * list and probe, the unsaved key, and the refusal of a key saved for another
 * provider — through `resolveProviderTarget`, before any provider is asked.
 * Also `POST /api/v1/models` with `capability` and `?action=probe`, which
 * answer the door's results.
 *
 * The plugins are fakes in the real provider registry; no request leaves the
 * host. Every key string is invented.
 */

jest.mock('@/lib/plugins/loader', () => ({
  PLUGIN_CHOICES_RETRY_MS: 5_000,
  isPluginSystemInitialized: jest.fn(() => true),
  initializePlugins: jest.fn(),
}))
jest.mock('@/lib/plugins/provider-validation', () => jest.requireActual('@/lib/plugins/provider-validation'))
jest.mock('@/lib/embedding/embedding-service', () => ({
  ...jest.requireActual('@/lib/embedding/embedding-service'),
  generateEmbedding: jest.fn(),
}))

import { listProviderModels, probeProvider } from '@/lib/plugins/provider-door'
import { initializePlugins, isPluginSystemInitialized } from '@/lib/plugins/loader'
import { POST as modelsPOST } from '../../../../server/routes/v1/models/route'
import { providerRegistry } from '@/lib/plugins/provider-registry'
import { createLLMProvider } from '@/lib/llm'
import { createImageProvider } from '@/lib/llm/plugin-factory'
import { generateEmbedding } from '@/lib/embedding/embedding-service'
import { logger } from '@/lib/logger'
import { getServerSession } from '@/lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory'
import { createMockRepositoryContainer, setupAuthMocks } from '../fixtures/mock-repositories'

const OPENAI_KEY = '11111111-1111-4111-8111-111111111111'
const ANTHROPIC_KEY = '22222222-2222-4222-8222-222222222222'
const OPENAI_VALUE = 'invented-openai-value'
const ANTHROPIC_VALUE = 'invented-anthropic-value'
const UNSAVED_VALUE = 'invented-unsaved-value'
const MISMATCH = 'API key provider does not match the requested provider'

const mockValidateApiKey = jest.fn()
const mockLlmModels = jest.fn()
const mockSendMessage = jest.fn()
const mockImageModels = jest.fn()
const mockKeylessImageModels = jest.fn()
const mockEmbeddingModels = jest.fn()

const repos = createMockRepositoryContainer() as any

function plugin(
  providerName: string,
  config: { requiresApiKey: boolean; requiresBaseUrl: boolean; acceptsApiKey?: boolean },
  parts: { text?: boolean; image?: boolean; embedding?: boolean },
) {
  return {
    metadata: { providerName, displayName: providerName },
    config,
    validateApiKey: mockValidateApiKey,
    ...(parts.text ? { text: { capabilities: {}, getModelInfo: () => [] } } : {}),
    ...(parts.image ? { image: { createProvider: () => ({}) } } : {}),
    ...(parts.embedding
      ? {
          embedding: {
            createProvider: () => ({ generateEmbedding: jest.fn(), getAvailableModels: mockEmbeddingModels }),
            getModels: () => [{ id: `${providerName.toLowerCase()}-embed`, name: 'Declared', dimensions: 768 }],
          },
        }
      : {}),
  } as any
}

function modelsReq(body: unknown, action?: string) {
  const url = `http://localhost/api/v1/models${action ? `?action=${action}` : ''}`
  return { url, method: 'POST', headers: new Headers(), json: async () => body } as any
}

const logSpies: jest.SpyInstance[] = []

beforeEach(async () => {
  jest.clearAllMocks()
  jest.mocked(isPluginSystemInitialized).mockReturnValue(true)
  await providerRegistry.initialize([
    plugin('OPENAI', { requiresApiKey: true, requiresBaseUrl: false }, { text: true, image: true, embedding: true }),
    plugin('ANTHROPIC', { requiresApiKey: true, requiresBaseUrl: false }, { text: true }),
    plugin('OLLAMA', { requiresApiKey: false, requiresBaseUrl: true }, { text: true, embedding: true }),
    plugin('LOCALPAINT', { requiresApiKey: false, acceptsApiKey: false, requiresBaseUrl: false }, { image: true }),
  ])
  jest.mocked(getRepositories).mockReturnValue(repos)
  jest.mocked(getRepositoriesSafe).mockResolvedValue(repos)
  setupAuthMocks(getServerSession as unknown as Parameters<typeof setupAuthMocks>[0], repos)
  repos.connections.findApiKeyById = jest.fn(async (id: string) => {
    if (id === OPENAI_KEY) return { id, provider: 'OPENAI', key_value: OPENAI_VALUE }
    if (id === ANTHROPIC_KEY) return { id, provider: 'ANTHROPIC', key_value: ANTHROPIC_VALUE }
    return null
  })
  repos.providerModels = { upsertModelsForProvider: jest.fn(async () => undefined) }

  mockValidateApiKey.mockResolvedValue(true)
  mockLlmModels.mockResolvedValue(['chat-1'])
  mockSendMessage.mockResolvedValue({ content: 'Good day' })
  mockImageModels.mockResolvedValue(['live-image'])
  mockKeylessImageModels.mockResolvedValue(['local-image'])
  mockEmbeddingModels.mockResolvedValue(['openai-embed'])
  jest.mocked(createLLMProvider).mockImplementation(async () => ({
    getAvailableModels: mockLlmModels,
    sendMessage: mockSendMessage,
  }) as never)
  jest.mocked(createImageProvider).mockImplementation(((name: string) => {
    if (name === 'OPENAI') return { supportedModels: ['builtin-image'], getAvailableModels: mockImageModels }
    if (name === 'LOCALPAINT') return { supportedModels: ['builtin-local'], getAvailableModels: mockKeylessImageModels }
    throw new Error(`Provider ${name} not found`)
  }) as never)
  jest.mocked(generateEmbedding).mockResolvedValue({ embedding: new Float32Array(4), model: 'm', dimensions: 4, provider: 'OPENAI' } as never)

  logSpies.length = 0
  for (const level of ['debug', 'info', 'warn', 'error'] as const) logSpies.push(jest.spyOn(logger, level))
})

afterEach(() => {
  // No key value ever reaches a log line.
  const logged = JSON.stringify(logSpies.flatMap((spy) => spy.mock.calls))
  for (const value of [OPENAI_VALUE, ANTHROPIC_VALUE, UNSAVED_VALUE]) expect(logged).not.toContain(value)
  for (const spy of logSpies) spy.mockRestore()
})

afterAll(async () => {
  await providerRegistry.initialize([])
})

// ============================================================================
// Lists
// ============================================================================

describe('listProviderModels', () => {
  it('chat: asks the provider with the stored key and caches chat models', async () => {
    const result = await listProviderModels(repos, { capability: 'chat', provider: 'OPENAI', apiKeyId: OPENAI_KEY })
    expect(result).toMatchObject({ ok: true, list: { provider: 'OPENAI', models: ['chat-1'], count: 1, source: 'provider' } })
    expect(mockLlmModels).toHaveBeenCalledWith(OPENAI_VALUE)
    expect(repos.providerModels.upsertModelsForProvider).toHaveBeenCalledWith('OPENAI', expect.any(Array), 'chat', undefined)
  })

  it('chat: an empty list from the provider is an answer, not a failure', async () => {
    mockLlmModels.mockResolvedValue([])
    await expect(
      listProviderModels(repos, { capability: 'chat', provider: 'OPENAI', apiKeyId: OPENAI_KEY }),
    ).resolves.toMatchObject({ ok: true, list: { models: [], count: 0, source: 'provider' } })
  })

  it('image: gives the built-in list without a key, and asks live with one', async () => {
    await expect(listProviderModels(repos, { capability: 'image', provider: 'OPENAI' })).resolves.toMatchObject({
      ok: true,
      list: { models: ['builtin-image'], source: 'builtin' },
    })
    expect(mockImageModels).not.toHaveBeenCalled()

    await expect(
      listProviderModels(repos, { capability: 'image', provider: 'OPENAI', apiKeyId: OPENAI_KEY }),
    ).resolves.toMatchObject({ ok: true, list: { models: ['live-image'], source: 'provider', supportedModels: ['builtin-image'] } })
    expect(mockImageModels).toHaveBeenCalledWith(OPENAI_VALUE)
    expect(repos.providerModels.upsertModelsForProvider).toHaveBeenCalledWith('OPENAI', expect.any(Array), 'image', undefined)
  })

  it('image: asks a provider that needs no key live without one', async () => {
    await expect(listProviderModels(repos, { capability: 'image', provider: 'LOCALPAINT' })).resolves.toMatchObject({
      ok: true,
      list: { models: ['local-image'], source: 'provider' },
    })
    expect(mockKeylessImageModels).toHaveBeenCalledWith('')
  })

  it('image: the built-in source never asks the provider', async () => {
    await expect(
      listProviderModels(repos, { capability: 'image', provider: 'LOCALPAINT', source: 'builtin' }),
    ).resolves.toMatchObject({ ok: true, list: { models: ['builtin-local'], source: 'builtin' } })
    expect(mockKeylessImageModels).not.toHaveBeenCalled()
  })

  it('embedding: the declared list, the provider’s list, and the fallback between them', async () => {
    await expect(
      listProviderModels(repos, { capability: 'embedding', provider: 'OPENAI', source: 'builtin' }),
    ).resolves.toMatchObject({ ok: true, list: { models: ['openai-embed'], source: 'builtin' } })
    expect(mockEmbeddingModels).not.toHaveBeenCalled()
    expect(repos.providerModels.upsertModelsForProvider).toHaveBeenCalledWith('OPENAI', expect.any(Array), 'embedding', undefined)

    await expect(
      listProviderModels(repos, { capability: 'embedding', provider: 'OPENAI', apiKeyId: OPENAI_KEY, source: 'provider' }),
    ).resolves.toMatchObject({ ok: true, list: { models: ['openai-embed'], source: 'provider' } })
    expect(mockEmbeddingModels).toHaveBeenCalledWith(OPENAI_VALUE)

    // `auto` without the key a provider needs gives the declared list without asking.
    mockEmbeddingModels.mockClear()
    await expect(listProviderModels(repos, { capability: 'embedding', provider: 'OPENAI' })).resolves.toMatchObject({
      ok: true,
      list: { source: 'builtin' },
    })
    expect(mockEmbeddingModels).not.toHaveBeenCalled()

    // `auto` falls back, with the reason, when the provider fails.
    mockEmbeddingModels.mockRejectedValue(new Error('connection refused'))
    await expect(listProviderModels(repos, { capability: 'embedding', provider: 'OLLAMA' })).resolves.toMatchObject({
      ok: true,
      list: { source: 'builtin', models: ['ollama-embed'], fetchError: 'connection refused' },
    })
  })

  it.each([
    ['chat', 'OPENAI'],
    ['image', 'OPENAI'],
    ['embedding', 'OPENAI'],
  ] as const)('%s: refuses a key saved for another provider before asking anything', async (capability, provider) => {
    const result = await listProviderModels(repos, { capability, provider, apiKeyId: ANTHROPIC_KEY, baseUrl: 'http://elsewhere.example' })
    expect(result).toEqual({ ok: false, status: 400, message: MISMATCH, reason: 'key-for-another-provider' })
    expect(mockLlmModels).not.toHaveBeenCalled()
    expect(mockImageModels).not.toHaveBeenCalled()
    expect(mockEmbeddingModels).not.toHaveBeenCalled()
  })
})

// ============================================================================
// Probes
// ============================================================================

describe('probeProvider', () => {
  it('chat: checks the stored key, and an unsaved key in its place without loading the stored one', async () => {
    await expect(probeProvider(repos, { capability: 'chat', provider: 'OPENAI', apiKeyId: OPENAI_KEY })).resolves.toMatchObject({
      ok: true,
      passed: true,
      message: 'Successfully connected to OPENAI',
    })
    expect(mockValidateApiKey).toHaveBeenCalledWith(OPENAI_VALUE, undefined)

    repos.connections.findApiKeyById.mockClear()
    await expect(
      probeProvider(repos, { capability: 'chat', provider: 'OPENAI', apiKey: UNSAVED_VALUE, apiKeyId: ANTHROPIC_KEY }),
    ).resolves.toMatchObject({ ok: true, passed: true })
    expect(mockValidateApiKey).toHaveBeenLastCalledWith(UNSAVED_VALUE, undefined)
    expect(repos.connections.findApiKeyById).not.toHaveBeenCalled()
  })

  it('chat with a model: sends one short message', async () => {
    await expect(
      probeProvider(repos, { capability: 'chat', provider: 'OPENAI', apiKeyId: OPENAI_KEY, modelName: 'chat-1' }),
    ).resolves.toMatchObject({ ok: true, passed: true, modelName: 'chat-1', responsePreview: 'Good day' })
    expect(mockSendMessage).toHaveBeenCalledWith(expect.objectContaining({ model: 'chat-1', maxTokens: 50 }), OPENAI_VALUE)
  })

  it('image: lists the provider’s models with the key; needs a key the provider requires', async () => {
    await expect(probeProvider(repos, { capability: 'image', provider: 'OPENAI', apiKeyId: OPENAI_KEY })).resolves.toMatchObject({
      ok: true,
      passed: true,
      modelCount: 1,
    })
    await expect(probeProvider(repos, { capability: 'image', provider: 'OPENAI' })).resolves.toMatchObject({
      ok: false,
      status: 400,
      reason: 'key-required',
    })
    await expect(probeProvider(repos, { capability: 'image', provider: 'LOCALPAINT' })).resolves.toMatchObject({
      ok: true,
      passed: true,
    })
    expect(mockKeylessImageModels).toHaveBeenCalledWith('')
  })

  it('image: an unsaved key is used as given', async () => {
    await probeProvider(repos, { capability: 'image', provider: 'OPENAI', apiKey: UNSAVED_VALUE })
    expect(mockImageModels).toHaveBeenCalledWith(UNSAVED_VALUE)
  })

  it('embedding: the built-in embedder needs no connection; others embed with the resolved key', async () => {
    await expect(probeProvider(repos, { capability: 'embedding', provider: 'BUILTIN' })).resolves.toMatchObject({
      ok: false,
      reason: 'provider-unavailable',
    })
    await providerRegistry.initialize([
      plugin('OPENAI', { requiresApiKey: true, requiresBaseUrl: false }, { embedding: true }),
      plugin('BUILTIN', { requiresApiKey: false, requiresBaseUrl: false }, { embedding: true }),
    ])
    await expect(probeProvider(repos, { capability: 'embedding', provider: 'BUILTIN' })).resolves.toEqual({
      ok: true,
      passed: true,
      provider: 'BUILTIN',
      message: 'Built-in embeddings need no connection.',
    })
    await expect(
      probeProvider(repos, { capability: 'embedding', provider: 'OPENAI', apiKeyId: OPENAI_KEY, modelName: 'openai-embed' }),
    ).resolves.toEqual({ ok: true, passed: true, provider: 'OPENAI', dimensions: 4 })
    expect(generateEmbedding).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ provider: 'OPENAI', modelName: 'openai-embed' }),
      { resolvedApiKey: OPENAI_VALUE },
    )
    await probeProvider(repos, { capability: 'embedding', provider: 'OPENAI', apiKey: UNSAVED_VALUE, modelName: 'openai-embed' })
    expect(generateEmbedding).toHaveBeenLastCalledWith(expect.any(String), expect.anything(), { resolvedApiKey: UNSAVED_VALUE })
  })

  it.each([
    ['chat', 'OPENAI', undefined],
    ['chat', 'OPENAI', 'chat-1'],
    ['image', 'OPENAI', undefined],
    ['embedding', 'OPENAI', 'openai-embed'],
  ] as const)('%s (model %s): refuses a key saved for another provider before asking anything', async (capability, provider, modelName) => {
    const result = await probeProvider(repos, { capability, provider, apiKeyId: ANTHROPIC_KEY, modelName, baseUrl: 'http://elsewhere.example' })
    expect(result).toEqual({ ok: false, status: 400, message: MISMATCH, reason: 'key-for-another-provider' })
    expect(mockValidateApiKey).not.toHaveBeenCalled()
    expect(createLLMProvider).not.toHaveBeenCalled()
    expect(mockImageModels).not.toHaveBeenCalled()
    expect(generateEmbedding).not.toHaveBeenCalled()
  })

  it('is a 404 for a stored key that does not exist', async () => {
    await expect(
      probeProvider(repos, { capability: 'chat', provider: 'OPENAI', apiKeyId: '99999999-9999-4999-8999-999999999999' }),
    ).resolves.toEqual({ ok: false, status: 404, message: 'API key not found', reason: 'key-not-found' })
  })
})

// ============================================================================
// POST /api/v1/models
// ============================================================================

describe('POST /api/v1/models', () => {
  it('answers an image list with where it came from', async () => {
    const res = await modelsPOST(modelsReq({ capability: 'image', provider: 'OPENAI', apiKeyId: OPENAI_KEY }))
    expect(res.status).toBe(200)
    expect(JSON.stringify(await res.json())).toBe(
      '{"provider":"OPENAI","models":["live-image"],"modelsWithInfo":[{"id":"live-image"}],"count":1,"source":"provider","supportedModels":["builtin-image"],"loraSupport":{}}',
    )
  })

  it('answers an embedding list', async () => {
    const res = await modelsPOST(modelsReq({ capability: 'embedding', provider: 'OPENAI', source: 'builtin' }))
    expect(JSON.stringify(await res.json())).toBe(
      '{"provider":"OPENAI","models":["openai-embed"],"modelsWithInfo":[{"id":"openai-embed","name":"Declared","dimensions":768}],"count":1,"source":"builtin"}',
    )
  })

  it('probes: passed, failed, and refused', async () => {
    let res = await modelsPOST(modelsReq({ capability: 'chat', provider: 'OPENAI', apiKey: UNSAVED_VALUE }, 'probe'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, capability: 'chat', provider: 'OPENAI', message: 'Successfully connected to OPENAI' })

    mockValidateApiKey.mockResolvedValue(false)
    res = await modelsPOST(modelsReq({ provider: 'OPENAI', apiKeyId: OPENAI_KEY }, 'probe'))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: false, capability: 'chat', provider: 'OPENAI', error: expect.stringContaining('did not accept') })

    res = await modelsPOST(modelsReq({ capability: 'image', provider: 'OPENAI', apiKeyId: ANTHROPIC_KEY }, 'probe'))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: MISMATCH })
  })

  it('never echoes an unsaved key', async () => {
    mockValidateApiKey.mockRejectedValue(new Error('upstream said no'))
    const res = await modelsPOST(modelsReq({ provider: 'OPENAI', apiKey: UNSAVED_VALUE }, 'probe'))
    expect(JSON.stringify(await res.json())).not.toContain(UNSAVED_VALUE)
  })
})

describe('ensurePluginsLoaded before provider reads (#1464)', () => {
  it('listImageModels calls initializePlugins once before createImageProvider when uninitialized', async () => {
    const order: string[] = []
    jest.mocked(isPluginSystemInitialized).mockReturnValue(false)
    jest.mocked(initializePlugins).mockImplementationOnce(async () => {
      order.push('initializePlugins')
      return { kind: 'loaded', stats: { total: 1, enabled: 1, disabled: 0, errors: 0 }, warnings: [], errors: [], unreadFolders: [] }
    })
    jest.mocked(createImageProvider).mockImplementationOnce((() => {
      order.push('createImageProvider')
      return { getAvailableModels: mockImageModels, supportedModels: ['builtin-image'] }
    }) as never)

    await listProviderModels(repos, { capability: 'image', provider: 'OPENAI', apiKeyId: OPENAI_KEY })

    expect(initializePlugins).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['initializePlugins', 'createImageProvider'])
  })

  it('listEmbeddingModels calls initializePlugins once before providerRegistry.createEmbeddingProvider when uninitialized', async () => {
    const order: string[] = []
    jest.mocked(isPluginSystemInitialized).mockReturnValue(false)
    jest.mocked(initializePlugins).mockImplementationOnce(async () => {
      order.push('initializePlugins')
      return { kind: 'loaded', stats: { total: 1, enabled: 1, disabled: 0, errors: 0 }, warnings: [], errors: [], unreadFolders: [] }
    })
    const realCreate = providerRegistry.createEmbeddingProvider.bind(providerRegistry)
    const createSpy = jest.spyOn(providerRegistry, 'createEmbeddingProvider').mockImplementationOnce((name, baseUrl) => {
      order.push('createEmbeddingProvider')
      return realCreate(name, baseUrl)
    })

    try {
      await listProviderModels(repos, { capability: 'embedding', provider: 'OPENAI', apiKeyId: OPENAI_KEY, source: 'provider' })
    } finally {
      createSpy.mockRestore()
    }

    expect(initializePlugins).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['initializePlugins', 'createEmbeddingProvider'])
  })

  it('probeImage calls initializePlugins once before createImageProvider when uninitialized', async () => {
    const order: string[] = []
    jest.mocked(isPluginSystemInitialized).mockReturnValue(false)
    jest.mocked(initializePlugins).mockImplementationOnce(async () => {
      order.push('initializePlugins')
      return { kind: 'loaded', stats: { total: 1, enabled: 1, disabled: 0, errors: 0 }, warnings: [], errors: [], unreadFolders: [] }
    })
    jest.mocked(createImageProvider).mockImplementationOnce((() => {
      order.push('createImageProvider')
      return { getAvailableModels: mockImageModels, supportedModels: ['builtin-image'] }
    }) as never)

    await probeProvider(repos, { capability: 'image', provider: 'OPENAI', apiKeyId: OPENAI_KEY })

    expect(initializePlugins).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['initializePlugins', 'createImageProvider'])
  })

  it('probeChatConnection (testProviderConnection) calls initializePlugins once before providerRegistry.validateApiKey when uninitialized (#1470)', async () => {
    const order: string[] = []
    jest.mocked(isPluginSystemInitialized).mockReturnValue(false)
    jest.mocked(initializePlugins).mockImplementationOnce(async () => {
      order.push('initializePlugins')
      return { kind: 'loaded', stats: { total: 1, enabled: 1, disabled: 0, errors: 0 }, warnings: [], errors: [], unreadFolders: [] }
    })
    mockValidateApiKey.mockImplementationOnce(async () => {
      order.push('validateApiKey')
      return true
    })

    const res = await probeProvider(repos, { capability: 'chat', provider: 'OPENAI', apiKeyId: OPENAI_KEY })

    expect(res).toMatchObject({ ok: true, passed: true })
    expect(initializePlugins).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['initializePlugins', 'validateApiKey'])
  })
})
