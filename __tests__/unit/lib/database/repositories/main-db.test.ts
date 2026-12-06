/**
 * @jest-environment node
 *
 * The main database's guard and transaction helper
 * (`lib/database/repositories/main-db.ts`): one "is it open?" check, with the
 * caller named in the refusal, for the repositories that write through the
 * raw connection.
 */

import { requireMainDb, runAtomicallyOnMainDb } from '@/lib/database/repositories/main-db'
import { getRawDatabase } from '@/lib/database/backends/sqlite/client'

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(),
}))

/** A stand-in connection whose `transaction` records commit and rollback. */
function fakeDb() {
  const log: string[] = []
  return {
    log,
    transaction<R>(fn: () => R) {
      return () => {
        log.push('begin')
        try {
          const result = fn()
          log.push('commit')
          return result
        } catch (error) {
          log.push('rollback')
          throw error
        }
      }
    },
  }
}

describe('main database guard', () => {
  let db: ReturnType<typeof fakeDb>

  beforeEach(() => {
    jest.clearAllMocks()
    db = fakeDb()
    jest.mocked(getRawDatabase).mockReturnValue(db as never)
  })

  it('hands back the open connection', () => {
    expect(requireMainDb('Wardrobe history')).toBe(db)
  })

  it('refuses, naming the caller, when the database is not initialized', () => {
    jest.mocked(getRawDatabase).mockReturnValue(null)
    expect(() => requireMainDb('Wardrobe history')).toThrow('Wardrobe history: the main database is not initialized')
    expect(() => runAtomicallyOnMainDb('Avatar timeline', () => 1)).toThrow(
      'Avatar timeline: the main database is not initialized',
    )
  })

  it('runs the work in one transaction and returns what it returns', () => {
    const result = runAtomicallyOnMainDb('Test', (conn) => {
      expect(conn).toBe(db)
      return 42
    })
    expect(result).toBe(42)
    expect(db.log).toEqual(['begin', 'commit'])
  })

  it('rolls back and rethrows when the work throws', () => {
    expect(() =>
      runAtomicallyOnMainDb('Test', () => {
        throw new Error('constraint')
      }),
    ).toThrow('constraint')
    expect(db.log).toEqual(['begin', 'rollback'])
  })
})
