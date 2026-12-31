/**
 * Unit tests for lib/mount-index/embedding-scheduler.ts
 *
 * Tests that enqueueEmbeddingJobsForMountPoint correctly identifies
 * un-embedded chunks and enqueues jobs for them.
 */

import { describe, it, expect, beforeEach } from '@jest/globals'

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: jest.fn(() => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  })),
}))

jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueEmbeddingGenerate: jest.fn(),
  enqueueEmbeddingGenerateMany: jest.fn(),
}))

import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler'
import { getRepositories } from '@/lib/repositories/factory'
import { enqueueEmbeddingGenerate, enqueueEmbeddingGenerateMany } from '@/lib/background-jobs/queue-service'
import type { DocMountPoint } from '@/lib/schemas/mount-index.types'
import type { EmbeddingProfile, User } from '@/lib/schemas/types'
import { useFakeRepositories } from '../../../helpers/fake-repositories'

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>
const mockEnqueueMany = jest.mocked(enqueueEmbeddingGenerateMany)
/** The chunks a job was asked for, in order. */
const askedFor = () => mockEnqueueMany.mock.calls.flatMap(([payloads]) => payloads.map((payload) => payload.entityId))

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const OPEN_STORE = { id: 'mp-1', mountType: 'database', enabled: true, conversionStatus: 'idle' }

function makeChunk(id: string, hasEmbedding: boolean, linkId = 'link-1') {
  return {
    id,
    mountPointId: 'mp-1',
    fileId: 'file-1',
    linkId,
    chunkIndex: 0,
    content: 'Some content.',
    embedding: hasEmbedding ? [0.1, 0.2, 0.3] : null,
  }
}

/** A link row with just the fields the scheduler reads. */
function makeLink(id: string, allowEmbed: boolean) {
  return { id, relativePath: `${id}.md`, allowEmbed }
}

function makeRepos(
  chunks: ReturnType<typeof makeChunk>[],
  profiles: { id: string; name: string; isDefault: boolean }[] = [
    { id: 'profile-1', name: 'Default', isDefault: true },
  ],
  users: { id: string }[] = [{ id: 'user-1' }],
  links: ReturnType<typeof makeLink>[] = [makeLink('link-1', true)]
) {
  return {
    docMountChunks: {
      // The pass asks for the unembedded chunks' ids only, as the repository answers.
      findUnembeddedByMountPointId: jest.fn().mockResolvedValue(
        chunks
          .filter(chunk => !chunk.embedding || chunk.embedding.length === 0)
          .map(chunk => ({ id: chunk.id, linkId: chunk.linkId }))
      ),
      clearEmbeddingsByLinkId: jest.fn().mockResolvedValue(0),
    },
    docMountFileLinks: {
      findEmbeddingFlagsWithUnread: jest.fn().mockResolvedValue({ links, unread: [] }),
    },
    docMountPoints: { findById: jest.fn().mockResolvedValue(OPEN_STORE) },
    embeddingProfiles: {
      findAll: jest.fn().mockResolvedValue(profiles),
    },
    users: {
      findAll: jest.fn().mockResolvedValue(users),
    },
    embeddingStatus: { findFailures: jest.fn(async () => []) },
    backgroundJobs: { findAbsorbers: jest.fn(async () => []) },
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('enqueueEmbeddingJobsForMountPoint', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockEnqueueMany.mockImplementation(async (payloads) => payloads.map((payload) => `job-${payload.entityId}`))
  })

  it('returns 0 when all chunks already have embeddings', async () => {
    const repos = makeRepos([makeChunk('chunk-1', true), makeChunk('chunk-2', true)])
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    const count = await enqueueEmbeddingJobsForMountPoint('mp-1')

    expect(count).toBe(0)
    expect(mockEnqueueMany).not.toHaveBeenCalled()
  })

  it('returns 0 when there are no chunks at all', async () => {
    const repos = makeRepos([])
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    const count = await enqueueEmbeddingJobsForMountPoint('mp-1')

    expect(count).toBe(0)
    expect(mockEnqueueMany).not.toHaveBeenCalled()
  })

  it('returns 0 and skips enqueueing when no embedding profile exists', async () => {
    const repos = makeRepos([makeChunk('chunk-1', false)], [])
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    const count = await enqueueEmbeddingJobsForMountPoint('mp-1')

    expect(count).toBe(0)
    expect(mockEnqueueMany).not.toHaveBeenCalled()
  })

  it('returns 0 and skips enqueueing when no user exists', async () => {
    const repos = makeRepos(
      [makeChunk('chunk-1', false)],
      [{ id: 'profile-1', name: 'Default', isDefault: true }],
      []
    )
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    const count = await enqueueEmbeddingJobsForMountPoint('mp-1')

    expect(count).toBe(0)
    expect(mockEnqueueMany).not.toHaveBeenCalled()
  })

  it('enqueues jobs for each un-embedded chunk', async () => {
    const repos = makeRepos([
      makeChunk('chunk-1', false),
      makeChunk('chunk-2', false),
      makeChunk('chunk-3', false),
    ])
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    const count = await enqueueEmbeddingJobsForMountPoint('mp-1')

    expect(count).toBe(3)
    expect(askedFor()).toEqual(['chunk-1', 'chunk-2', 'chunk-3'])
    expect(mockEnqueueMany).toHaveBeenCalledTimes(1)
  })

  it('only enqueues jobs for un-embedded chunks, skipping already-embedded ones', async () => {
    const repos = makeRepos([
      makeChunk('chunk-1', true),   // already embedded
      makeChunk('chunk-2', false),  // needs embedding
      makeChunk('chunk-3', true),   // already embedded
      makeChunk('chunk-4', false),  // needs embedding
    ])
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    const count = await enqueueEmbeddingJobsForMountPoint('mp-1')

    expect(count).toBe(2)
    expect(askedFor()).toEqual(['chunk-2', 'chunk-4'])
  })

  it('passes the correct payload to the queue', async () => {
    const repos = makeRepos([makeChunk('chunk-abc', false)])
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    await enqueueEmbeddingJobsForMountPoint('mp-1')

    expect(mockEnqueueMany.mock.calls[0][0]).toEqual([
      { entityType: 'MOUNT_CHUNK', entityId: 'chunk-abc', profileId: 'profile-1' },
    ])
  })

  it('uses the default embedding profile', async () => {
    const profiles = [
      { id: 'non-default', name: 'Other', isDefault: false },
      { id: 'default-profile', name: 'Default', isDefault: true },
    ]
    const repos = makeRepos([makeChunk('chunk-1', false)], profiles)
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    await enqueueEmbeddingJobsForMountPoint('mp-1')

    expect(mockEnqueueMany.mock.calls[0][0]).toEqual([expect.objectContaining({ profileId: 'default-profile' })])
  })

  it('skips enqueueing when no profile is marked default — never an arbitrary one', async () => {
    // Everything embedded must use the same (default) profile; embedding
    // under whichever profile happens to sort first would silently mix
    // vector spaces. With no default, chunks wait for the startup reconcile.
    const profiles = [
      { id: 'first-profile', name: 'First', isDefault: false },
      { id: 'second-profile', name: 'Second', isDefault: false },
    ]
    const repos = makeRepos([makeChunk('chunk-1', false)], profiles)
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    const enqueued = await enqueueEmbeddingJobsForMountPoint('mp-1')

    expect(enqueued).toBe(0)
    expect(mockEnqueueMany).not.toHaveBeenCalled()
  })

  it('counts only the jobs the queue took', async () => {
    mockEnqueueMany.mockResolvedValue([])

    const repos = makeRepos([makeChunk('chunk-1', false), makeChunk('chunk-2', false)])
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    expect(await enqueueEmbeddingJobsForMountPoint('mp-1')).toBe(0)
    expect(mockEnqueueMany).toHaveBeenCalledTimes(1)
  })

  it('goes on with the next batch when one cannot be queued', async () => {
    mockEnqueueMany.mockRejectedValueOnce(new Error('Queue service unavailable'))

    const repos = makeRepos(Array.from({ length: 501 }, (_, i) => makeChunk(`chunk-${i}`, false)))
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    expect(await enqueueEmbeddingJobsForMountPoint('mp-1')).toBe(1)
    expect(mockEnqueueMany.mock.calls.map(([payloads]) => payloads.length)).toEqual([500, 1])
  })

  it('asks one by one in a job, where a later request sees only jobs made so', async () => {
    const role = process.env.QUILLTAP_JOB_CHILD
    process.env.QUILLTAP_JOB_CHILD = '1'
    jest.mocked(enqueueEmbeddingGenerate)
      .mockResolvedValueOnce({ jobId: 'job-1', isNew: false })
      .mockResolvedValueOnce({ jobId: 'job-2', isNew: true })
    useFakeRepositories({
      docMountChunks: {
        findUnembeddedByMountPointId: async () => [{ id: 'chunk-1', linkId: 'link-1' }, { id: 'chunk-2', linkId: 'link-1' }],
      },
      docMountFileLinks: { findEmbeddingFlagsWithUnread: async () => ({ links: [makeLink('link-1', true)], unread: [] }) },
      docMountPoints: { findById: async () => OPEN_STORE as DocMountPoint },
      embeddingProfiles: { findAll: async () => [{ id: 'profile-1', name: 'Default', isDefault: true } as EmbeddingProfile] },
      users: { findAll: async () => [{ id: 'user-1' } as User] },
      embeddingStatus: { findFailures: async () => [] },
      backgroundJobs: { findAbsorbers: async () => [] },
    })
    try {
      expect(await enqueueEmbeddingJobsForMountPoint('mp-1')).toBe(1)
    } finally {
      if (role === undefined) delete process.env.QUILLTAP_JOB_CHILD
      else process.env.QUILLTAP_JOB_CHILD = role
    }
    expect(jest.mocked(enqueueEmbeddingGenerate).mock.calls.map(([payload]) => payload.entityId)).toEqual(['chunk-1', 'chunk-2'])
    expect(mockEnqueueMany).not.toHaveBeenCalled()
  })

  // -------------------------------------------------------------------------
  // Per-document `embed:false` policy (allowEmbed === false on the link row)
  // -------------------------------------------------------------------------

  it('does not enqueue chunks whose link is embed:false', async () => {
    const repos = makeRepos(
      [
        makeChunk('blocked-1', false, 'link-blocked'),
        makeChunk('blocked-2', false, 'link-blocked'),
      ],
      undefined,
      undefined,
      [makeLink('link-blocked', false)]
    )
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    const count = await enqueueEmbeddingJobsForMountPoint('mp-1')

    expect(count).toBe(0)
    expect(mockEnqueueMany).not.toHaveBeenCalled()
  })

  it('erases existing embeddings for an embed:false link', async () => {
    const repos = makeRepos(
      [makeChunk('embedded-1', true, 'link-blocked')],
      undefined,
      undefined,
      [makeLink('link-blocked', false)]
    )
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    await enqueueEmbeddingJobsForMountPoint('mp-1')

    expect(repos.docMountChunks.clearEmbeddingsByLinkId).toHaveBeenCalledWith('link-blocked')
  })

  it('enqueues allowed-link chunks while skipping blocked-link chunks (mixed)', async () => {
    const repos = makeRepos(
      [
        makeChunk('ok-1', false, 'link-ok'),
        makeChunk('blocked-1', false, 'link-blocked'),
        makeChunk('ok-2', false, 'link-ok'),
      ],
      undefined,
      undefined,
      [makeLink('link-ok', true), makeLink('link-blocked', false)]
    )
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    const count = await enqueueEmbeddingJobsForMountPoint('mp-1')

    expect(count).toBe(2)
    expect(askedFor()).toEqual(['ok-1', 'ok-2'])
    // The blocked link's vectors are scrubbed even though its chunks weren't enqueued.
    expect(repos.docMountChunks.clearEmbeddingsByLinkId).toHaveBeenCalledWith('link-blocked')
  })
})
