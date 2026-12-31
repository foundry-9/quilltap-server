/**
 * Unit tests for the HELP_DOC and MOUNT_CHUNK entity type branches
 * of lib/background-jobs/handlers/embedding-generate.ts
 *
 * Covers:
 *  - HELP_DOC: document vector averaged from section vectors (never the
 *    whole text, which can exceed a provider's input ceiling — bug 168)
 *  - Not-found handling for HELP_DOC
 *  - Error propagation for HELP_DOC
 *  - Successful embedding generation and storage for MOUNT_CHUNK
 *  - Not-found handling for MOUNT_CHUNK
 *  - Error propagation for MOUNT_CHUNK
 *  - An unopened mount index fails the job instead of marking the chunk FAILED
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

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

jest.mock('@/lib/embedding/embedding-service', () => ({
  generateEmbeddingForUser: jest.fn(),
  // The real averaging, so the stored document vector is checked for what it is
  averageEmbeddings: jest.requireActual('@/lib/embedding/embedding-service').averageEmbeddings,
  EMBEDDING_MAX_CHARS: 128 * 1024,
}))

jest.mock('@/lib/memory/index-store', () => ({
  memoryIndex: { upsert: jest.fn().mockResolvedValue([]) },
  embeddingTextFor: jest.fn(() => 'memory text'),
  lexicalEmbeddingTextFor: jest.fn(() => 'memory text'),
}))

jest.mock('@/lib/database/backends/sqlite/mount-index-guard', () => ({
  requireMountIndexDb: jest.fn(() => ({})),
}))

import { handleEmbeddingGenerate } from '@/lib/background-jobs/handlers/embedding-generate'
import { getRepositories } from '@/lib/repositories/factory'
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service'
import { requireMountIndexDb } from '@/lib/database/backends/sqlite/mount-index-guard'
import type { BackgroundJob } from '@/lib/schemas/types'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'
import { useFakeRepositories, type FakeRepositories } from '../../../../helpers/fake-repositories'

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>
const mockGenerateEmbeddingForUser = generateEmbeddingForUser as jest.MockedFunction<typeof generateEmbeddingForUser>
const mockRequireMountIndexDb = requireMountIndexDb as jest.MockedFunction<typeof requireMountIndexDb>

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeJob(entityType: string, entityId: string = 'entity-1'): BackgroundJob {
  return {
    id: 'job-1',
    type: 'EMBEDDING_GENERATE',
    status: 'pending',
    payload: {
      entityType,
      entityId,
      profileId: 'profile-1',
    },
    priority: 0,
    attempts: 0,
    maxAttempts: 3,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  } as unknown as BackgroundJob
}

const fakeEmbedding = new Float32Array([0.1, 0.2, 0.3])
const embeddingResult = {
  embedding: fakeEmbedding,
  model: 'test-model',
  dimensions: 3,
  provider: 'TEST',
}

const OPEN_LINK = { id: 'link-1', relativePath: 'notes.md', allowEmbed: true }
const OPEN_STORE = { id: 'mp-1', mountType: 'database', enabled: true, conversionStatus: 'idle' }
const LIVE_PROFILE = { id: 'profile-1', provider: 'OPENAI', apiKeyId: 'key-1' }

function makeRepos(helpDocs = {}, docMountChunks = {}, embeddingStatus = {}, helpDocChunks = {}) {
  return {
    helpDocs: {
      findById: jest.fn(),
      updateEmbedding: jest.fn().mockResolvedValue(undefined),
      ...helpDocs,
    },
    helpDocChunks: {
      findByDocId: jest.fn().mockResolvedValue([]),
      updateEmbedding: jest.fn().mockResolvedValue(undefined),
      ...helpDocChunks,
    },
    docMountChunks: {
      findById: jest.fn(),
      updateEmbedding: jest.fn().mockResolvedValue(undefined),
      ...docMountChunks,
    },
    // The chunk's file allows embedding.
    docMountFileLinks: { findEmbeddingFlagsWithUnread: jest.fn().mockResolvedValue({ links: [OPEN_LINK], unread: [] }) },
    docMountPoints: { findById: jest.fn().mockResolvedValue(OPEN_STORE) },
    // The job's profile exists, is ready and has its key (an API profile with
    // a stored key, so the readiness and key guards both pass).
    embeddingProfiles: { findById: jest.fn().mockResolvedValue(LIVE_PROFILE) },
    connections: { findApiKeyById: jest.fn().mockResolvedValue({ id: 'key-1', key_value: 'sk-test' }) },
    tfidfVocabularies: { findByProfileId: jest.fn().mockResolvedValue(null) },
    backgroundJobs: { create: jest.fn(), findAbsorbers: jest.fn().mockResolvedValue([]) },
    embeddingStatus: {
      markAsEmbedded: jest.fn().mockResolvedValue(undefined),
      markAsFailed: jest.fn().mockResolvedValue(undefined),
      deleteByEntity: jest.fn().mockResolvedValue(1),
      ...embeddingStatus,
    },
    // Other repos that MEMORY/CONVERSATION_CHUNK branches need:
    memories: { findById: jest.fn(), updateForCharacter: jest.fn() },
    conversationChunks: { findById: jest.fn(), updateEmbedding: jest.fn() },
  }
}

// ---------------------------------------------------------------------------
// HELP_DOC tests
// ---------------------------------------------------------------------------

describe('handleEmbeddingGenerate — HELP_DOC entity type', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockGenerateEmbeddingForUser.mockResolvedValue(embeddingResult)
  })

  function chunkRow(id: string, chunkIndex: number, embedding: Float32Array | null = null) {
    return { id, docId: 'doc-1', chunkIndex, heading: `Section ${chunkIndex}`, content: `Body ${chunkIndex}.`, embedding }
  }

  it('stores the normalised mean of the section vectors as the document vector', async () => {
    const doc = { id: 'doc-1', title: 'Welcome', content: 'Hello world.' }
    const repos = makeRepos(
      { findById: jest.fn().mockResolvedValue(doc) },
      {},
      {},
      { findByDocId: jest.fn().mockResolvedValue([chunkRow('c0', 0), chunkRow('c1', 1)]) }
    )
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)
    mockGenerateEmbeddingForUser
      .mockResolvedValueOnce({ ...embeddingResult, embedding: new Float32Array([1, 0]) })
      .mockResolvedValueOnce({ ...embeddingResult, embedding: new Float32Array([0, 1]) })

    await handleEmbeddingGenerate(makeJob('HELP_DOC', 'doc-1'))

    // Each section is embedded under its title path; the whole text never is.
    expect(mockGenerateEmbeddingForUser).toHaveBeenCalledTimes(2)
    expect(mockGenerateEmbeddingForUser).toHaveBeenCalledWith(
      'Welcome › Section 0\n\nBody 0.',
      'profile-1',
      { priority: 'background', strictProfile: true }
    )
    expect(repos.helpDocChunks.updateEmbedding).toHaveBeenCalledWith('c0', new Float32Array([1, 0]))
    expect(repos.helpDocChunks.updateEmbedding).toHaveBeenCalledWith('c1', new Float32Array([0, 1]))

    const [docId, vector] = (repos.helpDocs.updateEmbedding as jest.Mock).mock.calls[0]
    expect(docId).toBe('doc-1')
    expect(vector[0]).toBeCloseTo(Math.SQRT1_2)
    expect(vector[1]).toBeCloseTo(Math.SQRT1_2)
    expect(repos.embeddingStatus.markAsEmbedded).toHaveBeenCalledWith(
      'HELP_DOC',
      'doc-1',
      'profile-1'
    )
  })

  it('embeds a document far larger than any provider input ceiling (bug 168)', async () => {
    const huge = Array.from({ length: 80 }, (_, i) =>
      `## Section ${i}\n\n${'Words about this setting and what it does. '.repeat(40)}`
    ).join('\n\n')
    const doc = { id: 'doc-1', title: 'Chat Settings', content: huge }
    const repos = makeRepos({ findById: jest.fn().mockResolvedValue(doc) })
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)
    mockGenerateEmbeddingForUser.mockResolvedValue({ ...embeddingResult, embedding: new Float32Array([0.6, 0.8]) })

    await handleEmbeddingGenerate(makeJob('HELP_DOC', 'doc-1'))

    // No stored rows yet, so the doc is sliced in memory — and no single call
    // carries more than a section's worth of text.
    const longest = Math.max(...mockGenerateEmbeddingForUser.mock.calls.map(([text]) => (text as string).length))
    expect(longest).toBeLessThan(huge.length / 10)
    expect(repos.helpDocChunks.updateEmbedding).not.toHaveBeenCalled()
    expect(repos.helpDocs.updateEmbedding).toHaveBeenCalledWith('doc-1', expect.any(Float32Array))
    expect(repos.embeddingStatus.markAsEmbedded).toHaveBeenCalled()
  })

  it('reuses stored section vectors and re-embeds those of another width', async () => {
    const doc = { id: 'doc-1', title: 'Welcome', content: 'Hello.' }
    const repos = makeRepos(
      { findById: jest.fn().mockResolvedValue(doc) },
      {},
      {},
      {
        findByDocId: jest.fn().mockResolvedValue([
          chunkRow('c0', 0, new Float32Array([1, 0])),        // current width, reused
          chunkRow('c1', 1),                                   // missing, embedded
          chunkRow('c2', 2, new Float32Array([1, 0, 0])),     // stale profile, re-embedded
        ]),
      }
    )
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)
    mockGenerateEmbeddingForUser.mockResolvedValue({ ...embeddingResult, embedding: new Float32Array([0, 1]) })

    await handleEmbeddingGenerate(makeJob('HELP_DOC', 'doc-1'))

    expect(mockGenerateEmbeddingForUser).toHaveBeenCalledTimes(2)
    expect(repos.helpDocChunks.updateEmbedding).not.toHaveBeenCalledWith('c0', expect.anything())
    expect(repos.helpDocChunks.updateEmbedding).toHaveBeenCalledWith('c2', new Float32Array([0, 1]))
    const [, vector] = (repos.helpDocs.updateEmbedding as jest.Mock).mock.calls[0]
    expect(vector).toHaveLength(2)
  })

  // After a restore onto an instance whose help pages were indexed under
  // another profile, every section still holds that profile's vector. The
  // partial reindex that repairs the mismatch clears nothing, so with no fresh
  // vector to compare with, the old ones were all reused and the page kept a
  // vector of the old width for good: the repair ran again at every start.
  it('re-embeds every section when all stored vectors are of another width than the profile states', async () => {
    const doc = { id: 'doc-1', title: 'Welcome', content: 'Hello.' }
    const repos = makeRepos(
      { findById: jest.fn().mockResolvedValue(doc) },
      {},
      {},
      {
        findByDocId: jest.fn().mockResolvedValue([
          chunkRow('c0', 0, new Float32Array([1, 0, 0, 0])),  // an earlier profile's width
          chunkRow('c1', 1, new Float32Array([0, 1, 0, 0])),  // the same
        ]),
      }
    )
    repos.embeddingProfiles.findById.mockResolvedValue({ ...LIVE_PROFILE, dimensions: 2 })
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)
    mockGenerateEmbeddingForUser.mockResolvedValue({ ...embeddingResult, embedding: new Float32Array([0, 1]) })

    await handleEmbeddingGenerate(makeJob('HELP_DOC', 'doc-1'))

    expect(mockGenerateEmbeddingForUser).toHaveBeenCalledTimes(2)
    expect(repos.helpDocChunks.updateEmbedding).toHaveBeenCalledWith('c0', new Float32Array([0, 1]))
    expect(repos.helpDocChunks.updateEmbedding).toHaveBeenCalledWith('c1', new Float32Array([0, 1]))
    const [, vector] = (repos.helpDocs.updateEmbedding as jest.Mock).mock.calls[0]
    expect(vector).toHaveLength(2)
  })

  it('goes by the truncated width when the profile truncates its vectors', async () => {
    const doc = { id: 'doc-1', title: 'Welcome', content: 'Hello.' }
    const repos = makeRepos(
      { findById: jest.fn().mockResolvedValue(doc) },
      {},
      {},
      {
        findByDocId: jest.fn().mockResolvedValue([
          chunkRow('c0', 0, new Float32Array([1, 0])),        // the truncated width, reused
          chunkRow('c1', 1, new Float32Array([1, 0, 0, 0])),  // the provider's full width, stale
        ]),
      }
    )
    repos.embeddingProfiles.findById.mockResolvedValue({ ...LIVE_PROFILE, dimensions: 4, truncateToDimensions: 2 })
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)
    mockGenerateEmbeddingForUser.mockResolvedValue({ ...embeddingResult, embedding: new Float32Array([0, 1]) })

    await handleEmbeddingGenerate(makeJob('HELP_DOC', 'doc-1'))

    expect(mockGenerateEmbeddingForUser).toHaveBeenCalledTimes(1)
    expect(repos.helpDocChunks.updateEmbedding).not.toHaveBeenCalledWith('c0', expect.anything())
    expect(repos.helpDocChunks.updateEmbedding).toHaveBeenCalledWith('c1', new Float32Array([0, 1]))
  })

  it('still reuses stored vectors when the profile states no width and nothing is freshly made', async () => {
    const doc = { id: 'doc-1', title: 'Welcome', content: 'Hello.' }
    const repos = makeRepos(
      { findById: jest.fn().mockResolvedValue(doc) },
      {},
      {},
      {
        findByDocId: jest.fn().mockResolvedValue([
          chunkRow('c0', 0, new Float32Array([1, 0, 0])),
          chunkRow('c1', 1, new Float32Array([0, 1, 0])),
        ]),
      }
    )
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    await handleEmbeddingGenerate(makeJob('HELP_DOC', 'doc-1'))

    expect(mockGenerateEmbeddingForUser).not.toHaveBeenCalled()
    const [, vector] = (repos.helpDocs.updateEmbedding as jest.Mock).mock.calls[0]
    expect(vector).toHaveLength(3)
  })

  function twoSectionDoc() {
    const doc = { id: 'doc-1', title: 'Welcome', content: 'Hello.' }
    const repos = makeRepos(
      { findById: jest.fn().mockResolvedValue(doc) },
      {},
      {},
      { findByDocId: jest.fn().mockResolvedValue([chunkRow('c0', 0), chunkRow('c1', 1)]) }
    )
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)
    return repos
  }

  function onAttempt(attempts: number): BackgroundJob {
    return { ...makeJob('HELP_DOC', 'doc-1'), attempts, maxAttempts: 3 } as BackgroundJob
  }

  it('retries the doc when a section fails transiently and attempts remain (#457)', async () => {
    const repos = twoSectionDoc()
    mockGenerateEmbeddingForUser
      .mockRejectedValueOnce(new Error('502 Bad Gateway'))
      .mockResolvedValueOnce({ ...embeddingResult, embedding: new Float32Array([0, 1]) })

    await expect(handleEmbeddingGenerate(onAttempt(1))).rejects.toThrow('502 Bad Gateway')

    // The throw discards this attempt's writes; the doc is not recorded as done.
    expect(repos.embeddingStatus.markAsEmbedded).not.toHaveBeenCalled()
  })

  it('keeps the sections that embedded when a transient failure hits the last attempt', async () => {
    const repos = twoSectionDoc()
    mockGenerateEmbeddingForUser
      .mockRejectedValueOnce(new Error('fetch failed'))
      .mockResolvedValueOnce({ ...embeddingResult, embedding: new Float32Array([0, 1]) })

    await handleEmbeddingGenerate(onAttempt(3))

    expect(repos.helpDocs.updateEmbedding).toHaveBeenCalledWith('doc-1', new Float32Array([0, 1]))
    expect(repos.embeddingStatus.markAsEmbedded).toHaveBeenCalled()
  })

  it('still embeds the document when one section fails permanently, without a retry', async () => {
    const repos = twoSectionDoc()
    mockGenerateEmbeddingForUser
      .mockRejectedValueOnce(new Error('input exceeds the context length'))
      .mockResolvedValueOnce({ ...embeddingResult, embedding: new Float32Array([0, 1]) })

    await handleEmbeddingGenerate(onAttempt(1))

    expect(repos.helpDocs.updateEmbedding).toHaveBeenCalledWith('doc-1', new Float32Array([0, 1]))
    expect(repos.embeddingStatus.markAsEmbedded).toHaveBeenCalled()
  })

  it('drops the status row and returns when HELP_DOC is not found (#702)', async () => {
    const repos = makeRepos({ findById: jest.fn().mockResolvedValue(null) })
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    await handleEmbeddingGenerate(makeJob('HELP_DOC', 'missing-doc'))

    expect(mockGenerateEmbeddingForUser).not.toHaveBeenCalled()
    expect(repos.embeddingStatus.deleteByEntity).toHaveBeenCalledWith('HELP_DOC', 'missing-doc')
    expect(repos.embeddingStatus.markAsFailed).not.toHaveBeenCalled()
  })

  it('drops the status row and returns when the MEMORY is gone (#702)', async () => {
    const repos = makeRepos({})
    repos.memories.findById.mockResolvedValue(null)
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    await handleEmbeddingGenerate(makeJob('MEMORY', 'retired-memory'))

    expect(mockGenerateEmbeddingForUser).not.toHaveBeenCalled()
    expect(repos.embeddingStatus.deleteByEntity).toHaveBeenCalledWith('MEMORY', 'retired-memory')
    expect(repos.embeddingStatus.markAsFailed).not.toHaveBeenCalled()
  })

  it('marks status as failed and rethrows when the last attempt fails for HELP_DOC', async () => {
    const doc = { id: 'doc-1', title: 'Welcome', content: 'Hello.' }
    const repos = makeRepos({ findById: jest.fn().mockResolvedValue(doc) })
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    const embeddingError = new Error('Embedding API unavailable')
    mockGenerateEmbeddingForUser.mockRejectedValue(embeddingError)

    await expect(handleEmbeddingGenerate(onAttempt(3))).rejects.toThrow(
      'Embedding API unavailable'
    )
    expect(repos.embeddingStatus.markAsFailed).toHaveBeenCalledWith(
      'HELP_DOC',
      'doc-1',
      'profile-1',
      'Embedding API unavailable'
    )
    expect(repos.helpDocs.updateEmbedding).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// MOUNT_CHUNK tests
// ---------------------------------------------------------------------------

describe('handleEmbeddingGenerate — MOUNT_CHUNK entity type', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockGenerateEmbeddingForUser.mockResolvedValue(embeddingResult)
  })

  it('generates and stores embedding for a found MOUNT_CHUNK', async () => {
    const chunk = {
      id: 'chunk-1',
      mountPointId: 'mp-1',
      content: 'Chapter content here.',
    }
    const repos = makeRepos({}, { findById: jest.fn().mockResolvedValue(chunk) })
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    await handleEmbeddingGenerate(makeJob('MOUNT_CHUNK', 'chunk-1'))

    expect(mockGenerateEmbeddingForUser).toHaveBeenCalledWith(
      chunk.content,
      'profile-1',
      { priority: 'background', strictProfile: true }
    )
    expect(repos.docMountChunks.updateEmbedding).toHaveBeenCalledWith('chunk-1', fakeEmbedding, { expectedTextHash: expect.any(String) })
    expect(repos.embeddingStatus.markAsEmbedded).toHaveBeenCalledWith(
      'MOUNT_CHUNK',
      'chunk-1',
      'profile-1'
    )
  })

  it('drops the status row and returns when MOUNT_CHUNK is not found (#624)', async () => {
    const repos = makeRepos({}, { findById: jest.fn().mockResolvedValue(null) })
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    await handleEmbeddingGenerate(makeJob('MOUNT_CHUNK', 'missing-chunk'))

    expect(mockGenerateEmbeddingForUser).not.toHaveBeenCalled()
    expect(repos.embeddingStatus.deleteByEntity).toHaveBeenCalledWith('MOUNT_CHUNK', 'missing-chunk')
    expect(repos.embeddingStatus.markAsFailed).not.toHaveBeenCalled()
  })

  it('throws without marking FAILED when the mount index is not open yet', async () => {
    // findById answers null on a read failure; before the guard, a job that ran
    // ahead of the child's mount-index connection recorded a live chunk as
    // "not found", and no reconcile retries a FAILED chunk.
    mockRequireMountIndexDb.mockImplementationOnce(() => {
      throw new Error('Mount index database not initialized')
    })
    const repos = makeRepos({}, { findById: jest.fn().mockResolvedValue(null) })
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    await expect(handleEmbeddingGenerate(makeJob('MOUNT_CHUNK', 'chunk-1'))).rejects.toThrow(
      'Mount index database not initialized'
    )
    expect(repos.docMountChunks.findById).not.toHaveBeenCalled()
    expect(repos.embeddingStatus.markAsFailed).not.toHaveBeenCalled()
  })

  it('skips an empty/whitespace MOUNT_CHUNK without calling the provider or retrying', async () => {
    const chunk = { id: 'chunk-empty', mountPointId: 'mp-1', content: '   \n  \t ' }
    const repos = makeRepos({}, { findById: jest.fn().mockResolvedValue(chunk) })
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    // Empty input is deterministically unembeddable (and triggers NaN on some
    // models) — it must be marked failed and skipped, never sent to the
    // provider and never rethrown (which would retry to DEAD).
    await expect(
      handleEmbeddingGenerate(makeJob('MOUNT_CHUNK', 'chunk-empty'))
    ).resolves.toBeUndefined()

    expect(mockGenerateEmbeddingForUser).not.toHaveBeenCalled()
    expect(repos.embeddingStatus.markAsFailed).toHaveBeenCalledWith(
      'MOUNT_CHUNK',
      'chunk-empty',
      'profile-1',
      expect.stringContaining('Empty input')
    )
    expect(repos.docMountChunks.updateEmbedding).not.toHaveBeenCalled()
  })

  it('marks failed but does NOT rethrow on a deterministic (NaN) error for MOUNT_CHUNK', async () => {
    const chunk = { id: 'chunk-1', mountPointId: 'mp-1', content: 'Some content.' }
    const repos = makeRepos({}, { findById: jest.fn().mockResolvedValue(chunk) })
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    // A NaN/over-context error will recur on every retry, so it must be marked
    // failed and dropped — not rethrown (which would retry it to DEAD).
    mockGenerateEmbeddingForUser.mockRejectedValue(
      new Error('Ollama embedding failed: failed to encode response: json: unsupported value: NaN')
    )

    await expect(
      handleEmbeddingGenerate(makeJob('MOUNT_CHUNK', 'chunk-1'))
    ).resolves.toBeUndefined()
    expect(repos.embeddingStatus.markAsFailed).toHaveBeenCalledWith(
      'MOUNT_CHUNK',
      'chunk-1',
      'profile-1',
      expect.stringContaining('NaN')
    )
    expect(repos.docMountChunks.updateEmbedding).not.toHaveBeenCalled()
  })

  it.each([
    'NanoGPT embedding failed: Rate limit exceeded',
    'NanoGPT embedding failed: The operation was aborted due to timeout',
    'NanoGPT embedding failed: fetch failed',
    'OpenAI embedding failed: Service down for maintenance',
    'Azure embedding failed: tenant quota, try later',
  ])('retries a passing failure whose message only holds the letters "nan": %s', async (message) => {
    const chunk = { id: 'chunk-1', mountPointId: 'mp-1', content: 'Some content.' }
    const repos = makeRepos({}, { findById: jest.fn().mockResolvedValue(chunk) })
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)
    mockGenerateEmbeddingForUser.mockRejectedValue(new Error(message))

    await expect(handleEmbeddingGenerate(makeJob('MOUNT_CHUNK', 'chunk-1'))).rejects.toThrow(message)
  })

  it.each([
    'NanoGPT returned a non-finite (NaN/Inf) embedding',
    'Out of range float values are not JSON compliant: nan',
  ])('does not retry a vector that is not a number: %s', async (message) => {
    const chunk = { id: 'chunk-1', mountPointId: 'mp-1', content: 'Some content.' }
    const repos = makeRepos({}, { findById: jest.fn().mockResolvedValue(chunk) })
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)
    mockGenerateEmbeddingForUser.mockRejectedValue(new Error(message))

    await expect(handleEmbeddingGenerate(makeJob('MOUNT_CHUNK', 'chunk-1'))).resolves.toBeUndefined()
  })

  it('marks status as failed and rethrows when the last attempt fails for MOUNT_CHUNK', async () => {
    const chunk = { id: 'chunk-1', mountPointId: 'mp-1', content: 'Some content.' }
    const repos = makeRepos({}, { findById: jest.fn().mockResolvedValue(chunk) })
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    const embeddingError = new Error('Provider timeout')
    mockGenerateEmbeddingForUser.mockRejectedValue(embeddingError)

    await expect(handleEmbeddingGenerate({ ...makeJob('MOUNT_CHUNK', 'chunk-1'), attempts: 3 })).rejects.toThrow(
      'Provider timeout'
    )
    expect(repos.embeddingStatus.markAsFailed).toHaveBeenCalledWith(
      'MOUNT_CHUNK',
      'chunk-1',
      'profile-1',
      'Provider timeout'
    )
    expect(repos.docMountChunks.updateEmbedding).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// When a failure is marked (L072)
// ---------------------------------------------------------------------------

describe.each(['MEMORY', 'CONVERSATION_CHUNK', 'HELP_DOC', 'MOUNT_CHUNK'])(
  'handleEmbeddingGenerate — when a failed %s is marked as failed',
  (entityType) => {
    let markAsFailed: FakeRepositories['mocks']['embeddingStatus']['markAsFailed']

    beforeEach(() => {
      jest.clearAllMocks()
      const { mocks } = useFakeRepositories({
        helpDocs: { findById: async () => ({ id: 'entity-1', title: 'T', content: 'C' }) as never },
        helpDocChunks: { findByDocId: async () => [] },
        docMountChunks: { findById: async () => ({ id: 'entity-1', mountPointId: 'mp-1', content: 'C' }) as never },
        docMountFileLinks: { findEmbeddingFlagsWithUnread: async () => ({ links: [OPEN_LINK], unread: [] }) },
        docMountPoints: { findById: async () => OPEN_STORE as never },
        conversationChunks: { findById: async () => ({ id: 'entity-1', content: 'C', interchangeIndex: 0 }) as never },
        memories: { findById: async () => ({ id: 'entity-1', characterId: 'char-1', summary: 'S', content: 'C' }) as never },
        chats: { getMessages: async () => [] },
        embeddingProfiles: { findById: async () => LIVE_PROFILE as never },
        connections: { findApiKeyById: async () => ({ id: 'key-1', key_value: 'sk-test' }) as never },
        embeddingStatus: { markAsFailed: async () => null },
      })
      markAsFailed = mocks.embeddingStatus.markAsFailed
    })

    const onAttempt = (attempts: number) => ({ ...makeJob(entityType), attempts, maxAttempts: 3 }) as BackgroundJob

    it.each([1, 2])('not on attempt %i of 3 of a failure that may pass', async (attempts) => {
      mockGenerateEmbeddingForUser.mockRejectedValue(new Error('the request timed out'))
      await expect(handleEmbeddingGenerate(onAttempt(attempts))).rejects.toThrow('the request timed out')
      expect(markAsFailed).not.toHaveBeenCalled()
    })

    it('on the last attempt of one, and the job still fails', async () => {
      mockGenerateEmbeddingForUser.mockRejectedValue(new Error('the request timed out'))
      await expect(handleEmbeddingGenerate(onAttempt(3))).rejects.toThrow('the request timed out')
      expect(markAsFailed).toHaveBeenCalledWith(entityType, 'entity-1', 'profile-1', 'the request timed out')
    })

    it('at once when it can never pass, and the job completes', async () => {
      mockGenerateEmbeddingForUser.mockRejectedValue(new Error('input exceeds the context length'))
      await expect(handleEmbeddingGenerate(onAttempt(1))).resolves.toBeUndefined()
      expect(markAsFailed).toHaveBeenCalledTimes(1)
    })
  },
)

// ---------------------------------------------------------------------------
// Routing tests — ensure entity type dispatch works correctly
// ---------------------------------------------------------------------------

describe('handleEmbeddingGenerate — entity type routing', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockGenerateEmbeddingForUser.mockResolvedValue(embeddingResult)
  })

  it('routes HELP_DOC to the help doc handler (uses helpDocs repository)', async () => {
    const doc = { id: 'doc-1', title: 'T', content: 'C' }
    const repos = makeRepos({ findById: jest.fn().mockResolvedValue(doc) })
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    await handleEmbeddingGenerate(makeJob('HELP_DOC', 'doc-1'))

    expect(repos.helpDocs.findById).toHaveBeenCalledWith('doc-1')
    expect(repos.docMountChunks.findById).not.toHaveBeenCalled()
  })

  it('routes MOUNT_CHUNK to the mount chunk handler (uses docMountChunks repository)', async () => {
    const chunk = { id: 'chunk-1', mountPointId: 'mp-1', content: 'C' }
    const repos = makeRepos({}, { findById: jest.fn().mockResolvedValue(chunk) })
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    await handleEmbeddingGenerate(makeJob('MOUNT_CHUNK', 'chunk-1'))

    expect(repos.docMountChunks.findById).toHaveBeenCalledWith('chunk-1')
    expect(repos.helpDocs.findById).not.toHaveBeenCalled()
  })

  it('throws for an unsupported entity type', async () => {
    const repos = makeRepos()
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    await expect(handleEmbeddingGenerate(makeJob('UNSUPPORTED_TYPE', 'entity-1'))).rejects.toThrow(
      /unsupported entity type/i
    )
  })
})

// ---------------------------------------------------------------------------
// Stale jobs — the job's embedding profile no longer exists
// ---------------------------------------------------------------------------

describe('handleEmbeddingGenerate — a job whose embedding profile was deleted', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockGenerateEmbeddingForUser.mockResolvedValue(embeddingResult)
  })

  // A fresh instance queues help-doc jobs against its own Built-in profile; a
  // replace-mode restore deletes that profile before they run. The jobs are
  // stale: they complete quietly, never embed under another profile, and
  // leave no FAILED status row behind ("Indexing: 26 failed").
  it.each(['HELP_DOC', 'MOUNT_CHUNK', 'CONVERSATION_CHUNK', 'MEMORY'])(
    'completes a %s job without embedding, failing or retrying',
    async (entityType) => {
      const repos = makeRepos(
        { findById: jest.fn().mockResolvedValue({ id: 'entity-1', title: 'T', content: 'C' }) },
        { findById: jest.fn().mockResolvedValue({ id: 'entity-1', mountPointId: 'mp-1', content: 'C' }) },
      )
      repos.conversationChunks.findById.mockResolvedValue({ id: 'entity-1', content: 'C', interchangeIndex: 0 })
      repos.memories.findById.mockResolvedValue({ id: 'entity-1', characterId: 'char-1', summary: 'S', content: 'C' })
      repos.embeddingProfiles.findById.mockResolvedValue(null)
      mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

      await expect(handleEmbeddingGenerate(makeJob(entityType, 'entity-1'))).resolves.toBeUndefined()

      expect(repos.embeddingProfiles.findById).toHaveBeenCalledWith('profile-1')
      expect(mockGenerateEmbeddingForUser).not.toHaveBeenCalled()
      expect(repos.embeddingStatus.markAsFailed).not.toHaveBeenCalled()
      expect(repos.embeddingStatus.markAsEmbedded).not.toHaveBeenCalled()
      expect(repos.backgroundJobs.create).not.toHaveBeenCalled()
      expect(repos.helpDocs.findById).not.toHaveBeenCalled()
      expect(repos.docMountChunks.findById).not.toHaveBeenCalled()
      expect(repos.conversationChunks.findById).not.toHaveBeenCalled()
      expect(repos.memories.findById).not.toHaveBeenCalled()
    }
  )

  it('embeds a live profile\'s job under that profile only (no fallback to the default)', async () => {
    const chunk = { id: 'chunk-1', mountPointId: 'mp-1', content: 'Chapter content here.' }
    const repos = makeRepos({}, { findById: jest.fn().mockResolvedValue(chunk) })
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)

    await handleEmbeddingGenerate(makeJob('MOUNT_CHUNK', 'chunk-1'))

    for (const [, profileId, opts] of mockGenerateEmbeddingForUser.mock.calls) {
      expect(profileId).toBe('profile-1')
      expect(opts).toEqual(expect.objectContaining({ strictProfile: true }))
    }
    expect(mockGenerateEmbeddingForUser).toHaveBeenCalledTimes(1)
  })
})
