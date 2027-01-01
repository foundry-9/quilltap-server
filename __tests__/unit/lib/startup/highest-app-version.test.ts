/**
 * The stored version the server's guard and the CLI's write door both read.
 */

import path from 'path'
import type { Database as DatabaseType } from 'better-sqlite3'
import { HIGHEST_VERSION_KEY, readHighestAppVersion } from '@/lib/startup/highest-app-version'

// The real driver, which the unit suite otherwise mocks.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3')) as new (file: string) => DatabaseType

describe('readHighestAppVersion', () => {
  let db: DatabaseType

  beforeEach(() => {
    db = new Database(':memory:')
  })
  afterEach(() => {
    if (db.open) db.close()
  })

  it('is null for a database with no settings table, and for one with no stamp', () => {
    expect(readHighestAppVersion(db)).toBeNull()
    db.exec('CREATE TABLE instance_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    expect(readHighestAppVersion(db)).toBeNull()
  })

  it('is the stored text, whatever it says', () => {
    db.exec('CREATE TABLE instance_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    const put = db.prepare('INSERT OR REPLACE INTO instance_settings VALUES (?, ?)')
    for (const value of ['5.1.0-dev.7', 'not a version']) {
      put.run(HIGHEST_VERSION_KEY, value)
      expect(readHighestAppVersion(db)).toBe(value)
    }
  })

  it('has no spaces around it, so that a message or a command can name the version', () => {
    db.exec('CREATE TABLE instance_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    db.prepare('INSERT INTO instance_settings VALUES (?, ?)').run(HIGHEST_VERSION_KEY, ' 5.1.0\n')
    expect(readHighestAppVersion(db)).toBe('5.1.0')
  })

  it('throws when the database cannot be read', () => {
    db.close()
    expect(() => readHighestAppVersion(db)).toThrow()
  })
})
