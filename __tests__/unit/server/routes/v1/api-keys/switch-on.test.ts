/**
 * PUT and POST `?action=test` on `/api/v1/api-keys/[id]` and the key's switch:
 * switching a key on starts the embedding jobs that waited for one, as a new
 * value does, and a key that is switched off is not sent anywhere, its own
 * test included.
 */

import { useFakeRepositories, type FakeRepositories } from '@/__tests__/helpers/fake-repositories'
import { getServerSession } from '@/lib/auth/session'
import { releaseEmbeddingJobsAwaitingKey } from '@/lib/background-jobs/embedding-key-hold'
import { providerRegistry } from '@/lib/plugins/provider-registry'
import type { ApiKey } from '@/lib/schemas/types'
import { POST, PUT } from '@/server/routes/v1/api-keys/[id]/route'

jest.mock('@/lib/plugins/loader', () => ({
  PLUGIN_CHOICES_RETRY_MS: 5_000,
  isPluginSystemInitialized: jest.fn(() => true),
  initializePlugins: jest.fn(),
}))
jest.mock('@/lib/background-jobs/embedding-key-hold', () => ({ releaseEmbeddingJobsAwaitingKey: jest.fn(async () => 0) }))

const stored = {
  id: 'k', provider: 'ACME', label: 'Work account', key_value: 'not-a-real-key', isActive: false,
  createdAt: '2026-12-12T00:00:00.000Z', updatedAt: '2026-12-12T00:00:00.000Z',
} as unknown as ApiKey

const URL_OF_KEY = 'http://localhost:3000/api/v1/api-keys/k'
const params = { params: Promise.resolve({ id: 'k' }) }
const put = (body: object) => PUT(new Request(URL_OF_KEY, { method: 'PUT', body: JSON.stringify(body) }), params)
const test = () => POST(new Request(`${URL_OF_KEY}?action=test`, { method: 'POST' }), params)

const validateApiKey = jest.fn(async () => true)
let repos: FakeRepositories

beforeEach(async () => {
  jest.clearAllMocks()
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: 'user-1' } } as never)
  await providerRegistry.initialize([
    { metadata: { providerName: 'ACME', displayName: 'Acme' }, config: { requiresApiKey: true, requiresBaseUrl: false }, validateApiKey },
  ] as never)
  repos = useFakeRepositories({
    users: { findById: async () => ({ id: 'user-1' }) as never },
    connections: {
      findApiKeyById: async () => stored,
      updateApiKey: async (_id, patch) => ({ ...stored, ...patch }),
      recordApiKeyUsage: async () => stored,
    },
  })
})

afterAll(() => providerRegistry.initialize([]))

it('starts the waiting embedding jobs when the key is switched on', async () => {
  const answer = await put({ isActive: true })
  expect(answer.status).toBe(200)
  expect((await answer.json()).apiKey.isActive).toBe(true)
  expect(repos.mocks.connections.updateApiKey).toHaveBeenCalledWith('k', { isActive: true })
  expect(releaseEmbeddingJobsAwaitingKey).toHaveBeenCalledTimes(1)
})

it('starts nothing for a key switched off or given another label', async () => {
  await put({ isActive: false })
  await put({ label: 'Spare' })
  expect(releaseEmbeddingJobsAwaitingKey).not.toHaveBeenCalled()
})

it('does not send a key that is off, even to test it', async () => {
  const answer = await test()
  expect(answer.status).toBe(400)
  expect((await answer.json()).error).toBe('The API key "Work account" is switched off. Switch it on to test it.')
  expect(validateApiKey).not.toHaveBeenCalled()

  repos.mocks.connections.findApiKeyById.mockResolvedValue({ ...stored, isActive: true })
  expect((await test()).status).toBe(200)
  expect(validateApiKey).toHaveBeenCalledTimes(1)
})
