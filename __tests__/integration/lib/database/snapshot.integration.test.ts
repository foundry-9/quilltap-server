/**
 * `snapshotDatabase`, the one function that copies an open database to a file
 * (S16.P4), and the snapshot folder and route built on it, on real encrypted
 * databases.
 */

import '../../../helpers/real-instance-mocks'

import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import { randomBytes } from 'crypto'
import Database, { type Database as DatabaseType } from 'better-sqlite3'

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance'
import { getRawDatabase } from '@/lib/database/backends/sqlite/client'
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client'
import { snapshotDatabase, snapshotSourcePath, type SnapshotDatabaseName } from '@/lib/database/backends/sqlite/snapshot'
import { applyRetentionPolicy, createMountIndexPhysicalBackup, snapshotToNewFolder } from '@/lib/database/backends/sqlite/physical-backup'
import { getBackupsDir, getSQLiteDatabasePath } from '@/lib/paths'

const ALL: SnapshotDatabaseName[] = ['main', 'llm-logs', 'mount-index']
const PEPPER = randomBytes(32).toString('base64')

let instance: RealInstance
let previousPepper: string | undefined

beforeAll(async () => {
  previousPepper = process.env.ENCRYPTION_MASTER_PEPPER
  process.env.ENCRYPTION_MASTER_PEPPER = PEPPER
  // Not the worker's template, which has another key.
  instance = await startRealInstance('qtap-snapshot')
  getRawDatabase()!.exec("CREATE TABLE snapshot_marker (id INTEGER PRIMARY KEY, label TEXT); INSERT INTO snapshot_marker VALUES (1, 'saved')")
}, 120_000)

afterAll(async () => {
  await instance.stop()
  if (previousPepper === undefined) delete process.env.ENCRYPTION_MASTER_PEPPER
  else process.env.ENCRYPTION_MASTER_PEPPER = previousPepper
})

let outDir: string
beforeEach(() => {
  outDir = fs.mkdtempSync(path.join(instance.baseDir, 'out-'))
})

function openCopy(file: string, pepper: string | null): DatabaseType {
  const db = new Database(file, { readonly: true, fileMustExist: true })
  if (pepper) db.pragma(`key = "x'${Buffer.from(pepper, 'base64').toString('hex')}'"`)
  return db
}

function inCopy<T>(file: string, read: (db: DatabaseType) => T): T {
  const db = openCopy(file, PEPPER)
  try {
    return read(db)
  } finally {
    db.close()
  }
}

const labelIn = (file: string) =>
  inCopy(file, (db) => (db.prepare('SELECT label FROM snapshot_marker WHERE id = 1').get() as { label: string }).label)

/**
 * Another process saves a row, changes it in a second transaction so large that
 * it is already in the file, and is killed. The journal it leaves is hot: until
 * somebody rolls it back, the file holds half a transaction.
 */
async function killInsideTransaction(file: string): Promise<void> {
  const child = spawn(process.execPath, ['-e', `
    const db = new (require(${JSON.stringify(path.join(process.cwd(), 'node_modules/better-sqlite3'))}))(${JSON.stringify(file)});
    db.pragma(${JSON.stringify(`key = "x'${Buffer.from(PEPPER, 'base64').toString('hex')}'"`)});
    db.pragma('journal_mode = truncate');
    db.pragma('cache_size = 5');
    db.exec("CREATE TABLE IF NOT EXISTS hot_marker (id INTEGER PRIMARY KEY, label TEXT, filler BLOB)");
    db.exec("INSERT OR REPLACE INTO hot_marker VALUES (1, 'kept', NULL)");
    db.exec("BEGIN IMMEDIATE; UPDATE hot_marker SET label = 'never saved' WHERE id = 1");
    const add = db.prepare('INSERT INTO hot_marker (label, filler) VALUES (?, randomblob(4000))');
    for (let i = 0; i < 300; i++) add.run('never saved');
    process.stdout.write('ready');
    setInterval(() => {}, 1000);
  `], { stdio: ['ignore', 'pipe', 'inherit'] })
  const gone = new Promise((resolve) => child.once('exit', resolve))
  await Promise.race([new Promise((resolve) => child.stdout.once('data', resolve)), gone])
  child.kill('SIGKILL')
  await gone
  expect(fs.statSync(`${file}-journal`).size).toBeGreaterThan(0)
}

const hotRowsIn = (file: string) => inCopy(file, (db) => db.prepare('SELECT id, label FROM hot_marker').all())

describe('snapshotDatabase', () => {
  it.each(ALL)('copies the %s database, sound and under the instance\'s key alone', (which) => {
    const dest = path.join(outDir, `${which}.db`)

    const { sizeBytes, durationMs } = snapshotDatabase(which, dest)

    expect(sizeBytes).toBe(fs.statSync(dest).size)
    expect(durationMs).toBeGreaterThanOrEqual(0)
    expect(inCopy(dest, (db) => db.pragma('quick_check', { simple: true }))).toBe('ok')
    expect(fs.readFileSync(dest).subarray(0, 15).toString('latin1')).not.toBe('SQLite format 3')
    for (const wrong of [null, randomBytes(32).toString('base64')]) {
      const db = openCopy(dest, wrong)
      expect(() => db.prepare('SELECT count(*) FROM sqlite_master').get()).toThrow()
      db.close()
    }
    expect(fs.readdirSync(outDir)).toEqual([`${which}.db`])
  })

  it('works while the server has a transaction open, and holds only what was committed', () => {
    const db = getRawDatabase()!
    const dest = path.join(outDir, 'during.db')
    db.exec("BEGIN IMMEDIATE; UPDATE snapshot_marker SET label = 'not yet' WHERE id = 1")
    try {
      snapshotDatabase('main', dest)
    } finally {
      db.exec('ROLLBACK')
    }
    expect(labelIn(dest)).toBe('saved')
  })

  it('holds a commit that is still in the write-ahead log', () => {
    const db = getRawDatabase()!
    const before = db.pragma('journal_mode', { simple: true })
    db.pragma('journal_mode = wal')
    try {
      db.exec("UPDATE snapshot_marker SET label = 'in the log' WHERE id = 1")
      expect(fs.statSync(`${getSQLiteDatabasePath()}-wal`).size).toBeGreaterThan(0)
      const dest = path.join(outDir, "wal's.db") // a quote in the path, too
      snapshotDatabase('main', dest)
      expect(labelIn(dest)).toBe('in the log')
    } finally {
      db.exec("UPDATE snapshot_marker SET label = 'saved' WHERE id = 1")
      db.pragma(`journal_mode = ${before}`)
    }
  })

  it.each(ALL)('rolls back what a killed process left half-written in the %s database, and copies it', async (which) => {
    await killInsideTransaction(snapshotSourcePath(which))
    const dest = path.join(outDir, 'after-a-crash.db')

    snapshotDatabase(which, dest)

    expect(hotRowsIn(dest)).toEqual([{ id: 1, label: 'kept' }])
    expect(inCopy(dest, (db) => db.pragma('quick_check', { simple: true }))).toBe('ok')
  })

  it('so a migration gets its backup after a crash', async () => {
    fs.rmSync(getBackupsDir(), { recursive: true, force: true })
    await killInsideTransaction(snapshotSourcePath('mount-index'))

    const backup = await createMountIndexPhysicalBackup()

    expect(backup).not.toBeNull()
    expect(hotRowsIn(backup!)).toEqual([{ id: 1, label: 'kept' }])
  })

  it('leaves no journal of a partial copy, whether the copy fails or not', () => {
    const dest = path.join(outDir, 'copy.db')
    const leave = () => {
      fs.writeFileSync(`${dest}.partial`, 'half')
      fs.writeFileSync(`${dest}.partial-journal`, 'half')
    }
    leave()
    const file = getSQLiteDatabasePath()
    fs.renameSync(file, `${file}.away`)
    try {
      expect(() => snapshotDatabase('main', dest)).toThrow()
    } finally {
      fs.renameSync(`${file}.away`, file)
    }
    expect(fs.readdirSync(outDir)).toEqual([])

    leave()
    snapshotDatabase('main', dest)
    expect(fs.readdirSync(outDir)).toEqual(['copy.db'])
  })

  it('refuses a destination that exists, and leaves it as it was', () => {
    const dest = path.join(outDir, 'taken.db')
    fs.writeFileSync(dest, 'older')
    expect(() => snapshotDatabase('main', dest)).toThrow(/already exists/)
    expect(fs.readFileSync(dest, 'utf8')).toBe('older')
  })

  it('throws and leaves no file when the copy fails part-way', () => {
    const mend = instance.breakTable('snapshot_marker')
    try {
      expect(() => snapshotDatabase('main', path.join(outDir, 'broken.db'))).toThrow()
    } finally {
      mend()
    }
    expect(fs.readdirSync(outDir)).toEqual([])
  })

  it('makes no database where there is none', () => {
    const file = getSQLiteDatabasePath()
    fs.renameSync(file, `${file}.away`)
    try {
      expect(() => snapshotDatabase('main', path.join(outDir, 'none.db'))).toThrow()
      expect(fs.existsSync(file)).toBe(false)
    } finally {
      fs.renameSync(`${file}.away`, file)
    }
    expect(fs.readdirSync(outDir)).toEqual([])
  })

  it('is not for the job child', () => {
    process.env.QUILLTAP_JOB_CHILD = '1'
    try {
      expect(() => snapshotDatabase('main', path.join(outDir, 'child.db'))).toThrow(/job child/)
    } finally {
      delete process.env.QUILLTAP_JOB_CHILD
    }
  })
})

describe('snapshotToNewFolder', () => {
  it('writes the live file names into a new folder of the backups folder, letting others run between', async () => {
    let turns = 0
    let going = true
    const count = () => { if (going) { turns++; setImmediate(count) } }
    setImmediate(count)

    const { folder, copies } = await snapshotToNewFolder(ALL)
    going = false

    expect(folder).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}$/)
    expect(copies.map((c) => ('file' in c ? c.file : c.error))).toEqual(['quilltap.db', 'quilltap-llm-logs.db', 'quilltap-mount-index.db'])
    expect(fs.readdirSync(path.join(getBackupsDir(), folder)).sort()).toEqual(['quilltap-llm-logs.db', 'quilltap-mount-index.db', 'quilltap.db'])
    expect(turns).toBeGreaterThanOrEqual(2)
  })

  it('gives two at once a folder each', async () => {
    const [a, b] = await Promise.all([snapshotToNewFolder(['main']), snapshotToNewFolder(['main'])])
    expect(a.folder).not.toBe(b.folder)
    for (const { folder } of [a, b]) expect(labelIn(path.join(getBackupsDir(), folder, 'quilltap.db'))).toBe('saved')
  })

  it('goes on after a database that fails, and says which', async () => {
    const table = getRawMountIndexDatabase()!
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'doc_mount_points'").get() as { name: string }
    const mend = instance.breakTable(table.name)
    try {
      const { folder, copies } = await snapshotToNewFolder(['mount-index', 'main'])
      expect(copies[0]).toEqual({ database: 'mount-index', error: expect.any(Error) })
      expect(copies[1]).toMatchObject({ database: 'main', file: 'quilltap.db' })
      expect(fs.readdirSync(path.join(getBackupsDir(), folder))).toEqual(['quilltap.db'])
    } finally {
      mend()
    }
  })
})

it('the retention pass deletes a half-written daily backup and its journal', async () => {
  fs.mkdirSync(getBackupsDir(), { recursive: true })
  const left = ['quilltap-2026-12-30T010203.db.partial', 'quilltap-llm-logs-2026-12-30T010203.db.partial-journal']
  for (const name of [...left, 'notes.partial-journal']) fs.writeFileSync(path.join(getBackupsDir(), name), 'half')

  await applyRetentionPolicy()

  const names = fs.readdirSync(getBackupsDir())
  for (const name of left) expect(names).not.toContain(name)
  expect(names).toContain('notes.partial-journal')
})
