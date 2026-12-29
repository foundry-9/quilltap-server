/**
 * Errors as the SQLite driver throws them, for a test that makes a statement
 * fail.
 *
 * A bare `new Error('database is locked')` has no `code` and the wrong name, so
 * code that sorts failures by either takes it for something else.
 * {@link sqliteError} answers an error with the driver's class name, its `code`
 * and SQLite's own message for that code. It does not load the driver, because
 * the unit suites replace it (`__mocks__/better-sqlite3.ts`).
 *
 * A repository does not throw the driver's error for a failed read: `safeQuery`
 * names it. A mocked repository method that rejects uses {@link readError},
 * {@link invalidRowError} or, for a store whose database is away,
 * {@link databaseUnavailableError}.
 */

import { DatabaseUnavailableError, InvalidRowError, RepositoryReadError } from '@/lib/database/repository-errors'

/** SQLite's usual message for each code a test may ask for. */
const MESSAGES = {
  // The database could not answer.
  SQLITE_BUSY: 'database is locked',
  SQLITE_BUSY_RECOVERY: 'database is locked',
  SQLITE_BUSY_SNAPSHOT: 'database is locked',
  SQLITE_LOCKED: 'database table is locked',
  SQLITE_LOCKED_SHAREDCACHE: 'database table is locked',
  SQLITE_IOERR: 'disk I/O error',
  SQLITE_IOERR_READ: 'disk I/O error',
  SQLITE_IOERR_SHORT_READ: 'disk I/O error',
  SQLITE_IOERR_WRITE: 'disk I/O error',
  SQLITE_IOERR_FSYNC: 'disk I/O error',
  SQLITE_CORRUPT: 'database disk image is malformed',
  SQLITE_CORRUPT_VTAB: 'database disk image is malformed',
  SQLITE_NOTADB: 'file is not a database',
  SQLITE_CANTOPEN: 'unable to open database file',
  SQLITE_FULL: 'database or disk is full',
  SQLITE_PROTOCOL: 'locking protocol',
  SQLITE_NOMEM: 'out of memory',
  SQLITE_INTERRUPT: 'interrupted',
  SQLITE_SCHEMA: 'database schema has changed',
  // A constraint refused the write. The driver names the table and column; pass
  // them in the message where they matter.
  SQLITE_CONSTRAINT: 'constraint failed',
  SQLITE_CONSTRAINT_UNIQUE: 'UNIQUE constraint failed',
  SQLITE_CONSTRAINT_PRIMARYKEY: 'UNIQUE constraint failed',
  SQLITE_CONSTRAINT_NOTNULL: 'NOT NULL constraint failed',
  SQLITE_CONSTRAINT_FOREIGNKEY: 'FOREIGN KEY constraint failed',
  SQLITE_CONSTRAINT_CHECK: 'CHECK constraint failed',
  SQLITE_CONSTRAINT_TRIGGER: 'constraint failed',
  // The statement or the call is wrong. "no such table: …" is a `SQLITE_ERROR`
  // too: pass that message for it.
  SQLITE_ERROR: 'SQL logic error',
  SQLITE_MISUSE: 'bad parameter or other API misuse',
  SQLITE_RANGE: 'column index out of range',
  SQLITE_READONLY: 'attempt to write a readonly database',
} as const

export type SqliteErrorCode = keyof typeof MESSAGES

/** The shape of better-sqlite3's error class (`lib/sqlite-error.js`). */
class SqliteError extends Error {
  readonly code: string

  constructor(message: string, code: string) {
    super(message)
    this.code = code
  }
}
// On the prototype, as the driver has it: an own `name` would show in a log or
// a `toEqual` where the driver's does not.
Object.defineProperty(SqliteError.prototype, 'name', {
  value: 'SqliteError',
  writable: true,
  enumerable: false,
  configurable: true,
})

/** The error the driver throws for `code`, with SQLite's usual message unless one is given. */
export function sqliteError(code: SqliteErrorCode, message?: string): Error {
  return new SqliteError(message ?? MESSAGES[code], code)
}

/** What a repository's read throws when the database could not answer; `code` says why. */
export function readError(collection: string, code: SqliteErrorCode = 'SQLITE_BUSY'): RepositoryReadError {
  return new RepositoryReadError(collection, `Error reading ${collection}`, { cause: sqliteError(code) })
}

/** What a single-row read throws for a row that is there and does not fit its schema. */
export function invalidRowError(collection: string, id: string | null, issues: string[] = ['name: Required']): InvalidRowError {
  return new InvalidRowError(collection, id, issues)
}

/** What is thrown for a database that is degraded or was never opened, in the guard's words. */
export function databaseUnavailableError(title = 'Mount index'): DatabaseUnavailableError {
  return new DatabaseUnavailableError(`${title} database not initialized`)
}
