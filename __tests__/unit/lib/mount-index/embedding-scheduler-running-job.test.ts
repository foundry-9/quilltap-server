/**
 * A document-store chunk is embedded once, however many passes ask for it.
 *
 * Every write to a store ends in `enqueueEmbeddingJobsForMountPoint`, which
 * asks for a job for every chunk in the store that has no vector yet. A job
 * is claimed within a millisecond of being queued, and its chunk keeps a
 * NULL vector until the provider has answered. So when two documents in one
 * store were written a few milliseconds apart, the second write's pass found
 * the first write's chunks still without a vector and their jobs already
 * running, queued a second job for each, and the provider was called twice
 * for the same text.
 *
 * The scheduler, the queue and the job handler here are the real ones; only
 * the repositories and the provider are stand-ins. The queue is a list the
 * test can claim jobs from, as the dispatcher does.
 */

import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler'
import { handleEmbeddingGenerate } from '@/lib/background-jobs/handlers/embedding-generate'
import { getRepositories } from '@/lib/repositories/factory'
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service'
import type { BackgroundJob } from '@/lib/schemas/types'

jest.mock('@/lib/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => ({
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    })),
  },
}))

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: jest.fn(() => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  })),
}))

jest.mock('@/lib/background-jobs/processor', () => ({
  ensureProcessorRunning: jest.fn(),
}))

jest.mock('@/lib/embedding/embedding-service', () => ({
  generateEmbeddingForUser: jest.fn(),
  averageEmbeddings: jest.fn(),
  EMBEDDING_MAX_CHARS: 128 * 1024,
}))

jest.mock('@/lib/memory/index-store', () => ({
  memoryIndex: { upsert: jest.fn() },
  embeddingTextFor: jest.fn(),
  lexicalEmbeddingTextFor: jest.fn(),
}))

jest.mock('@/lib/database/backends/sqlite/mount-index-guard', () => ({
  requireMountIndexDb: jest.fn(() => ({})),
}))

jest.mock('@/lib/themes/drafts/location', () => ({
  themeDraftPathTester: jest.fn(async () => () => false),
}))

const MOUNT = 'mount-1'
// A paid provider's profile with its key: one without would be held for a key (#648).
const PROFILE = { id: 'profile-1', name: 'Paid provider', isDefault: true, provider: 'OPENAI', apiKeyId: 'key-1' }

interface FakeChunk {
  id: string
  linkId: string
  mountPointId: string
  chunkIndex: number
  content: string
  embedding: Float32Array | null
}

type FakeJob = Omit<BackgroundJob, 'id' | 'createdAt' | 'updatedAt'> & { id: string }

let chunks: Map<string, FakeChunk>
let jobs: FakeJob[]

/** A chunk as the indexer leaves it: text, and no vector yet. */
function addChunk(id: string, linkId: string, content: string): void {
  chunks.set(id, { id, linkId, mountPointId: MOUNT, chunkIndex: 0, content, embedding: null })
}

/** The dispatcher's claim: every job waiting in the queue starts running. */
function claimQueuedJobs(): void {
  for (const job of jobs) {
    if (job.status === 'PENDING') job.status = 'PROCESSING'
  }
}

/** Run every job the queue holds through the real handler, then finish it. */
async function runJobs(): Promise<void> {
  for (const job of jobs) {
    if (job.status !== 'PROCESSING' && job.status !== 'PENDING') continue
    await handleEmbeddingGenerate(job as unknown as BackgroundJob)
    job.status = 'COMPLETED'
  }
}

function jobsFor(chunkId: string): FakeJob[] {
  return jobs.filter(job => (job.payload as { entityId?: string }).entityId === chunkId)
}

beforeEach(() => {
  jest.clearAllMocks()
  chunks = new Map()
  jobs = []

  jest.mocked(generateEmbeddingForUser).mockImplementation(async () => ({
    embedding: new Float32Array([0.1, 0.2, 0.3]),
    model: 'test-model',
    dimensions: 3,
    provider: 'TEST',
  }) as Awaited<ReturnType<typeof generateEmbeddingForUser>>)

  const repos = {
    docMountFileLinks: {
      findEmbeddingFlagsWithUnread: jest.fn(async (_store: string, { linkId }: { linkId?: string } = {}) => ({
        links: [
          { id: 'link-a', allowEmbed: true, relativePath: 'a.md' },
          { id: 'link-b', allowEmbed: true, relativePath: 'b.md' },
        ].filter(link => linkId === undefined || link.id === linkId),
        unread: [],
      })),
    },
    docMountPoints: {
      findById: jest.fn(async () => ({ id: MOUNT, mountType: 'database', enabled: true, conversionStatus: 'idle' })),
    },
    docMountChunks: {
      findUnembeddedByMountPointId: jest.fn(async (mountPointId: string) =>
        [...chunks.values()]
          .filter(chunk => chunk.mountPointId === mountPointId && !chunk.embedding)
          .map(chunk => ({ id: chunk.id, linkId: chunk.linkId }))),
      clearEmbeddingsByLinkId: jest.fn(async () => 0),
      findById: jest.fn(async (id: string) => chunks.get(id) ?? null),
      updateEmbedding: jest.fn(async (id: string, embedding: Float32Array) => {
        const chunk = chunks.get(id)
        if (!chunk) return false
        chunk.embedding = embedding
        return true
      }),
    },
    embeddingProfiles: {
      findAll: jest.fn(async () => [PROFILE]),
      findById: jest.fn(async () => PROFILE),
    },
    embeddingStatus: {
      markAsEmbedded: jest.fn(async () => undefined),
      markAsFailed: jest.fn(async () => undefined),
      findFailures: jest.fn(async () => []),
    },
    connections: { findApiKeyById: jest.fn(async () => ({ id: 'key-1', key_value: 'sk-test' })) },
    users: { findAll: jest.fn(async () => [{ id: 'user-1' }]) },
    backgroundJobs: {
      // Filtered by type, status and payload field, as the repository does.
      findAbsorbers: jest.fn(async (
        type: string,
        statuses: readonly string[],
        scope: { payloadField?: string; payloadValue?: string; payloadValues?: readonly string[] } = {},
      ) => jobs.filter(job =>
        job.type === type
        && statuses.includes(job.status)
        && (!scope.payloadField || (scope.payloadValues ?? [scope.payloadValue]).includes((job.payload as Record<string, string>)[scope.payloadField])))),
      createBatch: jest.fn(async (rows: Array<Omit<FakeJob, 'id'>>) => rows.map((row) => {
        const job = { ...row, id: `job-${jobs.length + 1}` }
        jobs.push(job)
        return job.id
      })),
      create: jest.fn(async (row: Omit<FakeJob, 'id'>) => {
        const job = { ...row, id: `job-${jobs.length + 1}` }
        jobs.push(job)
        return job
      }),
    },
  }
  jest.mocked(getRepositories).mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)
})

describe('two writes to one store, a few milliseconds apart', () => {
  it('calls the provider once for each chunk when the second pass finds the first pass\'s jobs running', async () => {
    // Two documents were just rewritten; each has one new chunk.
    addChunk('chunk-a', 'link-a', 'Text of document A.')
    addChunk('chunk-b', 'link-b', 'Text of document B.')

    // The first write's pass queues both, and the dispatcher claims them.
    expect(await enqueueEmbeddingJobsForMountPoint(MOUNT)).toBe(2)
    claimQueuedJobs()

    // The second write's pass: both chunks still have no vector.
    expect(await enqueueEmbeddingJobsForMountPoint(MOUNT)).toBe(0)

    expect(jobsFor('chunk-a')).toHaveLength(1)
    expect(jobsFor('chunk-b')).toHaveLength(1)

    await runJobs()

    const embedded = jest.mocked(generateEmbeddingForUser).mock.calls.map(call => call[0])
    expect(embedded.sort()).toEqual(['Text of document A.', 'Text of document B.'])
    expect(chunks.get('chunk-a')?.embedding).not.toBeNull()
    expect(chunks.get('chunk-b')?.embedding).not.toBeNull()
  })

  it('still queues a chunk that arrives while another chunk\'s job is running', async () => {
    addChunk('chunk-a', 'link-a', 'Text of document A.')
    await enqueueEmbeddingJobsForMountPoint(MOUNT)
    claimQueuedJobs()

    addChunk('chunk-b', 'link-b', 'Text of document B.')
    expect(await enqueueEmbeddingJobsForMountPoint(MOUNT)).toBe(1)

    expect(jobsFor('chunk-a')).toHaveLength(1)
    expect(jobsFor('chunk-b')).toHaveLength(1)
  })

  it('asks again for a chunk whose job gave up, so a request a running job absorbed is never lost', async () => {
    addChunk('chunk-a', 'link-a', 'Text of document A.')
    await enqueueEmbeddingJobsForMountPoint(MOUNT)
    claimQueuedJobs()
    expect(await enqueueEmbeddingJobsForMountPoint(MOUNT)).toBe(0)

    // The running job fails for good and writes no vector.
    jobs[0].status = 'DEAD'

    // The next pass over the store works from the chunks, not from the
    // requests made earlier: the chunk has no vector, so it is queued again.
    expect(await enqueueEmbeddingJobsForMountPoint(MOUNT)).toBe(1)
    expect(jobsFor('chunk-a')).toHaveLength(2)
  })
})
