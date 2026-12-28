/**
 * A real, in-memory `instance_settings` table for the settings suites.
 *
 * The readers go through `rawQuery` and the writers through the main
 * database's own connection, so a suite needs both on one table:
 *
 * ```ts
 * jest.mock('@/lib/database/backends/sqlite/client', () => ({
 *   getRawDatabase: jest.fn(() => (global as Record<string, unknown>).__instanceSettingsDb),
 * }))
 * ```
 *
 * and `openInstanceSettingsTable()` in `beforeEach`. {@link InstanceSettingsTable.failNextReads}
 * makes the next SELECTs fail as the driver fails, whichever door they use.
 */

import path from 'path'
import { rawQuery } from '@/lib/database/manager'
import { sqliteError } from './sqlite-fault'

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

export interface InstanceSettingsTable {
  db: any
  /** Store a value as JSON. */
  store: (key: string, value: unknown) => void
  /** Store text as it is. */
  storeText: (key: string, text: string) => void
  /** The stored text, or undefined. */
  text: (key: string) => string | undefined
  /** The stored value, parsed, or undefined. */
  stored: (key: string) => any
  /** Make the next `count` reads of the table fail. */
  failNextReads: (count: number) => void
  close: () => void
}

export function openInstanceSettingsTable(): InstanceSettingsTable {
  const db = new Database(':memory:')
  db.exec('CREATE TABLE "instance_settings" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL)')
  const prepare = db.prepare.bind(db)
  let failures = 0
  db.prepare = (sql: string) => {
    if (failures > 0 && /^\s*SELECT\b/i.test(sql)) {
      failures -= 1
      throw sqliteError('SQLITE_IOERR_READ')
    }
    return prepare(sql)
  }
  ;(global as Record<string, unknown>).__instanceSettingsDb = db
  jest.mocked(rawQuery).mockImplementation((async (sql: string, params: unknown[] = []) => {
    const statement = db.prepare(sql)
    return statement.reader ? statement.all(...params) : (statement.run(...params), [])
  }) as never)

  const storeText = (key: string, text: string) => {
    prepare('INSERT OR REPLACE INTO "instance_settings" ("key", "value") VALUES (?, ?)').run(key, text)
  }
  const text = (key: string): string | undefined =>
    prepare('SELECT "value" FROM "instance_settings" WHERE "key" = ?').get(key)?.value
  return {
    db,
    storeText,
    text,
    store: (key, value) => storeText(key, JSON.stringify(value)),
    stored: (key) => {
      const raw = text(key)
      return raw === undefined ? undefined : JSON.parse(raw)
    },
    failNextReads: (count) => {
      failures = count
    },
    close: () => {
      if (db.open) db.close()
    },
  }
}
