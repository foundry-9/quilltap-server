/**
 * Embedding jobs that wait for an API key (#648).
 *
 * A backup leaves API keys out, so a restore into another instance brings
 * embedding profiles back without them. Every embedding job queued for such a
 * profile used to run, fail with "No API key found", and retry until DEAD. Now
 * a job whose profile needs a key and has none (by `resolveProfileApiKey`) is
 * written HELD with one info line, a job that finds the key gone when it runs
 * puts itself back held, and saving a key releases the held jobs.
 *
 * The queue, the handlers, the hold and the release are the real ones, and so
 * is the provider registry, filled with made-up plugins; the repositories are
 * a list the test can read.
 */

jest.mock('@/lib/logger', () => {
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(),
  }
  logger.child.mockReturnValue(logger)
  return { logger }
})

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

jest.mock('@/lib/help/help-doc-sync', () => ({
  syncHelpDocs: jest.fn(async () => ({ created: 0, updated: 0, unchanged: 0, deleted: 0, totalOnDisk: 0 })),
}))

import { enqueueEmbeddingGenerate, enqueueEmbeddingGenerateMany } from '@/lib/background-jobs/queue-service'
import { releaseEmbeddingJobsAwaitingKey } from '@/lib/background-jobs/embedding-key-hold'
import { handleEmbeddingGenerate } from '@/lib/background-jobs/handlers/embedding-generate'
import { handleEmbeddingReindexAll } from '@/lib/background-jobs/handlers/embedding-reindex'
import { ensureProcessorRunning } from '@/lib/background-jobs/processor'
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service'
import { getRepositories } from '@/lib/repositories/factory'
import { providerRegistry } from '@/lib/plugins/provider-registry'
import { logger } from '@/lib/logger'
import type { BackgroundJob } from '@/lib/schemas/types'
import { fakeRepositories } from '@/__tests__/helpers/fake-repositories'

/** A made-up embedding plugin, as far as the catalogue's key question reads one. */
function embeddingPlugin(providerName: string, requiresApiKey: boolean) {
  return {
    metadata: { providerName, displayName: providerName },
    config: { requiresApiKey, requiresBaseUrl: false },
  } as any
}

interface FakeProfile {
  id: string
  name: string
  provider: string
  apiKeyId: string | null
  isDefault: boolean
}

type FakeJob = Omit<BackgroundJob, 'id' | 'createdAt' | 'updatedAt'> & { id: string }

const OPEN_LINK = { id: 'link-1', relativePath: 'notes.md', allowEmbed: true }
const OPEN_STORE = { id: 'mount-1', mountType: 'database', enabled: true, conversionStatus: 'idle' }
const KEY_ID = 'key-1'
let profiles: Map<string, FakeProfile>
let keys: Map<string, { id: string; key_value: string; label?: string; isActive?: boolean }>
let jobs: FakeJob[]
let chunks: Map<string, { id: string; linkId: string; mountPointId: string; content: string; embedding: Float32Array | null }>

function profile(id: string, provider: string, apiKeyId: string | null = null): FakeProfile {
  const row = { id, name: `Profile ${id}`, provider, apiKeyId, isDefault: false }
  profiles.set(id, row)
  return row
}

function payload(entityId: string, profileId: string) {
  return { entityType: 'MOUNT_CHUNK' as const, entityId, profileId }
}

function jobsFor(entityId: string): FakeJob[] {
  return jobs.filter((job) => (job.payload as { entityId?: string }).entityId === entityId)
}

const infoMessages = () => jest.mocked(logger.info).mock.calls.map((call) => call[0] as string)
const heldLines = () => infoMessages().filter((message) => /held until/i.test(message))

beforeAll(async () => {
  await providerRegistry.initialize([
    embeddingPlugin('PAID_EMBED', true),
    embeddingPlugin('LOCAL_EMBED', false),
  ])
})

beforeEach(() => {
  jest.clearAllMocks()
  profiles = new Map()
  keys = new Map([[KEY_ID, { id: KEY_ID, key_value: 'sk-invented' }]])
  jobs = []
  chunks = new Map()

  jest.mocked(generateEmbeddingForUser).mockImplementation(async () => ({
    embedding: new Float32Array([0.1, 0.2, 0.3]),
    model: 'test-model',
    dimensions: 3,
    provider: 'TEST',
  }) as Awaited<ReturnType<typeof generateEmbeddingForUser>>)

  const matches = (job: FakeJob, query: Record<string, unknown>) =>
    Object.entries(query).every(([field, value]) => {
      if (field.startsWith('payload.')) {
        return (job.payload as Record<string, unknown>)[field.slice('payload.'.length)] === value
      }
      const actual = (job as unknown as Record<string, unknown>)[field]
      if (value && typeof value === 'object' && '$in' in (value as object)) {
        return ((value as { $in: unknown[] }).$in).includes(actual)
      }
      return actual === value
    })

  const every = (rows: unknown[]) => ({ rows, skipped: [] })
  const repos = {
    embeddingProfiles: {
      findById: jest.fn(async (id: string) => profiles.get(id) ?? null),
      findAll: jest.fn(async () => [...profiles.values()]),
      findDefault: jest.fn(async () => [...profiles.values()].find((row) => row.isDefault) ?? null),
      requireStillDefault: jest.fn(async () => undefined),
    },
    connections: {
      findApiKeyById: jest.fn(async (id: string) => keys.get(id) ?? null),
    },
    tfidfVocabularies: { findByProfileId: jest.fn(async () => null) },
    docMountChunks: {
      findById: jest.fn(async (id: string) => chunks.get(id) ?? null),
      updateEmbedding: jest.fn(async (id: string, embedding: Float32Array) => {
        const chunk = chunks.get(id)
        if (chunk) chunk.embedding = embedding
        return !!chunk
      }),
      readEveryOfMountPoint: jest.fn(async (mountPointId: string) =>
        every([...chunks.values()].filter((chunk) => chunk.mountPointId === mountPointId))),
    },
    // Every chunk is of a file that allows embedding.
    docMountFileLinks: {
      findEmbeddingFlagsWithUnread: jest.fn(async () => ({ links: [OPEN_LINK], unread: [] })),
    },
    docMountPoints: {
      findById: jest.fn(async () => OPEN_STORE),
      readEvery: jest.fn(async () => every([OPEN_STORE])),
    },
    helpDocs: { readEvery: jest.fn(async () => every([])), clearEmbeddings: jest.fn() },
    helpDocChunks: { clearEmbeddingsForDocs: jest.fn() },
    memories: { findDistinctCharacterIds: jest.fn(async () => []), readEveryOfCharacter: jest.fn(async () => every([])) },
    chats: { readEvery: jest.fn(async () => every([])) },
    conversationChunks: { readEveryOfChat: jest.fn(async () => every([])) },
    embeddingStatus: {
      markAsEmbedded: jest.fn(async () => undefined),
      markAsFailed: jest.fn(async () => undefined),
      markAllPendingByProfileId: jest.fn(async () => 0),
      listUnembeddableEntityIds: jest.fn(async () => new Set<string>()),
    },
    backgroundJobs: {
      findAbsorbers: jest.fn(async (
        type: string,
        statuses: readonly string[],
        scope: { payloadField?: string; payloadValue?: string; payloadValues?: readonly string[] } = {},
      ) => jobs.filter((job) =>
        job.type === type
        && statuses.includes(job.status)
        && (!scope.payloadField || (scope.payloadValues ?? [scope.payloadValue]).includes((job.payload as Record<string, string>)[scope.payloadField])))),
      create: jest.fn(async (row: Omit<FakeJob, 'id'>) => {
        const job = { ...row, id: `job-${jobs.length + 1}` }
        jobs.push(job)
        return job
      }),
      createBatch: jest.fn(async (rows: Omit<FakeJob, 'id'>[]) =>
        rows.map((row) => {
          const job = { ...row, id: `job-${jobs.length + 1}` }
          jobs.push(job)
          return job.id
        })),
      deleteByTypesAndStatuses: jest.fn(async (types: string[], statuses: string[]) => {
        const before = jobs.length
        jobs = jobs.filter((job) => !(types.includes(job.type) && statuses.includes(job.status)))
        return before - jobs.length
      }),
      markHeldReleasedForPayload: jest.fn(async (type: string, field: string, value: string) => {
        let released = 0
        for (const job of jobs) {
          if (matches(job, { type, status: 'HELD', [`payload.${field}`]: value })) {
            job.status = 'PENDING'
            released++
          }
        }
        return released
      }),
    },
  }
  jest.mocked(getRepositories).mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)
})

describe('enqueueing an embedding job', () => {
  it('writes it HELD, with one info line, when the profile needs a key and names none', async () => {
    profile('p-no-key', 'PAID_EMBED')
    const result = await enqueueEmbeddingGenerate(payload('chunk-1', 'p-no-key'))

    expect(result.isNew).toBe(true)
    expect(jobs).toHaveLength(1)
    expect(jobs[0].status).toBe('HELD')
    expect(heldLines()).toEqual(['[EmbeddingGenerate] Held until the embedding profile has an API key'])
    expect(logger.warn).not.toHaveBeenCalled()
    expect(logger.error).not.toHaveBeenCalled()
  })

  it('writes it HELD when the key the profile names is gone (a restore into another instance)', async () => {
    profile('p-gone-key', 'PAID_EMBED', 'key-from-another-instance')
    await enqueueEmbeddingGenerate(payload('chunk-1', 'p-gone-key'))
    expect(jobs.map((job) => job.status)).toEqual(['HELD'])
  })

  it('writes it PENDING for a provider that needs no key', async () => {
    profile('p-local', 'LOCAL_EMBED')
    await enqueueEmbeddingGenerate(payload('chunk-1', 'p-local'))
    expect(jobs.map((job) => job.status)).toEqual(['PENDING'])
    expect(heldLines()).toEqual([])
  })

  it('writes it PENDING when the profile has its key', async () => {
    profile('p-keyed', 'PAID_EMBED', KEY_ID)
    await enqueueEmbeddingGenerate(payload('chunk-1', 'p-keyed'))
    expect(jobs.map((job) => job.status)).toEqual(['PENDING'])
    expect(heldLines()).toEqual([])
  })

  it('collapses a second request for the same entity into the held job', async () => {
    profile('p-no-key', 'PAID_EMBED')
    const first = await enqueueEmbeddingGenerate(payload('chunk-1', 'p-no-key'))
    const second = await enqueueEmbeddingGenerate(payload('chunk-1', 'p-no-key'))
    expect(second).toEqual({ jobId: first.jobId, isNew: false })
    expect(jobs).toHaveLength(1)
    expect(heldLines()).toHaveLength(1)
  })

  it('holds only the entities of a batch whose profile lacks its key, in one info line', async () => {
    profile('p-no-key', 'PAID_EMBED')
    profile('p-keyed', 'PAID_EMBED', KEY_ID)
    const ids = await enqueueEmbeddingGenerateMany([
      payload('chunk-1', 'p-no-key'),
      payload('chunk-2', 'p-no-key'),
      payload('chunk-3', 'p-keyed'),
    ])

    expect(ids).toHaveLength(3)
    expect(jobsFor('chunk-1')[0].status).toBe('HELD')
    expect(jobsFor('chunk-2')[0].status).toBe('HELD')
    expect(jobsFor('chunk-3')[0].status).toBe('PENDING')
    expect(heldLines()).toHaveLength(1)

    // A second batch for the same entities adds nothing: the held jobs stand for them.
    expect(await enqueueEmbeddingGenerateMany([payload('chunk-1', 'p-no-key'), payload('chunk-2', 'p-no-key')])).toEqual([])
    expect(jobs).toHaveLength(3)
  })
})

describe('running an embedding job whose profile has no key', () => {
  it('puts the job back held instead of failing, so it is never retried to DEAD', async () => {
    profile('p-no-key', 'PAID_EMBED')
    chunks.set('chunk-1', { id: 'chunk-1', linkId: 'link-1', mountPointId: 'mount-1', content: 'Some text.', embedding: null })
    // Queued while the profile still had its key, then the key went away.
    const running = { id: 'job-running', type: 'EMBEDDING_GENERATE', status: 'PROCESSING', payload: payload('chunk-1', 'p-no-key'), priority: 0, attempts: 1, maxAttempts: 3 } as unknown as BackgroundJob

    // Resolving is what the dispatcher marks COMPLETED; a throw would be a retry.
    await expect(handleEmbeddingGenerate(running)).resolves.toBeUndefined()

    expect(generateEmbeddingForUser).not.toHaveBeenCalled()
    expect(getRepositories().embeddingStatus.markAsFailed).not.toHaveBeenCalled()
    expect(jobsFor('chunk-1').map((job) => job.status)).toEqual(['HELD'])
    expect(heldLines()).toHaveLength(1)
    expect(logger.error).not.toHaveBeenCalled()
  })

  it('embeds as before when the profile has its key', async () => {
    profile('p-keyed', 'PAID_EMBED', KEY_ID)
    chunks.set('chunk-1', { id: 'chunk-1', linkId: 'link-1', mountPointId: 'mount-1', content: 'Some text.', embedding: null })
    const running = { id: 'job-running', type: 'EMBEDDING_GENERATE', status: 'PROCESSING', payload: payload('chunk-1', 'p-keyed'), priority: 0, attempts: 1, maxAttempts: 3 } as unknown as BackgroundJob

    await handleEmbeddingGenerate(running)

    expect(generateEmbeddingForUser).toHaveBeenCalledWith('Some text.', 'p-keyed', { priority: 'background', strictProfile: true })
    expect(jobs).toEqual([])
  })
})

describe('a reindex for a profile with no key', () => {
  it('writes its fan-out HELD and removes the held jobs it supersedes', async () => {
    profile('p-no-key', 'PAID_EMBED').isDefault = true
    chunks.set('chunk-1', { id: 'chunk-1', linkId: 'link-1', mountPointId: 'mount-1', content: 'One.', embedding: null })
    chunks.set('chunk-2', { id: 'chunk-2', linkId: 'link-1', mountPointId: 'mount-1', content: 'Two.', embedding: null })
    await enqueueEmbeddingGenerate(payload('chunk-1', 'p-no-key'))
    jest.mocked(logger.info).mockClear()

    const reindex = { id: 'job-reindex', type: 'EMBEDDING_REINDEX_ALL', status: 'PROCESSING', payload: { profileId: 'p-no-key' }, priority: 0, attempts: 1, maxAttempts: 3 } as unknown as BackgroundJob
    await handleEmbeddingReindexAll(reindex)

    expect(jobs.map((job) => [(job.payload as { entityId: string }).entityId, job.status])).toEqual([
      ['chunk-1', 'HELD'],
      ['chunk-2', 'HELD'],
    ])
    expect(heldLines()).toEqual(['[EmbeddingReindexAll] Reindex jobs enqueued, held until the embedding profile has an API key'])
  })
})

describe('saving a key releases the held jobs', () => {
  it('moves the jobs of each profile that now has its key to PENDING, and leaves the rest held', async () => {
    const restored = profile('p-restored', 'PAID_EMBED', 'key-from-another-instance')
    profile('p-still-keyless', 'PAID_EMBED')
    await enqueueEmbeddingGenerateMany([payload('chunk-1', 'p-restored'), payload('chunk-2', 'p-restored')])
    await enqueueEmbeddingGenerate(payload('chunk-3', 'p-still-keyless'))
    expect(jobs.every((job) => job.status === 'HELD')).toBe(true)
    jest.mocked(ensureProcessorRunning).mockClear()

    // Nothing to release while no key is saved.
    expect(await releaseEmbeddingJobsAwaitingKey()).toBe(0)
    expect(ensureProcessorRunning).not.toHaveBeenCalled()

    // A key is entered for the provider, and association gives it to the profile.
    restored.apiKeyId = KEY_ID
    expect(await releaseEmbeddingJobsAwaitingKey()).toBe(2)

    expect(jobsFor('chunk-1')[0].status).toBe('PENDING')
    expect(jobsFor('chunk-2')[0].status).toBe('PENDING')
    expect(jobsFor('chunk-3')[0].status).toBe('HELD')
    expect(ensureProcessorRunning).toHaveBeenCalled()
  })

  it('holds the jobs of a profile whose key is switched off, and releases them when it is switched on', async () => {
    keys.set('key-off', { id: 'key-off', key_value: 'sk-invented', label: 'Work account', isActive: false })
    profile('p-off', 'PAID_EMBED', 'key-off')
    await enqueueEmbeddingGenerate(payload('chunk-1', 'p-off'))
    expect(jobs.map((job) => job.status)).toEqual(['HELD'])
    expect(await releaseEmbeddingJobsAwaitingKey()).toBe(0)

    keys.get('key-off')!.isActive = true
    expect(await releaseEmbeddingJobsAwaitingKey()).toBe(1)
    expect(jobs.map((job) => job.status)).toEqual(['PENDING'])
  })

  it('passes over a profile whose key cannot be read, and releases the others', async () => {
    const waiting = profile('p-unread', 'PAID_EMBED', 'key-from-another-instance')
    const restored = profile('p-restored', 'PAID_EMBED', 'key-from-another-instance')
    await enqueueEmbeddingGenerateMany([payload('chunk-1', 'p-unread'), payload('chunk-2', 'p-restored')])

    waiting.apiKeyId = 'key-unread'
    restored.apiKeyId = KEY_ID
    const broken = fakeRepositories()
    broken.failReads('connections', 'findApiKeyById')
    const repos = getRepositories()
    const read = repos.connections.findApiKeyById
    repos.connections.findApiKeyById = (id) => (id === 'key-unread' ? broken.container.connections.findApiKeyById(id) : read(id))

    expect(await releaseEmbeddingJobsAwaitingKey()).toBe(1)
    expect(jobsFor('chunk-1')[0].status).toBe('HELD')
    expect(jobsFor('chunk-2')[0].status).toBe('PENDING')
  })

  it('runs a released job to completion', async () => {
    const restored = profile('p-restored', 'PAID_EMBED')
    chunks.set('chunk-1', { id: 'chunk-1', linkId: 'link-1', mountPointId: 'mount-1', content: 'Some text.', embedding: null })
    await enqueueEmbeddingGenerate(payload('chunk-1', 'p-restored'))

    restored.apiKeyId = KEY_ID
    await releaseEmbeddingJobsAwaitingKey()
    const [released] = jobs
    await handleEmbeddingGenerate({ ...released, status: 'PROCESSING', attempts: 1 } as unknown as BackgroundJob)

    expect(generateEmbeddingForUser).toHaveBeenCalledTimes(1)
    expect(chunks.get('chunk-1')?.embedding).not.toBeNull()
  })
})
