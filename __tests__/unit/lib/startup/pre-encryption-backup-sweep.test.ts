/**
 * `sweepPreEncryptionBackup` removes the copy `convertDatabaseToEncrypted`
 * keeps of a database from before encryption, and only when the database is
 * encrypted and opens with the key at a later start. Real files, real driver.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'

function loadDriver() {
  const repoRoot = path.join(__dirname, '..', '..', '..', '..')
  const candidates = [
    () => require(path.join(repoRoot, 'node_modules', 'better-sqlite3')),
    () => require(path.join(repoRoot, 'packages', 'quilltap', 'node_modules', 'better-sqlite3-multiple-ciphers')),
  ]
  for (const candidate of candidates) {
    try {
      const Driver = candidate()
      const probe = new Driver(':memory:')
      const isReal = probe.prepare('SELECT 1').readonly === true
      probe.close()
      if (isReal) return Driver
    } catch {
      // try the next candidate
    }
  }
  throw new Error('pre-encryption-backup-sweep.test: no real SQLite binding available')
}

jest.mock('better-sqlite3', () => ({ __esModule: true, default: loadDriver() }))

import {
  convertDatabaseToEncrypted,
  preEncryptionBackupPath,
  sweepPreEncryptionBackup,
} from '@/lib/startup/db-encryption-converter'

const Database = loadDriver()
const PEPPER = Buffer.alloc(32, 0x5a).toString('base64')
const OTHER_PEPPER = Buffer.alloc(32, 0x11).toString('base64')

let dir: string
let dbPath: string

/** A new start: nothing was converted by this process. */
function nextStart(): void {
  globalThis.__quilltapEncryptedThisProcess = undefined
}

function makePlaintextDb(): void {
  const db = new Database(dbPath)
  db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT); INSERT INTO notes (body) VALUES ('kept');")
  db.close()
}

beforeEach(() => {
  nextStart()
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pre-enc-sweep-'))
  dbPath = path.join(dir, 'quilltap.db')
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('sweepPreEncryptionBackup', () => {
  it('does nothing when there is no copy', () => {
    makePlaintextDb()
    expect(sweepPreEncryptionBackup(dbPath, PEPPER)).toBe('none')
  })

  it('keeps the copy through the start that converted, and removes it at the next once the database opens', () => {
    makePlaintextDb()
    convertDatabaseToEncrypted(dbPath, PEPPER)
    const backup = preEncryptionBackupPath(dbPath)
    expect(fs.existsSync(backup)).toBe(true)

    expect(sweepPreEncryptionBackup(dbPath, PEPPER)).toBe('kept')
    expect(fs.existsSync(backup)).toBe(true)

    nextStart()
    expect(sweepPreEncryptionBackup(dbPath, PEPPER)).toBe('removed')
    expect(fs.existsSync(backup)).toBe(false)
  })

  it('keeps the copy when the encrypted database does not open with the key', () => {
    makePlaintextDb()
    convertDatabaseToEncrypted(dbPath, PEPPER)
    nextStart()
    expect(sweepPreEncryptionBackup(dbPath, OTHER_PEPPER)).toBe('kept')
    expect(fs.existsSync(preEncryptionBackupPath(dbPath))).toBe(true)
  })

  it('keeps the copy when the database is not encrypted', () => {
    makePlaintextDb()
    fs.copyFileSync(dbPath, preEncryptionBackupPath(dbPath))
    expect(sweepPreEncryptionBackup(dbPath, PEPPER)).toBe('kept')
    expect(fs.existsSync(preEncryptionBackupPath(dbPath))).toBe(true)
  })

  it('keeps the copy when the database is missing or there is no key', () => {
    makePlaintextDb()
    convertDatabaseToEncrypted(dbPath, PEPPER)
    nextStart()
    expect(sweepPreEncryptionBackup(dbPath, '')).toBe('kept')
    fs.renameSync(dbPath, `${dbPath}.moved`)
    expect(sweepPreEncryptionBackup(dbPath, PEPPER)).toBe('kept')
    expect(fs.existsSync(preEncryptionBackupPath(dbPath))).toBe(true)
  })
})

describe('convertDatabaseToEncrypted and a file with nothing in it', () => {
  it('leaves a zero-byte file as it is and keeps no copy of it', () => {
    fs.writeFileSync(dbPath, '')
    convertDatabaseToEncrypted(dbPath, PEPPER)
    expect(fs.statSync(dbPath).size).toBe(0)
    expect(fs.readdirSync(dir)).toEqual(['quilltap.db'])
  })
})
