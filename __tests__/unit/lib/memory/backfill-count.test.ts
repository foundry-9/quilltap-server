/** Jobs that were queued are not reported as a failure because the rows still to do could not be counted. */

import { enqueueEmbeddingGenerateMany } from '@/lib/background-jobs/queue-service'
import { withStrictRepositoryFailures as asAfterTheFlip } from '@/lib/database/repositories/strict-failures'
import { enqueueMissingEmbeddings } from '@/lib/memory/index-store/backfill'
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'

jest.unmock('@/lib/embedding/embedding-service')
jest.mock('@/lib/background-jobs/queue-service', () => ({ enqueueEmbeddingGenerateMany: jest.fn() }))

let repos: FakeRepositories

beforeEach(() => {
  jest.mocked(enqueueEmbeddingGenerateMany).mockReset().mockResolvedValue(['job-1'])
  repos = useFakeRepositories({
    memories: { findIdsWithoutEmbedding: async () => [{ id: 'm1', characterId: 'c1' }], countWithoutEmbedding: async () => 3 },
    embeddingProfiles: { findDefault: async () => ({ id: 'profile-1' }) as never },
  })
})

it('queues nothing when the count fails', async () => {
  repos.failReads('memories', 'countWithoutEmbedding')
  await expect(asAfterTheFlip(() => enqueueMissingEmbeddings({ userId: 'u', limit: 10 }))).rejects.toMatchObject({ code: 'READ_FAILED' })
  expect(enqueueEmbeddingGenerateMany).not.toHaveBeenCalled()
})

it('counts the rows just queued among those still to do', async () => {
  await expect(enqueueMissingEmbeddings({ userId: 'u', limit: 10 })).resolves.toEqual({ status: 'ok', enqueued: 1, remaining: 3 })
})
