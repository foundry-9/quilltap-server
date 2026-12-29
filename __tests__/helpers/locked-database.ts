/**
 * A database of a real test instance (`real-instance.ts`) that another
 * connection is writing to: every read still works, and every write fails with
 * the driver's own `SQLITE_BUSY`. It is how a save fails in use, where
 * `breakTable` fails the reads that come before the save as well.
 */

import type { Database } from 'better-sqlite3'
import { getRawDatabase } from '@/lib/database/backends/sqlite/client'
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client'
import { applySqlcipherKey } from '@/lib/database/backends/sqlite/sqlcipher-key'

const Driver = jest.requireActual(`${process.cwd()}/node_modules/better-sqlite3`) as new (file: string) => Database

const HANDLES = { main: getRawDatabase, mountIndex: getRawMountIndexDatabase }

/** Run `work` while nothing can be written to the database. */
export async function whileLocked<T>(name: keyof typeof HANDLES, work: () => Promise<T>): Promise<T> {
  const db = HANDLES[name]()
  if (!db?.open) throw new Error(`The test instance's ${name} database is not open`)
  const waits = db.pragma('busy_timeout', { simple: true }) as number
  const other = new Driver(db.name)
  applySqlcipherKey(other)
  db.pragma('busy_timeout = 0')
  other.exec('BEGIN IMMEDIATE')
  try {
    return await work()
  } finally {
    other.exec('ROLLBACK')
    other.close()
    db.pragma(`busy_timeout = ${waits}`)
  }
}
