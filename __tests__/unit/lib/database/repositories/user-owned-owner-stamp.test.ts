/**
 * @jest-environment node
 *
 * The owner of a user-owned row is not the caller's to choose
 * (refactor-4-17-data-model-leftovers §5.7 U2, Phase 8). `UserOwnedBaseRepository`
 * stamps the single user's id in `_create`, over whatever the data carries,
 * and drops `userId` from the patch in `_update`, so a repository whose own
 * `create` / `update` calls the helpers directly is covered as well. The same
 * two functions, `withSingleOwner` and `withoutOwner`, serve characters, LLM
 * logs and API keys (their real-database cases are in
 * `__tests__/unit/lib/repositories/owner-stamp.integration.test.ts`).
 */

import { z } from 'zod'
import {
  UserOwnedBaseRepository,
  withSingleOwner,
  withoutOwner,
  type CreateOptions,
} from '@/lib/database/repositories/base.repository'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() },
}))

const RETIRED_USER_ID = '9c8b7a6d-0000-4000-8000-00000000f00d'

const RowSchema = z.object({
  id: z.string(),
  userId: z.string(),
  title: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
})
type Row = z.infer<typeof RowSchema>

function fakeCollection() {
  const rows = new Map<string, Row>()
  return {
    rows,
    async insertOne(row: Row) {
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
  }
}

/** Uses the base `create` / `update`. */
class PlainRepository extends UserOwnedBaseRepository<Row> {
  constructor(private readonly collection: ReturnType<typeof fakeCollection>) {
    super('rows', RowSchema)
  }
  protected override async getCollection() {
    return this.collection as never
  }
}

/** Overrides `create` and `update` and calls the helpers directly, as Tags and Chats do. */
class OverridingRepository extends PlainRepository {
  async create(data: Omit<Row, 'id' | 'createdAt' | 'updatedAt'>, options?: CreateOptions): Promise<Row> {
    return this._create({ ...data, title: data.title.trim() }, options)
  }
  async update(id: string, data: Partial<Row>): Promise<Row | null> {
    return this._update(id, data)
  }
}

describe.each([
  ['the base create and update', PlainRepository],
  ['an override that calls _create / _update', OverridingRepository],
])('UserOwnedBaseRepository through %s', (_label, Repo) => {
  it('stamps the single user over an owner the data carries', async () => {
    const collection = fakeCollection()
    const row = await new Repo(collection).create({ userId: RETIRED_USER_ID, title: 'Brass' })
    expect(row.userId).toBe(SINGLE_USER_ID)
    expect(collection.rows.get(row.id)?.userId).toBe(SINGLE_USER_ID)
  })

  it('stamps the single user when the data carries no owner', async () => {
    const collection = fakeCollection()
    const row = await new Repo(collection).create({ title: 'Copper' } as never)
    expect(collection.rows.get(row.id)?.userId).toBe(SINGLE_USER_ID)
  })

  it('keeps the owner on an update that names another', async () => {
    const collection = fakeCollection()
    const repo = new Repo(collection)
    const row = await repo.create({ userId: SINGLE_USER_ID, title: 'Tin' })
    const updated = await repo.update(row.id, { userId: RETIRED_USER_ID, title: 'Pewter' })
    expect(updated?.title).toBe('Pewter')
    expect(collection.rows.get(row.id)?.userId).toBe(SINGLE_USER_ID)
  })
})

describe('withSingleOwner / withoutOwner', () => {
  it('withSingleOwner sets the owner and leaves the rest', () => {
    expect(withSingleOwner({ userId: RETIRED_USER_ID, label: 'a' }, 'api_keys')).toEqual({
      userId: SINGLE_USER_ID,
      label: 'a',
    })
    expect(withSingleOwner({ label: 'b' }, 'api_keys')).toEqual({ userId: SINGLE_USER_ID, label: 'b' })
  })

  it('withoutOwner drops userId and returns a patch without one unchanged', () => {
    expect(withoutOwner({ userId: RETIRED_USER_ID, label: 'c' }, 'api_keys')).toEqual({ label: 'c' })
    const patch = { label: 'd' }
    expect(withoutOwner(patch, 'api_keys')).toBe(patch)
  })
})
