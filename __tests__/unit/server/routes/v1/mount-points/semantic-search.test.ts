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
import { useFakeRepositories } from '../../../../../helpers/fake-repositories'

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: 'user-1' } } as never)
  jest.mocked(providerRegistry.getProvider).mockReturnValue({ config: { requiresApiKey: true } } as never)
  useFakeRepositories({
    users: { findById: async () => ({ id: 'user-1' }) as never },
    embeddingProfiles: {
      findDefault: async () => ({ id: 'p-1', name: 'Default', provider: 'OPENAI', apiKeyId: 'key-1', modelName: 'm' }) as never,
    },
    connections: { findApiKeyById: async () => ({ key_value: 'made-up' }) as never },
    docMountPoints: {
      findEnabled: async () => [{ id: 'mp-1', name: 'Harbor', enabled: true, storeType: 'documents', mountType: 'database' }] as never,
    },
    docMountFileLinks: {
      findByMountPointId: async () =>
        [{ id: 'link-1', relativePath: 'photos/lighthouse.webp', sha256: 'a'.repeat(64), createdAt: '2026-11-01T00:00:00.000Z' }] as never,
    },
  })
})

const search = () =>
  POST(
    new Request('http://localhost/api/v1/mount-points?action=semantic-search', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'the lighthouse' }),
    }),
  )

const providerThat = (generateEmbedding: () => Promise<unknown>) =>
  jest.mocked(providerRegistry.createEmbeddingProvider).mockReturnValue({ generateEmbedding } as never)

const searchPhotos = () => listPhotos(new Request('http://localhost/api/v1/photos?q=lighthouse'))

it.each([
  ['the document search', search],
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
