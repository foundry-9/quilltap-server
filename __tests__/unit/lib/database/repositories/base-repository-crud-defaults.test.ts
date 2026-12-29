/**
 * `AbstractBaseRepository` supplies `create`, `update` and `delete` itself:
 * each delegates to its helper (`_create`, `_update`, `_delete`), which already
 * runs inside `safeQuery` and logs. A repository overrides one only to add
 * something of its own.
 *
 * Before this the three were abstract, so every repository restated them, and
 * a dozen wrapped the helper in a second `safeQuery` with a second message,
 * which logged every failure twice. The last test here holds the "once".
 */

import { z } from 'zod'
import { AbstractBaseRepository } from '@/lib/database/repositories/base.repository'
import { defineTable } from '@/lib/database/tables'
import { logger } from '@/lib/logger'

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() },
}))

const RowSchema = z.object({
  id: z.string(),
  title: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
})
type Row = z.infer<typeof RowSchema>

function fakeCollection() {
  const rows = new Map<string, Row>()
  return {
    rows,
    failInsert: null as Error | null,
    async insertOne(row: Row) {
      if (this.failInsert) throw this.failInsert
      rows.set(row.id, { ...row })
      return { insertedId: row.id, acknowledged: true }
    },
    async findOne(filter: { id: string }) {
      const row = rows.get(filter.id)
      return row ? { ...row } : null
    },
    async updateOne(filter: { id: string }, spec: { $set: Row }) {
      if (!rows.has(filter.id)) return { matchedCount: 0, modifiedCount: 0 }
      rows.set(filter.id, { ...rows.get(filter.id)!, ...spec.$set })
      return { matchedCount: 1, modifiedCount: 1 }
    },
    async deleteOne(filter: { id: string }) {
      return { deletedCount: rows.delete(filter.id) ? 1 : 0 }
    },
  }
}

/** A repository that overrides nothing but where its rows live. */
class RowsRepository extends AbstractBaseRepository<Row> {
  constructor(private readonly collection: ReturnType<typeof fakeCollection>) {
    super(defineTable({ name: 'rows', database: 'main', schema: RowSchema }))
  }
  protected override async getCollection() {
    return this.collection as never
  }
}

describe('AbstractBaseRepository — create, update and delete without an override', () => {
  let collection: ReturnType<typeof fakeCollection>
  let repo: RowsRepository

  beforeEach(() => {
    jest.clearAllMocks()
    collection = fakeCollection()
    repo = new RowsRepository(collection)
  })

  it('creates a row with an id and timestamps, honouring a given id', async () => {
    const minted = await repo.create({ title: 'First' })
    expect(minted.id).toEqual(expect.any(String))
    expect(minted.createdAt).toBe(minted.updatedAt)
    expect(collection.rows.get(minted.id)?.title).toBe('First')

    const pinned = await repo.create({ title: 'Second' }, { id: 'row-2', createdAt: '2026-01-01T00:00:00.000Z' })
    expect(pinned).toMatchObject({ id: 'row-2', createdAt: '2026-01-01T00:00:00.000Z', title: 'Second' })
  })

  it('updates a row, keeping its id and creation time, and notes it once at debug', async () => {
    const row = await repo.create({ title: 'Before' }, { id: 'row-1', createdAt: '2026-01-01T00:00:00.000Z' })

    const updated = await repo.update('row-1', { id: 'other', createdAt: 'then', title: 'After' })

    expect(updated).toMatchObject({ id: 'row-1', createdAt: row.createdAt, title: 'After' })
    expect(collection.rows.get('row-1')?.title).toBe('After')
    expect(logger.debug).toHaveBeenCalledWith('Entity updated', { collection: 'rows', id: 'row-1' })
  })

  it('answers null for an update to a row that is not there', async () => {
    expect(await repo.update('missing', { title: 'After' })).toBeNull()
    expect(logger.debug).not.toHaveBeenCalledWith('Entity updated', expect.anything())
  })

  it('deletes a row, and says so when there was none', async () => {
    await repo.create({ title: 'Doomed' }, { id: 'row-1' })
    expect(await repo.delete('row-1')).toBe(true)
    expect(collection.rows.has('row-1')).toBe(false)
    expect(await repo.delete('row-1')).toBe(false)
  })

  it('logs a failed create once, and rethrows it', async () => {
    collection.failInsert = new Error('disk full')

    await expect(repo.create({ title: 'Never' })).rejects.toThrow('disk full')

    expect(logger.error).toHaveBeenCalledTimes(1)
    expect(logger.error).toHaveBeenCalledWith(
      'Error creating entity',
      expect.objectContaining({ collection: 'rows', error: 'disk full' }),
    )
  })
})
