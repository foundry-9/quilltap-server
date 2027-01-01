/**
 * The two searches by meaning that a person runs, `POST
 * /api/v1/mount-points?action=semantic-search` and `GET /api/v1/photos?q=`,
 * when the query cannot be embedded: the answer says that the embedding failed,
 * and why. The real embedding service and the real middleware run; the
 * provider plugin is the stand-in that fails.
 */

jest.unmock('@/lib/embedding/embedding-service')

jest.mock('@/lib/auth/session')
jest.mock('@/lib/repositories/factory')
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true,
    waitForReady: async () => true,
    getPhase: () => 'ready',
    isPepperResolved: () => true,
    getPepperState: () => 'resolved',
    isLockedMode: () => false,
    getStartupStop: () => null,
  },
}))
jest.mock('@/lib/plugins/provider-registry', () => ({
  providerRegistry: { createEmbeddingProvider: jest.fn(), getProvider: jest.fn() },
}))
jest.mock('@/lib/mount-index/document-search', () => ({ searchDocumentChunks: jest.fn() }))

import { getServerSession } from '@/lib/auth/session'
import { searchDocumentChunks } from '@/lib/mount-index/document-search'
import { providerRegistry } from '@/lib/plugins/provider-registry'
import { POST } from '@/server/routes/v1/mount-points/route'
import { GET as listPhotos } from '@/server/routes/v1/photos/route'
import { useFakeRepositories, type FakeRepositories } from '../../../../../helpers/fake-repositories'

const HARBOR = { id: 'mp-1', name: 'Harbor', enabled: true, storeType: 'documents', mountType: 'database' }
let repos: FakeRepositories

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: 'user-1' } } as never)
  jest.mocked(providerRegistry.getProvider).mockReturnValue({ config: { requiresApiKey: true } } as never)
  repos = useFakeRepositories({
    users: { findById: async () => ({ id: 'user-1' }) as never },
    embeddingProfiles: {
      findDefault: async () => ({ id: 'p-1', name: 'Default', provider: 'OPENAI', apiKeyId: 'key-1', modelName: 'm' }) as never,
    },
    connections: { findApiKeyById: async () => ({ key_value: 'made-up' }) as never },
    docMountPoints: {
      findReadable: async () => [HARBOR] as never,
      findReadableWithUnread: async () => ({ stores: [HARBOR], unread: [] }) as never,
    },
    characters: { findArchivedVaultIds: async () => [] },
    docMountFileLinks: {
      findByMountPointId: async () =>
        [{ id: 'link-1', relativePath: 'photos/lighthouse.webp', sha256: 'a'.repeat(64), createdAt: '2026-11-01T00:00:00.000Z' }] as never,
    },
  })
})

const search = (scope: object = {}) =>
  POST(
    new Request('http://localhost/api/v1/mount-points?action=semantic-search', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'the lighthouse', ...scope }),
    }),
  )

const providerThat = (generateEmbedding: () => Promise<unknown>) =>
  jest.mocked(providerRegistry.createEmbeddingProvider).mockReturnValue({ generateEmbedding } as never)

const searchPhotos = () => listPhotos(new Request('http://localhost/api/v1/photos?q=lighthouse'))

it.each([
  ['the document search', () => search()],
  ['the photo search', searchPhotos],
])('%s answers EMBEDDING_FAILED with the reason when the provider fails', async (_what, run) => {
  providerThat(async () => {
    throw new Error('429 quota exceeded')
  })

  const response = await run()

  expect({ status: response.status, body: await response.json() }).toEqual({
    status: 400,
    body: { error: 'Embedding failed for provider OPENAI: 429 quota exceeded', code: 'EMBEDDING_FAILED' },
  })
  expect(searchDocumentChunks).not.toHaveBeenCalled()
})

describe('what the document search leaves out because it could not be read', () => {
  beforeEach(() => {
    providerThat(async () => ({ embedding: [1, 0, 0], model: 'm', dimensions: 3 }))
    jest.mocked(searchDocumentChunks).mockResolvedValue([])
  })
  const answerOf = async (scope?: object) => {
    const response = await search(scope)
    return { status: response.status, body: await response.json() }
  }

  it('is not mentioned when everything was read, and every enabled store is searched', async () => {
    const { status, body } = await answerOf()
    expect(status).toBe(200)
    expect(body).not.toHaveProperty('unreadStores')
    expect(body).not.toHaveProperty('vaultsUnread')
    expect(searchDocumentChunks).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ mountPointIds: ['mp-1'] }))
  })

  it('counts the stores whose rows are damaged', async () => {
    repos.mocks.docMountPoints.findReadableWithUnread.mockResolvedValue({ stores: [HARBOR], unread: ['mp-2'] } as never)
    expect(await answerOf()).toMatchObject({ status: 200, body: { results: [], unreadStores: 1 } })
  })

  it('says that no vault was searched when the archived characters cannot be told apart', async () => {
    repos.failReads('characters', 'findArchivedVaultIds')
    expect(await answerOf()).toMatchObject({ status: 200, body: { results: [], vaultsUnread: true } })
  })

  it.each([
    ['stores', { mountPointIds: ['mp-9'] }],
    ['no store', { mountPointIds: [] }],
    ['a project', { projectId: 'p-9' }],
  ])('is not asked about when the search names %s', async (_what, scope) => {
    repos.failReads('characters', 'findArchivedVaultIds')
    const { status, body } = await answerOf(scope)
    expect(status).toBe(200)
    expect(body).not.toHaveProperty('vaultsUnread')
    expect(searchDocumentChunks).toHaveBeenCalledWith(expect.anything(), expect.objectContaining(scope))
    expect(repos.mocks.docMountPoints.findReadableWithUnread).not.toHaveBeenCalled()
  })
})
