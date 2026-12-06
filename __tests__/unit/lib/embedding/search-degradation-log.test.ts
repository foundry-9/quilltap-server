/**
 * #460: a search that degrades on an embedding dimension mismatch warns with
 * "re-apply the profile" only for genuine drift. While a re-embed is queued or
 * running the mismatch is expected, so it logs at debug instead.
 */

jest.mock('@/lib/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn().mockReturnThis(),
  },
}))
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))

import {
  isEmbeddingReindexInProgress,
  logEmbeddingSearchDegraded,
  resetEmbeddingReindexProbeForTests,
} from '@/lib/embedding/search-degradation-log'
import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>
const warn = logger.warn as jest.Mock
const debug = logger.debug as jest.Mock

function unfinishedReembedJobs(count: number | Error) {
  const countFn = count instanceof Error ? jest.fn().mockRejectedValue(count) : jest.fn().mockResolvedValue(count)
  mockGetRepositories.mockReturnValue({ backgroundJobs: { count: countFn } } as unknown as ReturnType<typeof getRepositories>)
  return countFn
}

// The embedding service is mapped to a mock in Jest, so the error is built
// with the real class's message (the helper also recognises it by message).
const mismatch = new Error(
  'Embedding dimension mismatch (document chunk search): query is 1024-d, stored is 1536-d. ' +
  'The active embedding profile differs from the on-disk corpus. Re-apply the embedding profile to migrate stored vectors.',
)

describe('logEmbeddingSearchDegraded', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    resetEmbeddingReindexProbeForTests()
  })

  it('logs a mismatch at debug while a re-embed is in progress', async () => {
    const countFn = unfinishedReembedJobs(12)

    await logEmbeddingSearchDegraded('Knowledge tier search failed, skipping tier', { tier: 'character' }, { error: mismatch })

    expect(warn).not.toHaveBeenCalled()
    expect(debug).toHaveBeenCalledWith(
      expect.stringContaining('a re-embed is in progress'),
      expect.objectContaining({ tier: 'character', error: expect.stringContaining('dimension mismatch') }),
    )
    expect(countFn).toHaveBeenCalledWith(expect.objectContaining({
      type: { $in: ['EMBEDDING_REINDEX_ALL', 'EMBEDDING_REFIT', 'EMBEDDING_GENERATE'] },
    }))
  })

  it('warns on a mismatch when nothing is re-embedding (genuine drift)', async () => {
    unfinishedReembedJobs(0)

    await logEmbeddingSearchDegraded('Document search failed', {}, { error: mismatch })

    expect(warn).toHaveBeenCalledWith('Document search failed', expect.objectContaining({
      error: expect.stringContaining('Re-apply the embedding profile'),
    }))
  })

  it('warns on an unrelated failure even during a re-embed', async () => {
    const countFn = unfinishedReembedJobs(5)

    await logEmbeddingSearchDegraded('Document search failed', {}, { error: new Error('database is locked') })

    expect(warn).toHaveBeenCalledWith('Document search failed', expect.objectContaining({ error: 'database is locked' }))
    expect(countFn).not.toHaveBeenCalled()
  })

  it('treats an unanswerable probe as no re-embed, so drift is never hidden', async () => {
    unfinishedReembedJobs(new Error('no database'))

    expect(await isEmbeddingReindexInProgress()).toBe(false)
  })

  it('reuses one answer for a burst of searches', async () => {
    const countFn = unfinishedReembedJobs(3)

    await isEmbeddingReindexInProgress()
    await isEmbeddingReindexInProgress()

    expect(countFn).toHaveBeenCalledTimes(1)
  })
})
