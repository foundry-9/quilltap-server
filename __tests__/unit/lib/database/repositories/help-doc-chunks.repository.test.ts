/**
 * The help-doc chunks repository — section-level slices of each help document,
 * and the corpus section-precise semantic search scores against.
 *
 * `replaceForDoc` must delete before it inserts, because chunk boundaries
 * move when the prose above them changes; matching old rows to new ones by
 * index would keep embeddings that no longer describe their content.
 */

import { HelpDocChunksRepository } from '@/lib/database/repositories/help-doc-chunks.repository'
import type { HelpDocChunk } from '@/lib/schemas/help-doc-chunk.types'

jest.mock('@/lib/database/repositories/base.repository', () => {
  class AbstractBaseRepository {
    collectionName: string
    constructor(table: { name: string }) {
      this.collectionName = table.name
    }
    protected async getCollection() {
      return { name: this.collectionName }
    }
    // The real safeQuery swallows a thrown query and returns the fallback; the
    // fallback is the third or fourth argument depending on the overload.
    protected async safeQuery(fn: () => Promise<unknown>, _msg: string, _ctx?: unknown, fallback?: unknown) {
      try {
        return await fn()
      } catch {
        return fallback
      }
    }
    protected async safeWrite(fn: () => Promise<unknown>) { return fn() }
    protected async _findAll(): Promise<unknown[]> { return [] }
    protected async findByFilter(): Promise<unknown[]> { return [] }
    protected async _create(data: unknown): Promise<unknown> { return data }
    protected async _update(): Promise<unknown> { return null }
    protected async _delete(): Promise<boolean> { return true }
    protected async deleteMany(): Promise<number> { return 0 }
    protected async updateMany(): Promise<number> { return 0 }
    // The base's own create / update / delete: straight delegation to the helpers.
    async create(data: unknown): Promise<unknown> { return this._create(data) }
    async update(): Promise<unknown> { return this._update() }
    async delete(): Promise<boolean> { return this._delete() }
  }
  return { AbstractBaseRepository }
})

/** Reach the protected surface without `any` littered through every test. */
type Internals = {
  getCollection: () => Promise<unknown>
  findByFilter: jest.Mock
  _findAll: jest.Mock
  _create: jest.Mock
  _update: jest.Mock
  _delete: jest.Mock
  deleteMany: jest.Mock
  updateMany: jest.Mock
}

function makeRepo() {
  const repo = new HelpDocChunksRepository()
  const inner = repo as unknown as Internals
  inner.findByFilter = jest.fn().mockResolvedValue([])
  inner._findAll = jest.fn().mockResolvedValue([])
  inner._create = jest.fn().mockImplementation(async (data: unknown) => data)
  inner._update = jest.fn().mockResolvedValue(null)
  inner._delete = jest.fn().mockResolvedValue(true)
  inner.deleteMany = jest.fn().mockResolvedValue(0)
  inner.updateMany = jest.fn().mockResolvedValue(0)
  return { repo, inner }
}

function chunk(over: Partial<HelpDocChunk> & { id: string; docId: string; chunkIndex: number }): HelpDocChunk {
  return {
    heading: null,
    content: 'prose',
    embedding: null,
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    ...over,
  } as HelpDocChunk
}

describe('HelpDocChunksRepository', () => {
  describe('findByDocId', () => {
    it('returns the document\'s chunks in document order, not storage order', async () => {
      const { repo, inner } = makeRepo()
      inner.findByFilter.mockResolvedValue([
        chunk({ id: 'c3', docId: 'doc-1', chunkIndex: 2 }),
        chunk({ id: 'c1', docId: 'doc-1', chunkIndex: 0 }),
        chunk({ id: 'c2', docId: 'doc-1', chunkIndex: 1 }),
      ])

      const result = await repo.findByDocId('doc-1')

      expect(result.map(c => c.chunkIndex)).toEqual([0, 1, 2])
      expect(inner.findByFilter).toHaveBeenCalledWith({ docId: 'doc-1' })
    })

    it('answers with an empty list rather than throwing when the query fails', async () => {
      const { repo, inner } = makeRepo()
      inner.findByFilter.mockRejectedValue(new Error('database is locked'))

      await expect(repo.findByDocId('doc-1')).resolves.toEqual([])
    })
  })

  describe('replaceForDoc', () => {
    it('deletes the old slices before writing the new ones', async () => {
      const { repo, inner } = makeRepo()
      const order: string[] = []
      inner.deleteMany.mockImplementation(async () => { order.push('delete'); return 2 })
      inner._create.mockImplementation(async (data: unknown) => { order.push('create'); return data })

      const written = await repo.replaceForDoc('doc-1', [
        { chunkIndex: 0, heading: 'Overview', content: 'first' },
        { chunkIndex: 1, heading: null, content: 'second' },
      ])

      expect(written).toBe(2)
      expect(order).toEqual(['delete', 'create', 'create'])
    })

    it('leaves every new chunk\'s embedding null for the embedding job to fill', async () => {
      const { repo, inner } = makeRepo()

      await repo.replaceForDoc('doc-1', [{ chunkIndex: 0, heading: null, content: 'first' }])

      expect(inner._create.mock.calls[0][0]).toEqual({
        docId: 'doc-1',
        chunkIndex: 0,
        heading: null,
        content: 'first',
        embedding: null,
      })
    })

    it('still clears the old slices when the new content has none', async () => {
      const { repo, inner } = makeRepo()

      await expect(repo.replaceForDoc('doc-1', [])).resolves.toBe(0)

      expect(inner.deleteMany).toHaveBeenCalledWith({ docId: 'doc-1' })
      expect(inner._create).not.toHaveBeenCalled()
    })
  })

  describe('findAllWithEmbeddings', () => {
    it('keeps only chunks that carry a usable vector', async () => {
      const { repo, inner } = makeRepo()
      inner._findAll.mockResolvedValue([
        chunk({ id: 'a', docId: 'd', chunkIndex: 0, embedding: new Float32Array([0.1, 0.2]) }),
        chunk({ id: 'b', docId: 'd', chunkIndex: 1, embedding: null }),
        chunk({ id: 'c', docId: 'd', chunkIndex: 2, embedding: new Float32Array([]) }),
      ])

      const result = await repo.findAllWithEmbeddings()

      expect(result.map(c => c.id)).toEqual(['a'])
    })
  })

  describe('clearEmbeddingsForDocs', () => {
    it('nulls the column in the rows of these documents without touching the chunk text', async () => {
      const { repo, inner } = makeRepo()
      inner.updateMany.mockResolvedValue(7)

      await expect(repo.clearEmbeddingsForDocs(['d'])).resolves.toBe(7)
      expect(inner.updateMany).toHaveBeenCalledWith({ docId: { $in: ['d'] } }, { embedding: null })
    })

    it('reports zero rather than throwing when the sweep fails', async () => {
      const { repo, inner } = makeRepo()
      inner.updateMany.mockRejectedValue(new Error('database is locked'))

      await expect(repo.clearEmbeddingsForDocs(['d'])).resolves.toBe(0)
    })
  })

  describe('updateEmbedding', () => {
    it('writes the vector straight through to the row', async () => {
      const { repo, inner } = makeRepo()
      const vector = new Float32Array([0.5, 0.25])

      await repo.updateEmbedding('chunk-1', vector)

      expect(inner._update).toHaveBeenCalledWith('chunk-1', { embedding: vector })
    })

    it('rejects when the write fails, so the job is tried again', async () => {
      const { repo, inner } = makeRepo()
      inner._update.mockRejectedValue(new Error('database is locked'))

      await expect(repo.updateEmbedding('chunk-1', new Float32Array([0.5]))).rejects.toThrow('database is locked')
    })
  })
})
