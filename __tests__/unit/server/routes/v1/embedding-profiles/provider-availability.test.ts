/**
 * The embedding routes take any provider an installed plugin serves (#511).
 * The schema no longer names the providers, so create, update and
 * `?action=test` ask the plugin registry instead: a provider no plugin offers
 * embeddings for is a 400 that names it, and a third-party plugin's provider
 * is saved like a bundled one.
 */

jest.mock('@/lib/plugins/loader', () => ({
  PLUGIN_CHOICES_RETRY_MS: 5_000,
  isPluginSystemInitialized: jest.fn(() => true),
  initializePlugins: jest.fn(),
}))
// The real provider check, reading the real registry the test fills below.
jest.mock('@/lib/plugins/provider-validation', () => jest.requireActual('@/lib/plugins/provider-validation'))
jest.mock('@/lib/embedding/embedding-service', () => ({
  ...jest.requireActual('@/lib/embedding/embedding-service'),
  generateEmbedding: jest.fn(),
  invalidateAllEmbeddings: jest.fn(async () => 0),
}))

import { POST } from '../../../../../../server/routes/v1/embedding-profiles/route'
import { PUT } from '../../../../../../server/routes/v1/embedding-profiles/[id]/route'
import { providerRegistry } from '../../../../../../lib/plugins/provider-registry'
import { generateEmbedding } from '../../../../../../lib/embedding/embedding-service'
import { getServerSession } from '../../../../../../lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '../../../../../../lib/repositories/factory'
import { createMockRepositoryContainer, setupAuthMocks } from '../../../../lib/fixtures/mock-repositories'

const PROFILE_ID = '66666666-6666-4666-8666-666666666666'
const mockRepos = createMockRepositoryContainer() as any

/** A provider plugin, as far as the embedding provider list reads one. */
function fakePlugin(providerName: string, embeddings: boolean) {
  return {
    metadata: { providerName, displayName: providerName },
    text: { capabilities: { webSearch: false } },
    ...(embeddings ? { embedding: { createProvider: () => ({}) } } : {}),
  } as any
}

function collectionReq(body: unknown, action?: string) {
  const url = `http://localhost/api/v1/embedding-profiles${action ? `?action=${action}` : ''}`
  return { url, method: 'POST', headers: new Headers(), json: async () => body } as any
}

function itemReq(body: unknown) {
  const url = `http://localhost/api/v1/embedding-profiles/${PROFILE_ID}`
  return { url, method: 'PUT', headers: new Headers(), json: async () => body } as any
}

const itemCtx = { params: Promise.resolve({ id: PROFILE_ID }) }

function storedProfile(provider: string) {
  const now = new Date().toISOString()
  return {
    id: PROFILE_ID,
    userId: 'user-1',
    name: 'Stored',
    provider,
    apiKeyId: null,
    baseUrl: null,
    modelName: 'm',
    dimensions: null,
    truncateToDimensions: null,
    normalizeL2: true,
    isDefault: false,
    tags: [],
    createdAt: now,
    updatedAt: now,
  }
}

beforeEach(async () => {
  jest.clearAllMocks()
  await providerRegistry.initialize([
    fakePlugin('OPENAI', true),
    fakePlugin('BUILTIN', true),
    fakePlugin('VOYAGE', true),
    fakePlugin('ANTHROPIC', false),
  ])
  jest.mocked(getRepositories).mockReturnValue(mockRepos)
  jest.mocked(getRepositoriesSafe).mockResolvedValue(mockRepos)
  setupAuthMocks(getServerSession as unknown as Parameters<typeof setupAuthMocks>[0], mockRepos)
  mockRepos.embeddingProfiles.isNameTaken = jest.fn(async () => false)
  mockRepos.embeddingProfiles.makeDefault = jest.fn(async () => 0)
  mockRepos.embeddingProfiles.create = jest.fn(async (data: any) => ({ ...storedProfile(data.provider), ...data, id: PROFILE_ID }))
  mockRepos.embeddingProfiles.findById = jest.fn(async () => storedProfile('OPENAI'))
  mockRepos.embeddingProfiles.update = jest.fn(async (_id: string, patch: any) => ({ ...storedProfile('OPENAI'), ...patch }))
})

afterAll(async () => {
  await providerRegistry.initialize([])
})

describe('embedding profile create', () => {
  it('saves a profile for a third-party plugin that provides embeddings', async () => {
    const res = await POST(collectionReq({ name: 'Voyage', provider: 'VOYAGE', modelName: 'voyage-3' }))
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({ name: 'Voyage', provider: 'VOYAGE' })
    expect(mockRepos.embeddingProfiles.create).toHaveBeenCalledWith(expect.objectContaining({ provider: 'VOYAGE' }))
  })

  it('still saves a bundled provider', async () => {
    const res = await POST(collectionReq({ name: 'OpenAI', provider: 'OPENAI', modelName: 'text-embedding-3-small' }))
    expect(res.status).toBe(201)
  })

  it('refuses a provider no plugin offers', async () => {
    const res = await POST(collectionReq({ name: 'Ghost', provider: 'NOPE', modelName: 'm' }))
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: 'Provider NOPE is not available' })
    expect(mockRepos.embeddingProfiles.create).not.toHaveBeenCalled()
  })

  it('refuses an installed provider that offers no embeddings', async () => {
    const res = await POST(collectionReq({ name: 'Chat only', provider: 'ANTHROPIC', modelName: 'm' }))
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: 'Provider ANTHROPIC is not available' })
  })
})

describe('embedding profile update', () => {
  it('moves a profile to a third-party plugin provider', async () => {
    const res = await PUT(itemReq({ provider: 'VOYAGE', modelName: 'voyage-3' }), itemCtx)
    expect(res.status).toBe(200)
    expect(mockRepos.embeddingProfiles.update).toHaveBeenCalledWith(PROFILE_ID, expect.objectContaining({ provider: 'VOYAGE' }))
  })

  it('refuses a provider no plugin offers', async () => {
    const res = await PUT(itemReq({ provider: 'NOPE' }), itemCtx)
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: 'Provider NOPE is not available' })
    expect(mockRepos.embeddingProfiles.update).not.toHaveBeenCalled()
  })

  it('leaves a profile editable when the body does not name a provider', async () => {
    mockRepos.embeddingProfiles.findById = jest.fn(async () => storedProfile('REMOVED_PLUGIN'))
    const res = await PUT(itemReq({ name: 'Renamed' }), itemCtx)
    expect(res.status).toBe(200)
  })
})

describe('embedding profile ?action=test', () => {
  it('tests a third-party plugin provider', async () => {
    jest.mocked(generateEmbedding).mockResolvedValue({ embedding: new Float32Array(2), model: 'voyage-3', dimensions: 1024, provider: 'VOYAGE' } as never)
    const res = await POST(collectionReq({ provider: 'VOYAGE', modelName: 'voyage-3' }, 'test'))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ success: true, dimensions: 1024 })
  })

  it('refuses a provider no plugin offers, without calling one', async () => {
    const res = await POST(collectionReq({ provider: 'NOPE', modelName: 'm' }, 'test'))
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: 'Provider NOPE is not available' })
    expect(generateEmbedding).not.toHaveBeenCalled()
  })
})
