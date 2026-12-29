/**
 * `AbstractBaseRepository._update` writes the columns its patch names, and
 * `updatedAt`. It reads the row to validate it, and any other column it wrote
 * back could rewind a newer value stored since that read. Every repository is
 * held to it on real tables by `named-column-updates.integration.test.ts`.
 *
 * The second half is two `ChatsRepository` writers of a single column.
 */

import { z } from 'zod'

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})

import { AbstractBaseRepository } from '@/lib/database/repositories/base.repository'
import { defineTable } from '@/lib/database/tables'
import { ChatsRepository } from '@/lib/database/repositories/chats.repository'

const RowSchema = z.object({
  id: z.string(),
  title: z.string(),
  mode: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
})
type Row = z.infer<typeof RowSchema>

/** A collection whose stored row can be changed "behind" a read. */
function fakeCollection(initial: Row) {
  let stored: Record<string, unknown> = { ...initial }
  const sets: Array<Record<string, unknown>> = []
  return {
    sets,
    get stored() { return stored },
    /** Simulate another writer landing between `_update`'s read and write. */
    interleave: null as null | (() => void),
    async findOne() {
      const snapshot = { ...stored }
      const hook = this.interleave
      this.interleave = null
      hook?.()
      return snapshot
    },
    async updateOne(_filter: unknown, spec: { $set: Record<string, unknown> }) {
      sets.push(spec.$set)
      stored = { ...stored, ...spec.$set }
      return { matchedCount: 1, modifiedCount: 1 }
    },
  }
}

class RowsRepository extends AbstractBaseRepository<Row> {
  protected override readonly updatesMoveDate: boolean
  constructor(private readonly collection: ReturnType<typeof fakeCollection>, { movesDate = true } = {}) {
    super(defineTable({ name: 'rows', database: 'main', schema: RowSchema }))
    this.updatesMoveDate = movesDate
  }
  protected override async getCollection() {
    return this.collection as never
  }
  async create(): Promise<Row> { throw new Error('unused') }
  async update(id: string, data: Partial<Row>) { return this._update(id, data) }
  async delete(): Promise<boolean> { throw new Error('unused') }
}

const ROW: Row = { id: 'r1', title: 'Before', mode: 'moderated', createdAt: 't0', updatedAt: 't0' }

describe('AbstractBaseRepository._update — the named columns', () => {
  it('leaves a field the patch does not name out of the write, so a newer value stands', async () => {
    const coll = fakeCollection(ROW)
    const repo = new RowsRepository(coll)
    coll.interleave = () => { (coll.stored as Record<string, unknown>).mode = 'locked' }
    const result = await repo.update('r1', { title: 'After' })
    expect(coll.sets).toEqual([{ title: 'After', updatedAt: expect.any(String) }])
    expect(coll.stored).toMatchObject({ title: 'After', mode: 'locked' })
    // The answer is still the whole validated row, as it was read.
    expect(result).toMatchObject({ title: 'After', mode: 'moderated' })
  })

  it('writes a field the patch names, and clears one it names with no value', async () => {
    const coll = fakeCollection(ROW)
    const repo = new RowsRepository(coll)
    await repo.update('r1', { mode: 'unmoderated' })
    await repo.update('r1', { mode: undefined })
    expect(coll.sets.map((set) => set.mode)).toEqual(['unmoderated', null])
  })

  it('never writes the id, the creation date or a key the schema does not know', async () => {
    const coll = fakeCollection(ROW)
    await new RowsRepository(coll).update('r1', { id: 'r2', createdAt: 't9', lanterns: 4 } as never)
    expect(coll.sets).toEqual([{ updatedAt: expect.any(String) }])
  })

  it('leaves the date of a table that keeps its own out of the write, unless it is named', async () => {
    const coll = fakeCollection(ROW)
    const repo = new RowsRepository(coll, { movesDate: false })
    coll.interleave = () => { (coll.stored as Record<string, unknown>).updatedAt = 't5' }
    await repo.update('r1', { title: 'After' })
    expect(coll.sets).toEqual([{ title: 'After' }])
    expect(coll.stored.updatedAt).toBe('t5')
    await repo.update('r1', { updatedAt: 't6' })
    expect(coll.stored.updatedAt).toBe('t6')
    // Nothing named is nothing written.
    await repo.update('r1', {})
    expect(coll.sets).toHaveLength(2)
  })
})

describe('ChatsRepository.setConciergeMode — compare-and-set', () => {
  function withFakeCollection(matched: boolean) {
    const updateOne = jest.fn(async () => ({ matchedCount: matched ? 1 : 0, modifiedCount: matched ? 1 : 0 }))
    const repo = new ChatsRepository()
    jest.spyOn(repo as unknown as { getCollection: () => Promise<unknown> }, 'getCollection')
      .mockResolvedValue({ updateOne } as never)
    return { repo, updateOne }
  }
  const COLS = { conciergeMode: 'unmoderated' as const, conciergeModeSetBy: 'concierge' as const, conciergeModeReason: 'refusals' as const }

  it('writes unconditionally without an expected state', async () => {
    const { repo, updateOne } = withFakeCollection(true)
    await expect(repo.setConciergeMode('chat-1', COLS)).resolves.toBe(true)
    expect(updateOne).toHaveBeenCalledWith({ id: 'chat-1' }, { $set: COLS })
  })

  it('treats NULL as Moderated when Moderated is expected', async () => {
    const { repo, updateOne } = withFakeCollection(true)
    await repo.setConciergeMode('chat-1', COLS, 'moderated')
    expect(updateOne).toHaveBeenCalledWith(
      { id: 'chat-1', $or: [{ conciergeMode: 'moderated' }, { conciergeMode: null }] },
      { $set: COLS },
    )
  })

  it('reports a miss when the stored state no longer matches', async () => {
    const { repo, updateOne } = withFakeCollection(false)
    await expect(repo.setConciergeMode('chat-1', COLS, 'locked')).resolves.toBe(false)
    expect(updateOne).toHaveBeenCalledWith({ id: 'chat-1', $or: [{ conciergeMode: 'locked' }] }, { $set: COLS })
  })
})

describe('ChatsRepository.setEquippedInventory — the one writer of the carried Inventory', () => {
  function withFakeChat(stored: Record<string, unknown> | null) {
    const updateOne = jest.fn(async () => ({ matchedCount: stored ? 1 : 0, modifiedCount: stored ? 1 : 0 }))
    const findOne = jest.fn(async () => stored)
    const repo = new ChatsRepository()
    jest.spyOn(repo as unknown as { getCollection: () => Promise<unknown> }, 'getCollection')
      .mockResolvedValue({ updateOne, findOne } as never)
    return { repo, updateOne }
  }

  it("replaces one character's list (deduplicated, sorted) and patches the column alone", async () => {
    const { repo, updateOne } = withFakeChat({ id: 'chat-1', title: 'T', equippedInventory: { other: ['x'] } })
    await expect(repo.setEquippedInventory('chat-1', 'char-1', ['b', 'a', 'b'])).resolves.toBe(true)
    expect(updateOne).toHaveBeenCalledWith(
      { id: 'chat-1' },
      { $set: { equippedInventory: { other: ['x'], 'char-1': ['a', 'b'] } } },
    )
  })

  it('reads a raw JSON string and removes an entry on null', async () => {
    const { repo, updateOne } = withFakeChat({ id: 'chat-1', equippedInventory: JSON.stringify({ 'char-1': ['a'], other: ['x'] }) })
    await repo.setEquippedInventory('chat-1', 'char-1', null)
    expect(updateOne).toHaveBeenCalledWith({ id: 'chat-1' }, { $set: { equippedInventory: { other: ['x'] } } })
  })

  it('writes nothing for a missing chat', async () => {
    const { repo, updateOne } = withFakeChat(null)
    await expect(repo.setEquippedInventory('nope', 'char-1', ['a'])).resolves.toBe(false)
    expect(updateOne).not.toHaveBeenCalled()
  })
})
