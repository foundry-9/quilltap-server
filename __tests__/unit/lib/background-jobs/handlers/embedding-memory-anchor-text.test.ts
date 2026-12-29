/**
 * Bug 204: the background re-embed (EMBEDDING_GENERATE for a MEMORY) and the
 * BUILTIN vocabulary refit must build a memory's text through
 * `embeddingTextFor`, the builder the gate and the create paths use —
 * anchor line (when / place) included. The refit fits on that text as the
 * BUILTIN path embeds it, i.e. through `lexicalEmbeddingText`, which leaves
 * the anchor line out (builtin-tfidf-memory-tuning §2).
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
  averageEmbeddings: jest.fn(),
  EMBEDDING_MAX_CHARS: 128 * 1024,
}))

// The real text builder; only the index's row/cache write is stubbed.
jest.mock('@/lib/memory/index-store/memory-index', () => ({
  memoryIndex: { upsert: jest.fn(async (_c: string, entries: unknown[]) => entries) },
}))

jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueEmbeddingReindexAll: jest.fn().mockResolvedValue(undefined),
}))

import { handleEmbeddingGenerate } from '@/lib/background-jobs/handlers/embedding-generate'
import { handleEmbeddingRefit } from '@/lib/background-jobs/handlers/embedding-refit'
import { getRepositories } from '@/lib/repositories/factory'
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service'
import { embeddedMemoryHash } from '@/lib/database/embedded-text-hash'
import { embeddingTextFor, memoryIndex, LEXICAL_TEXT_SHAPE_VERSION } from '@/lib/memory/index-store'
import type { BackgroundJob } from '@/lib/schemas/types'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>
const mockGenerate = generateEmbeddingForUser as jest.MockedFunction<typeof generateEmbeddingForUser>

const anchoredMemory = {
  id: 'mem-1',
  characterId: 'char-1',
  summary: 'Lighthouse picnic',
  content: 'We ate sandwiches at the lighthouse.',
  occurredAt: '2026-07-14T12:00:00.000Z',
  narrativeTime: null,
  entities: ['Gullhaven'],
}

function job(type: string, payload: Record<string, unknown>): BackgroundJob {
  return {
    id: 'job-1',
    type,
    status: 'PROCESSING',
    payload,
    priority: 0,
    attempts: 0,
    maxAttempts: 3,
    createdAt: '2026-10-12T00:00:00.000Z',
    updatedAt: '2026-10-12T00:00:00.000Z',
  } as unknown as BackgroundJob
}

describe('bug 204 — background memory embeds carry the anchor line', () => {
  beforeEach(() => jest.clearAllMocks())

  it('EMBEDDING_GENERATE embeds embeddingTextFor(memory), anchor line included, and writes through memoryIndex', async () => {
    mockGenerate.mockResolvedValue({ embedding: new Float32Array([1, 0]), dimensions: 2 } as never)
    mockGetRepositories.mockReturnValue({
      memories: {
        findById: jest.fn().mockResolvedValue(anchoredMemory),
        updateForCharacter: jest.fn().mockResolvedValue(anchoredMemory),
      },
      embeddingProfiles: { findById: jest.fn().mockResolvedValue({ id: 'p-1', provider: 'OPENAI', apiKeyId: 'key-1' }) },
      connections: { findApiKeyById: jest.fn().mockResolvedValue({ id: 'key-1', key_value: 'sk-test' }) },
      embeddingStatus: {
        markAsEmbedded: jest.fn().mockResolvedValue(undefined),
        markAsFailed: jest.fn().mockResolvedValue(undefined),
      },
    } as never)

    await handleEmbeddingGenerate(job('EMBEDDING_GENERATE', { entityType: 'MEMORY', entityId: 'mem-1', profileId: 'p-1' }))

    const expected = embeddingTextFor(anchoredMemory)
    expect(expected).toContain('place: Gullhaven')
    // The canonical text, plus the anchor-free text a lexical profile embeds instead.
    expect(mockGenerate).toHaveBeenCalledWith(expected, 'p-1', {
      priority: 'background',
      strictProfile: true,
      lexicalText: 'Lighthouse picnic\n\nWe ate sandwiches at the lighthouse.',
    })
    // The vector lands through the index (row + cache), which takes the tier from the row.
    expect(memoryIndex.upsert).toHaveBeenCalledWith('char-1', [
      {
        id: 'mem-1',
        embedding: new Float32Array([1, 0]),
        // Only onto the row as it was read (#907).
        expectedTextHash: embeddedMemoryHash(anchoredMemory),
      },
    ])
  })

  it('EMBEDDING_REFIT fits the vocabulary on the BUILTIN text: canonical text, anchor line left out', async () => {
    const upsertByProfileId = jest.fn().mockResolvedValue(undefined)
    mockGetRepositories.mockReturnValue({
      embeddingProfiles: { findById: jest.fn().mockResolvedValue({ id: 'p-1', provider: 'BUILTIN' }) },
      // The corpus is every memory by the characters that hold one — the same
      // corpus the refit policy counts — not the user's readable characters.
      characters: { findAll: jest.fn().mockResolvedValue([]) },
      memories: {
        findDistinctCharacterIds: jest.fn().mockResolvedValue(['char-1']),
        readEveryOfCharacter: jest.fn().mockResolvedValue({ rows: [anchoredMemory], skipped: [] }),
      },
      helpDocs: { readEvery: jest.fn().mockResolvedValue({ rows: [], skipped: [] }) },
      tfidfVocabularies: { upsertByProfileId },
    } as never)

    await handleEmbeddingRefit(job('EMBEDDING_REFIT', { profileId: 'p-1', triggerReindex: false }))

    // Summary and content words are fitted; the words that appear only in
    // the anchor line are not, because the BUILTIN path never embeds it.
    const saved = upsertByProfileId.mock.calls[0][1] as { vocabulary: string }
    const terms = JSON.stringify(JSON.parse(saved.vocabulary))
    expect(terms).toContain('"sandwich"')
    expect(terms).not.toContain('"gullhaven"')
    expect(terms).not.toContain('"place"')
    // Stamped with the text shape it was fitted on, so the policy stops asking.
    expect(upsertByProfileId.mock.calls[0][1]).toMatchObject({ textShapeVersion: LEXICAL_TEXT_SHAPE_VERSION })
  })
})
