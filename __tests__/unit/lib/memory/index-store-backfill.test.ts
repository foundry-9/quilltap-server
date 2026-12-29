/**
 * Unit tests for the memory index backfill (`lib/memory/index-store/backfill.ts`)
 * Tests the vector-index rebuild and the conditional write of the inline
 * backfill (#907). (Creation moved to `lib/memory/admission`,
 * tested in admission-admit.test.ts; deletion to `lib/memory/retire.ts`; the
 * hand edit to `updateMemory`, tested in update-memory.test.ts.)
 */

import { describe, it, expect, beforeEach, jest, afterEach } from '@jest/globals'

import { embeddedMemoryHash } from '@/lib/database/embedded-text-hash'
import { setMemoryIndexChildListener } from '@/lib/memory/index-store/child-cache'

// Mock dependencies before imports
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

jest.mock('@/lib/embedding/embedding-service', () => ({
  generateEmbeddingForUser: jest.fn(),
  EmbeddingError: class EmbeddingError extends Error {
    constructor(message: string) {
      super(message)
      this.name = 'EmbeddingError'
    }
  },
  cosineSimilarity: jest.fn(),
}))

jest.mock('@/lib/memory/index-store/memory-index', () => ({
  memoryIndex: {
    search: jest.fn(),
    shape: jest.fn(),
    upsert: jest.fn(),
    indexInserted: jest.fn(),
    setTier: jest.fn(),
    remove: jest.fn(),
    reload: jest.fn(),
    reloadAll: jest.fn(),
    entries: jest.fn(),
  },
}))

jest.mock('@/lib/logger', () => {
  const childLogger = {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }
  return {
    logger: {
      info: jest.fn(),
      debug: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      child: jest.fn().mockReturnValue(childLogger),
    },
  }
})

// Get mocked modules
const repositoriesMock = jest.requireMock('@/lib/repositories/factory') as {
  getRepositories: jest.Mock
}
const embeddingMock = jest.requireMock('@/lib/embedding/embedding-service') as {
  generateEmbeddingForUser: jest.Mock
  EmbeddingError: typeof Error
  cosineSimilarity: jest.Mock
}
const indexMock = jest.requireMock('@/lib/memory/index-store/memory-index') as {
  memoryIndex: Record<'search' | 'shape' | 'upsert' | 'indexInserted' | 'setTier' | 'reload' | 'entries', jest.Mock<any>>
}
const loggerMock = jest.requireMock('@/lib/logger') as {
  logger: {
    info: jest.Mock
    debug: jest.Mock
    warn: jest.Mock
    error: jest.Mock
  }
}

const mockGetRepositories = repositoriesMock.getRepositories
const mockGenerateEmbedding = embeddingMock.generateEmbeddingForUser
const mockIndex = indexMock.memoryIndex
const mockLogger = loggerMock.logger

describe('Memory index backfill', () => {
  let mockMemoriesRepo: {
    create: jest.Mock
    findById: jest.Mock
    findByCharacterId: jest.Mock
    findBySourceMessageId: jest.Mock
    updateForCharacter: jest.Mock
    addRelatedMemoryIds: jest.Mock
    countWithoutEmbedding: jest.Mock
  }

  // Import the module functions after mocks are set up
  let rebuildVectorIndex: typeof import('@/lib/memory/index-store/backfill').rebuildVectorIndex
  let generateMissingEmbeddings: typeof import('@/lib/memory/index-store/backfill').generateMissingEmbeddings

  beforeEach(() => {
    jest.clearAllMocks()

    // Setup mock repositories
    mockMemoriesRepo = {
      create: jest.fn(),
      findById: jest.fn(),
      findByCharacterId: jest.fn(),
      findBySourceMessageId: jest.fn(),
      updateForCharacter: jest.fn(),
      addRelatedMemoryIds: jest.fn(),
      countWithoutEmbedding: jest.fn(),
    }

    mockGetRepositories.mockReturnValue({
      memories: mockMemoriesRepo,
    } as any)

    // Setup the mock memory index
    mockIndex.search.mockResolvedValue([])
    mockIndex.indexInserted.mockResolvedValue(undefined)
    mockIndex.upsert.mockResolvedValue([])
    mockIndex.setTier.mockResolvedValue(0)
    mockIndex.entries.mockResolvedValue([])

    // Fresh import for each test
    jest.isolateModules(() => {
      const serviceModule = require('@/lib/memory/index-store/backfill')
      rebuildVectorIndex = serviceModule.rebuildVectorIndex
      generateMissingEmbeddings = serviceModule.generateMissingEmbeddings
    })
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  // ============================================================================
  // rebuildVectorIndex — the rows are the index (bug 205)
  // ============================================================================
  describe('rebuildVectorIndex', () => {
    it('drops the cache and reloads it from the rows, so tiers come with the vectors', async () => {
      mockIndex.entries.mockResolvedValue([
        { id: 'hot-1', embedding: new Float32Array([1, 0]), metadata: { memoryId: 'hot-1', characterId: 'char-1', tier: 'hot' } },
        { id: 'cold-1', embedding: new Float32Array([0, 1]), metadata: { memoryId: 'cold-1', characterId: 'char-1', tier: 'cold' } },
        { id: 'legacy', embedding: new Float32Array([1, 1]), metadata: { memoryId: 'legacy', characterId: 'char-1', tier: 'hot' } },
      ])
      mockMemoriesRepo.countWithoutEmbedding.mockResolvedValue(1)

      const result = await rebuildVectorIndex('char-1')

      expect(mockIndex.reload).toHaveBeenCalledWith('char-1')
      expect(mockIndex.entries).toHaveBeenCalledWith('char-1')
      // Reload first, so the entries counted are the ones read fresh from the rows.
      expect(mockIndex.reload.mock.invocationCallOrder[0]).toBeLessThan(
        mockIndex.entries.mock.invocationCallOrder[0],
      )
      expect(mockMemoriesRepo.countWithoutEmbedding).toHaveBeenCalledWith('char-1')
      // Nothing is written: the rows already hold every vector and tier.
      expect(mockIndex.upsert).not.toHaveBeenCalled()
      expect(mockIndex.indexInserted).not.toHaveBeenCalled()
      expect(result).toEqual({ indexed: 3, failed: 1 })
    })
  })

  describe('generateMissingEmbeddings', () => {
    it('writes each vector only onto the text it was made from, and counts a changed memory as skipped (#907)', async () => {
      const kept = { id: 'kept', characterId: 'char-1', summary: 'Kept', content: 'As it was.', tier: 'hot' }
      const edited = { id: 'edited', characterId: 'char-1', summary: 'Edited', content: 'Old wording.', tier: 'hot' }
      mockMemoriesRepo.findByCharacterId.mockResolvedValue([kept, edited] as never)
      mockGenerateEmbedding.mockResolvedValue({ embedding: new Float32Array([1, 0]) } as never)
      // The repository answers null for a row that no longer matches the hash.
      mockIndex.upsert.mockImplementation(async (_c: string, [entry]: Array<{ id: string }>) =>
        [entry.id === 'edited' ? null : kept])

      const result = await generateMissingEmbeddings('char-1', { userId: 'user-1' })

      expect(mockIndex.upsert).toHaveBeenCalledWith('char-1', [
        expect.objectContaining({ id: 'edited', expectedTextHash: embeddedMemoryHash(edited) }),
      ])
      expect(result).toEqual({ processed: 1, failed: 0, skipped: 1 })
    })

    it('tells the job child to drop its copy of the index for each vector stored, and for no other', async () => {
      const memories = ['kept', 'edited'].map((id) => ({ id, characterId: 'char-1', summary: id, content: id, tier: 'hot' }))
      mockMemoriesRepo.findByCharacterId.mockResolvedValue(memories as never)
      mockGenerateEmbedding.mockResolvedValue({ embedding: new Float32Array([1, 0]) } as never)
      mockIndex.upsert.mockImplementation(async (_c: string, [entry]: Array<{ id: string }>) =>
        [entry.id === 'edited' ? null : memories[0]])
      const told: string[] = []
      setMemoryIndexChildListener((characterId) => told.push(characterId))
      try {
        await generateMissingEmbeddings('char-1', { userId: 'user-1' })
      } finally {
        setMemoryIndexChildListener(null)
      }
      expect(told).toEqual(['char-1'])
    })
  })
})
