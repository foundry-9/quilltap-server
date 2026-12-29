/**
 * The main database's guard (`lib/database/repositories/main-db.ts`): one "is
 * it open?" check, with the caller named in the refusal. Transactions are
 * `unit-of-work-real-sqlite.test.ts`.
 */

import { requireMainDb } from '@/lib/database/repositories/main-db'
import { getRawDatabase } from '@/lib/database/backends/sqlite/client'

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(),
}))

describe('main database guard', () => {
  const db = {}

  beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(getRawDatabase).mockReturnValue(db as never)
  })

  it('hands back the open connection', () => {
    expect(requireMainDb('Wardrobe history')).toBe(db)
  })

  it('refuses, naming the caller, when the database is not initialized', () => {
    jest.mocked(getRawDatabase).mockReturnValue(null)
    expect(() => requireMainDb('Wardrobe history')).toThrow('Wardrobe history: the main database is not initialized')
  })
})
