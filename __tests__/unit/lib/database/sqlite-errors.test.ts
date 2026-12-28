/**
 * Recognising a unique-constraint violation.
 *
 * This predicate is what lets `FoldersRepository.ensureByPath` resolve a lost
 * race to the row that won instead of propagating — the fix for bug 114, where
 * six hand-rolled find-then-create guards grew the `folders` table to 607 rows
 * for 24 folders. A false negative here puts that back: the loser throws and
 * the caller retries the insert. A false *positive* is worse — a genuine
 * failure swallowed as "someone else got there first".
 */

import path from 'path'
import { isConstraintError, isUniqueConstraintError } from '@/lib/database/sqlite-errors'

// The jest moduleNameMapper mocks bare `better-sqlite3`; the real binding is required by path.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

describe('isUniqueConstraintError — recognised', () => {
  it('reads the structured better-sqlite3 code', () => {
    expect(isUniqueConstraintError({ code: 'SQLITE_CONSTRAINT_UNIQUE' })).toBe(true)
  })

  it('reads the primary-key variant', () => {
    expect(isUniqueConstraintError({ code: 'SQLITE_CONSTRAINT_PRIMARYKEY' })).toBe(true)
  })

  it('reads the message a wrapped or re-thrown error carries', () => {
    const err = new Error('UNIQUE constraint failed: folders.userId, folders.path')
    expect(isUniqueConstraintError(err)).toBe(true)
  })

  it('reads the message case-insensitively', () => {
    expect(isUniqueConstraintError(new Error('unique constraint failed: x.y'))).toBe(true)
  })

  it('reads the message even when the code says something else', () => {
    expect(
      isUniqueConstraintError({ code: 'ERR_INTERNAL', message: 'UNIQUE constraint failed: x.y' })
    ).toBe(true)
  })
})

describe('isUniqueConstraintError — refused', () => {
  it('refuses a non-object', () => {
    expect(isUniqueConstraintError(null)).toBe(false)
    expect(isUniqueConstraintError(undefined)).toBe(false)
    expect(isUniqueConstraintError('UNIQUE constraint failed')).toBe(false)
    expect(isUniqueConstraintError(0)).toBe(false)
  })

  it('refuses an unrelated SQLite error', () => {
    expect(isUniqueConstraintError({ code: 'SQLITE_BUSY' })).toBe(false)
    expect(isUniqueConstraintError({ code: 'SQLITE_READONLY' })).toBe(false)
    expect(isUniqueConstraintError(new Error('no such table: folders'))).toBe(false)
  })

  it('refuses a NOT NULL constraint reported only by message', () => {
    expect(isUniqueConstraintError(new Error('NOT NULL constraint failed: folders.path'))).toBe(
      false
    )
  })

  it('refuses the other constraints by code', () => {
    expect(isUniqueConstraintError({ code: 'SQLITE_CONSTRAINT_TRIGGER' })).toBe(false)
    expect(isUniqueConstraintError({ code: 'SQLITE_CONSTRAINT' })).toBe(false)
  })

  it('refuses an error with neither field', () => {
    expect(isUniqueConstraintError({})).toBe(false)
    expect(isUniqueConstraintError({ code: 42, message: 99 })).toBe(false)
  })
})

describe('what SQLite really throws', () => {
  /** The error of one failing insert, from a table with one constraint of each kind. */
  function failureOf(insert: string): unknown {
    const db = new Database(':memory:')
    try {
      db.pragma('foreign_keys = ON')
      db.exec(`
        CREATE TABLE shelves (id TEXT PRIMARY KEY);
        CREATE TABLE jars (id TEXT PRIMARY KEY, label TEXT NOT NULL UNIQUE, n INTEGER CHECK (n > 0), shelfId TEXT REFERENCES shelves(id));
        CREATE TRIGGER no_jam BEFORE INSERT ON jars WHEN NEW.label = 'jam' BEGIN SELECT RAISE(ABORT, 'no jam today'); END;
        INSERT INTO jars VALUES ('j1', 'plum', 1, NULL);
      `)
      db.exec(insert)
      throw new Error(`the insert did not fail: ${insert}`)
    } catch (error) {
      return error
    } finally {
      db.close()
    }
  }

  it.each([
    ['UNIQUE', "INSERT INTO jars VALUES ('j2', 'plum', 1, NULL)"],
    ['PRIMARY KEY', "INSERT INTO jars VALUES ('j1', 'pear', 1, NULL)"],
  ])('a %s failure is a unique one, and a constraint', (_kind, insert) => {
    const error = failureOf(insert)
    expect(isUniqueConstraintError(error)).toBe(true)
    expect(isConstraintError(error)).toBe(true)
  })

  it.each([
    ['NOT NULL', "INSERT INTO jars VALUES ('j2', NULL, 1, NULL)"],
    ['CHECK', "INSERT INTO jars VALUES ('j2', 'pear', 0, NULL)"],
    ['foreign key', "INSERT INTO jars VALUES ('j2', 'pear', 1, 'nowhere')"],
    ['trigger', "INSERT INTO jars VALUES ('j2', 'jam', 1, NULL)"],
  ])('a %s failure is a constraint, and not a unique one', (_kind, insert) => {
    const error = failureOf(insert)
    expect(isUniqueConstraintError(error)).toBe(false)
    expect(isConstraintError(error)).toBe(true)
  })

  it('reads a constraint from the message of a wrapped error, and nothing else as one', () => {
    expect(isConstraintError(new Error('NOT NULL constraint failed: jars.label'))).toBe(true)
    expect(isConstraintError(failureOf('INSERT INTO nowhere VALUES (1)'))).toBe(false)
    expect(isConstraintError({ code: 'SQLITE_BUSY', message: 'database is locked' })).toBe(false)
    expect(isConstraintError(null)).toBe(false)
    expect(isConstraintError('CHECK constraint failed')).toBe(false)
    expect(isConstraintError({})).toBe(false)
  })
})
