/**
 * Unit tests for MemoriesRepository.bulkDeleteUnsafe
 *
 * (`retireMemories` is its only caller; the name says the row delete alone
 * leaves links and vectors behind.)
 *
 * One character-scoped `deleteMany` however many ids: the query translator
 * binds a long `$in` as a single JSON parameter (`sqlInList`, #205), so a
 * full-wipe cascade no longer needs chunking under SQLITE_MAX_VARIABLE_NUMBER
 * (the real-SQLite proof is in-list-and-batch-paging-real-sqlite.test.ts).
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals'

jest.mock('@/lib/logger', () => {
  const makeLogger = (): any => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  })
  return { logger: makeLogger() }
})

jest.mock('@/lib/database/manager', () => ({
  rawQuery: jest.fn(),
  registerBlobColumns: jest.fn(),
  getDatabase: jest.fn(),
  getCollection: jest.fn(),
  getDatabaseAsync: jest.fn(),
  ensureCollection: jest.fn(),
}))

import type { MemoriesRepository as MemoriesRepositoryType } from '@/lib/database/repositories/memories.repository'

let MemoriesRepository: typeof MemoriesRepositoryType
beforeAll(async () => {
  ;({ MemoriesRepository } = await import('@/lib/database/repositories/memories.repository'))
})

describe('MemoriesRepository.bulkDeleteUnsafe', () => {
  let repo: MemoriesRepositoryType

  beforeEach(() => {
    jest.clearAllMocks()
    repo = new MemoriesRepository()
  })

  it('returns 0 without deleting for an empty batch', async () => {
    const deleteManySpy = jest
      .spyOn(repo as any, 'deleteMany')
      .mockImplementation(async () => 0)

    const deleted = await repo.bulkDeleteUnsafe('char-1', [])

    expect(deleted).toBe(0)
    expect(deleteManySpy).not.toHaveBeenCalled()
  })

  it('issues one character-scoped deleteMany for a small batch', async () => {
    const deleteManySpy = jest
      .spyOn(repo as any, 'deleteMany')
      .mockImplementation(async (filter: any) => filter.id.$in.length)

    const deleted = await repo.bulkDeleteUnsafe('char-1', ['a', 'b', 'c'])

    expect(deleted).toBe(3)
    expect(deleteManySpy).toHaveBeenCalledTimes(1)
    expect(deleteManySpy).toHaveBeenCalledWith({
      characterId: 'char-1',
      id: { $in: ['a', 'b', 'c'] },
    })
  })

  it('issues one statement for a large batch, not a chunk loop', async () => {
    const deleteManySpy = jest
      .spyOn(repo as any, 'deleteMany')
      .mockImplementation(async (filter: any) => filter.id.$in.length)

    const ids = Array.from({ length: 2000 }, (_, i) => `mem-${i}`)
    const deleted = await repo.bulkDeleteUnsafe('char-1', ids)

    expect(deleted).toBe(2000)
    expect(deleteManySpy).toHaveBeenCalledTimes(1)
    expect(deleteManySpy).toHaveBeenCalledWith({ characterId: 'char-1', id: { $in: ids } })
  })
})
