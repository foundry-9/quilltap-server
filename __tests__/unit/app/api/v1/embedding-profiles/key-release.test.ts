/**
 * Giving an embedding profile its API key releases the embedding jobs held
 * for one (#648). After a restore into another instance a profile comes back
 * without its key and its embedding jobs wait, held; choosing a key in the
 * profile's editor is one of the ways a key is saved for it. A save that
 * leaves the key as it was releases nothing.
 */

jest.mock('@/lib/plugins/provider-validation', () => jest.requireActual('@/lib/plugins/provider-validation'))
jest.mock('@/lib/embedding/embedding-service', () => ({
  ...jest.requireActual('@/lib/embedding/embedding-service'),
  invalidateAllEmbeddings: jest.fn(async () => 0),
}))
jest.mock('@/lib/background-jobs/embedding-key-hold', () => ({
  releaseEmbeddingJobsAwaitingKey: jest.fn(async () => 0),
}))

import { PUT } from '../../../../../../app/api/v1/embedding-profiles/[id]/route'
import { providerRegistry } from '../../../../../../lib/plugins/provider-registry'
import { releaseEmbeddingJobsAwaitingKey } from '../../../../../../lib/background-jobs/embedding-key-hold'
import { getServerSession } from '../../../../../../lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '../../../../../../lib/repositories/factory'
import { createMockRepositoryContainer, setupAuthMocks } from '../../../../lib/fixtures/mock-repositories'

const PROFILE_ID = '66666666-6666-4666-8666-666666666666'
const KEY_ID = '77777777-7777-4777-8777-777777777777'
const mockRepos = createMockRepositoryContainer() as any

function itemReq(body: unknown) {
  const url = `http://localhost/api/v1/embedding-profiles/${PROFILE_ID}`
  return { url, nextUrl: new URL(url), method: 'PUT', headers: new Headers(), json: async () => body } as any
}

const itemCtx = { params: Promise.resolve({ id: PROFILE_ID }) }

function storedProfile(apiKeyId: string | null) {
  const now = new Date().toISOString()
  return {
    id: PROFILE_ID,
    userId: 'user-1',
    name: 'Restored embedder',
    provider: 'OPENAI',
    apiKeyId,
    baseUrl: null,
    modelName: 'text-embedding-3-small',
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
    {
      metadata: { providerName: 'OPENAI', displayName: 'OpenAI' },
      config: { requiresApiKey: true, requiresBaseUrl: false },
      embedding: { createProvider: () => ({}) },
    } as any,
  ])
  jest.mocked(getRepositories).mockReturnValue(mockRepos)
  jest.mocked(getRepositoriesSafe).mockResolvedValue(mockRepos)
  setupAuthMocks(getServerSession as unknown as Parameters<typeof setupAuthMocks>[0], mockRepos)
  mockRepos.embeddingProfiles.isNameTaken = jest.fn(async () => false)
  mockRepos.embeddingProfiles.update = jest.fn(async (_id: string, patch: any) => ({ ...storedProfile(null), ...patch }))
  mockRepos.connections.findApiKeyById.mockImplementation(async (id: string) =>
    id === KEY_ID ? { id, provider: 'OPENAI', label: 'k', isActive: true, key_value: 'sk-invented' } : null,
  )
})

afterAll(async () => {
  await providerRegistry.initialize([])
})

describe('PUT /api/v1/embedding-profiles/[id] and held embedding jobs', () => {
  it('releases the held jobs when the profile is given a key', async () => {
    mockRepos.embeddingProfiles.findById = jest.fn(async () => storedProfile(null))
    const res = await PUT(itemReq({ apiKeyId: KEY_ID }), itemCtx)
    expect(res.status).toBe(200)
    expect(releaseEmbeddingJobsAwaitingKey).toHaveBeenCalledTimes(1)
  })

  it('releases nothing when the key is left as it was', async () => {
    mockRepos.embeddingProfiles.findById = jest.fn(async () => storedProfile(KEY_ID))
    mockRepos.embeddingProfiles.update = jest.fn(async (_id: string, patch: any) => ({ ...storedProfile(KEY_ID), ...patch }))
    const res = await PUT(itemReq({ name: 'Renamed embedder' }), itemCtx)
    expect(res.status).toBe(200)
    expect(releaseEmbeddingJobsAwaitingKey).not.toHaveBeenCalled()
  })
})
