/**
 * The EMBEDDING_REAPPLY_PROFILE job against real SQLite files (#430).
 *
 * The handler runs in the job child, where every connection is read-only and
 * the parent is the only writer. These tests give the handler the child's
 * read-only client and a stand-in host that runs the real host-RPC dispatcher
 * on read-write connections, and prove that the job completes by asking the
 * host and never writes itself. The in-process tests cover the pass the host
 * runs: it uses the parent's own connections, leaves them open, and waits for
 * another writer's open transaction.
 *
 * Guards:
 *   - lib/background-jobs/handlers/embedding-reapply-profile.ts
 *   - lib/embedding/reapply-profile.ts
 *   - lib/background-jobs/host/host-rpc-dispatcher.ts (`reapplyEmbeddingProfile`)
 */

import fs from 'fs'
import os from 'os'
import path from 'path'

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }
  logger.child = jest.fn(() => logger)
  return { logger }
})

interface TestState {
  main: any
  mount: any
  mountDegraded?: boolean
  mainPath: string
  mountPath: string
  profile: any
}
const state = (): TestState => (global as any).__reapplyTest

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(() => (global as any).__reapplyTest.main),
}))
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({
  getRawMountIndexDatabase: jest.fn(() => (global as any).__reapplyTest.mount),
  isMountIndexDegraded: jest.fn(() => (global as any).__reapplyTest.mountDegraded === true),
}))
jest.mock('@/lib/paths', () => ({
  getSQLiteDatabasePath: jest.fn(() => (global as any).__reapplyTest.mainPath),
  getMountIndexDatabasePath: jest.fn(() => (global as any).__reapplyTest.mountPath),
}))
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(() => ({
    embeddingProfiles: {
      findById: jest.fn(async (id: string) => {
        const profile = (global as any).__reapplyTest.profile
        return profile && profile.id === id ? profile : null
      }),
      findDefault: jest.fn(async () => (global as any).__reapplyTest.profile ?? null),
    },
  })),
}))
jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({ invalidateAll: jest.fn() }))
jest.mock('@/lib/memory/index-store', () => ({ memoryIndex: { reloadAll: jest.fn() } }))
jest.mock('@/lib/background-jobs/child/host-rpc-client', () => ({ callHost: jest.fn() }))

import { handleEmbeddingReapplyProfile } from '@/lib/background-jobs/handlers/embedding-reapply-profile'
import { withAsyncTransaction } from '@/lib/database/async-transaction'
import { reapplyEmbeddingProfile, requestEmbeddingProfileReapply } from '@/lib/embedding/reapply-profile'
import { dispatchHostRpcUnsafe } from '@/lib/background-jobs/host/host-rpc-dispatcher'
import { callHost } from '@/lib/background-jobs/child/host-rpc-client'
import { invalidateAll } from '@/lib/mount-index/mount-chunk-cache'
import { memoryIndex } from '@/lib/memory/index-store'
import { blobToFloat32, float32ToBlob, float32ToBlobRaw } from '@/lib/embedding/float32-conversion'

// The jest moduleNameMapper swaps the bare name for a no-op mock; load the
// real binding by absolute path.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

const mockCallHost = callHost as jest.MockedFunction<typeof callHost>

const WIDE = 8
const TARGET = 4

function vector(dim: number, seed: number): Float32Array {
  const v = new Float32Array(dim)
  for (let i = 0; i < dim; i++) v[i] = Math.sin(seed * 7 + i + 1)
  return v
}

function dimsOf(db: any, table: string): number[] {
  return (db.prepare(`SELECT embedding FROM "${table}" WHERE embedding IS NOT NULL ORDER BY id`).all() as {
    embedding: Buffer
  }[]).map((row) => blobToFloat32(row.embedding).length)
}

function magnitudeOf(v: Float32Array): number {
  let sum = 0
  for (const x of v) sum += x * x
  return Math.sqrt(sum)
}

function job(profileId: string): any {
  return {
    id: 'job-1',
    userId: 'user-1',
    type: 'EMBEDDING_REAPPLY_PROFILE',
    status: 'PROCESSING',
    payload: { profileId },
    attempts: 1,
    maxAttempts: 3,
  }
}

/** Connections the "parent" owns; the tests swap them in for the host's turn. */
let parentMain: any
let parentMount: any
let tmpDir: string
const opened: any[] = []

function open(file: string, options?: Record<string, unknown>): any {
  const db = new Database(file, options)
  opened.push(db)
  return db
}

/** A stand-in parent: the real dispatcher, on read-write connections, outside the child. */
function hostAnswersWithRealDispatcher(): void {
  mockCallHost.mockImplementation(async (method: any, ...args: unknown[]) => {
    // What crosses the IPC channel must survive as plain JSON.
    const wire = JSON.parse(JSON.stringify({ method, args }))
    const child = { main: state().main, mount: state().mount }
    state().main = parentMain
    state().mount = parentMount
    delete process.env.QUILLTAP_JOB_CHILD
    try {
      const response = await dispatchHostRpcUnsafe({
        type: 'host-rpc',
        requestId: 'req-1',
        method: wire.method,
        args: wire.args,
      })
      if (!response.ok) throw new Error(response.error?.message ?? 'Host RPC failed')
      return JSON.parse(JSON.stringify(response.result))
    } finally {
      process.env.QUILLTAP_JOB_CHILD = '1'
      state().main = child.main
      state().mount = child.mount
    }
  })
}

beforeEach(() => {
  jest.clearAllMocks()
  delete process.env.QUILLTAP_JOB_CHILD
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-reapply-'))
  const mainPath = path.join(tmpDir, 'quilltap.db')
  const mountPath = path.join(tmpDir, 'quilltap-mount-index.db')

  parentMain = open(mainPath)
  parentMain.exec(`
    CREATE TABLE memories (id TEXT PRIMARY KEY, embedding BLOB);
    CREATE TABLE conversation_chunks (id TEXT PRIMARY KEY, embedding BLOB);
  `)
  const insertMemory = parentMain.prepare('INSERT INTO memories (id, embedding) VALUES (?, ?)')
  insertMemory.run('m1', float32ToBlob(vector(WIDE, 1)))
  insertMemory.run('m2', float32ToBlobRaw(vector(WIDE, 2))) // legacy raw Float32
  insertMemory.run('m3', float32ToBlob(vector(TARGET, 3))) // already at the target
  insertMemory.run('m4', null)
  parentMain
    .prepare('INSERT INTO conversation_chunks (id, embedding) VALUES (?, ?)')
    .run('c1', float32ToBlob(vector(WIDE, 4)))

  parentMount = open(mountPath)
  parentMount.exec('CREATE TABLE doc_mount_chunks (id TEXT PRIMARY KEY, embedding BLOB)')
  const insertChunk = parentMount.prepare('INSERT INTO doc_mount_chunks (id, embedding) VALUES (?, ?)')
  insertChunk.run('d1', float32ToBlob(vector(WIDE, 5)))
  insertChunk.run('d2', float32ToBlob(vector(WIDE, 6)))

  ;(global as any).__reapplyTest = {
    main: parentMain,
    mount: parentMount,
    mainPath,
    mountPath,
    profile: { id: 'profile-1', truncateToDimensions: TARGET, normalizeL2: true },
  } satisfies TestState
})

afterEach(() => {
  delete process.env.QUILLTAP_JOB_CHILD
  for (const db of opened.splice(0)) {
    try {
      if (db.open) db.close()
    } catch {
      /* ignore */
    }
  }
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('EMBEDDING_REAPPLY_PROFILE handler in the job child', () => {
  /** Give the handler what the child has: read-only handles and the child flag. */
  function enterChild(): { childMain: any; childMount: any } {
    const childMain = open(state().mainPath, { readonly: true })
    const childMount = open(state().mountPath, { readonly: true })
    state().main = childMain
    state().mount = childMount
    process.env.QUILLTAP_JOB_CHILD = '1'
    return { childMain, childMount }
  }

  it('completes by asking the host, and the vectors end at the target length', async () => {
    enterChild()
    hostAnswersWithRealDispatcher()

    await handleEmbeddingReapplyProfile(job('profile-1'))

    expect(mockCallHost).toHaveBeenCalledTimes(1)
    expect(mockCallHost).toHaveBeenCalledWith('reapplyEmbeddingProfile', { profileId: 'profile-1' })

    expect(dimsOf(parentMain, 'memories')).toEqual([TARGET, TARGET, TARGET])
    expect(dimsOf(parentMain, 'conversation_chunks')).toEqual([TARGET])
    expect(dimsOf(parentMount, 'doc_mount_chunks')).toEqual([TARGET, TARGET])

    // Sliced, not re-made: the first components survive, renormalised.
    const m2 = blobToFloat32(
      (parentMain.prepare('SELECT embedding FROM memories WHERE id = ?').get('m2') as { embedding: Buffer })
        .embedding,
    )
    expect(magnitudeOf(m2)).toBeCloseTo(1, 1)
    const source = vector(WIDE, 2)
    expect(m2[1] / m2[0]).toBeCloseTo(source[1] / source[0], 1)
  })

  it('writes nothing itself: with a host that does nothing, both databases are untouched', async () => {
    const { childMain, childMount } = enterChild()
    mockCallHost.mockResolvedValue({
      profileId: 'profile-1',
      targetDimensions: TARGET,
      perTable: [],
      totalTruncated: 0,
      durationMs: 1,
      backupPath: null,
      mountBackupPath: null,
    })
    const mainPrepare = jest.spyOn(childMain, 'prepare')
    const mainExec = jest.spyOn(childMain, 'exec')
    const mountPrepare = jest.spyOn(childMount, 'prepare')
    const mountExec = jest.spyOn(childMount, 'exec')

    await expect(handleEmbeddingReapplyProfile(job('profile-1'))).resolves.toBeUndefined()

    expect(mockCallHost).toHaveBeenCalledWith('reapplyEmbeddingProfile', { profileId: 'profile-1' })
    // The child's handles were never asked for a statement, a backup or a vacuum.
    expect(mainPrepare).not.toHaveBeenCalled()
    expect(mainExec).not.toHaveBeenCalled()
    expect(mountPrepare).not.toHaveBeenCalled()
    expect(mountExec).not.toHaveBeenCalled()
    expect(dimsOf(parentMain, 'memories')).toEqual([WIDE, WIDE, TARGET])
    expect(dimsOf(parentMount, 'doc_mount_chunks')).toEqual([WIDE, WIDE])
    expect(fs.readdirSync(tmpDir).filter((name) => name.includes('.bak-'))).toEqual([])
  })

  it('drops the child caches once the host has finished', async () => {
    enterChild()
    hostAnswersWithRealDispatcher()

    await handleEmbeddingReapplyProfile(job('profile-1'))

    // Once by the host's pass, once by the child after the call returned.
    expect(invalidateAll).toHaveBeenCalledTimes(2)
    expect(memoryIndex.reloadAll).toHaveBeenCalledTimes(2)
  })

  it('does not ask the host when the profile sets no truncation', async () => {
    enterChild()
    state().profile = { id: 'profile-1', truncateToDimensions: null }

    await handleEmbeddingReapplyProfile(job('profile-1'))

    expect(mockCallHost).not.toHaveBeenCalled()
  })

  it('fails the job when the profile is gone', async () => {
    enterChild()

    await expect(handleEmbeddingReapplyProfile(job('missing'))).rejects.toThrow('Embedding profile not found')
    expect(mockCallHost).not.toHaveBeenCalled()
  })

  it('surfaces a host failure as a job failure', async () => {
    enterChild()
    mockCallHost.mockRejectedValue(new Error('backup failed'))

    await expect(handleEmbeddingReapplyProfile(job('profile-1'))).rejects.toThrow('backup failed')
  })

  it('refuses to run the pass itself in the child', async () => {
    enterChild()

    await expect(reapplyEmbeddingProfile(state().profile)).rejects.toThrow('runs in the parent')
    expect(dimsOf(parentMain, 'memories')).toEqual([WIDE, WIDE, TARGET])
  })
})

describe('reapplyEmbeddingProfile in the parent', () => {
  it('rewrites every table on the parent connections, backs each database up and leaves them open', async () => {
    const result = await reapplyEmbeddingProfile(state().profile)

    expect(result.targetDimensions).toBe(TARGET)
    expect(result.totalTruncated).toBe(5)
    expect(result.perTable).toEqual([
      { table: 'memories', truncated: 2, alreadyAtTarget: 1, shorterThanTarget: 0, degenerate: 0 },
      { table: 'conversation_chunks', truncated: 1, alreadyAtTarget: 0, shorterThanTarget: 0, degenerate: 0 },
      { table: 'doc_mount_chunks', truncated: 2, alreadyAtTarget: 0, shorterThanTarget: 0, degenerate: 0 },
    ])
    // The result is what goes back over IPC: plain JSON, no typed arrays.
    expect(JSON.parse(JSON.stringify(result))).toEqual(result)

    expect(result.backupPath && fs.existsSync(result.backupPath)).toBe(true)
    expect(result.mountBackupPath && fs.existsSync(result.mountBackupPath)).toBe(true)
    // The backups hold the vectors as they were.
    const backup = open(result.mountBackupPath as string, { readonly: true })
    expect(dimsOf(backup, 'doc_mount_chunks')).toEqual([WIDE, WIDE])

    // The shared connections are the parent's: still open, no transaction left behind.
    expect(parentMain.open).toBe(true)
    expect(parentMount.open).toBe(true)
    expect(parentMain.inTransaction).toBe(false)
    expect(parentMount.inTransaction).toBe(false)

    expect(invalidateAll).toHaveBeenCalledTimes(1)
    expect(memoryIndex.reloadAll).toHaveBeenCalledTimes(1)
  })

  it('is idempotent: a second pass rewrites nothing', async () => {
    await reapplyEmbeddingProfile(state().profile)
    const second = await reapplyEmbeddingProfile(state().profile)

    expect(second.totalTruncated).toBe(0)
    expect(dimsOf(parentMain, 'memories')).toEqual([TARGET, TARGET, TARGET])
  })

  it('walks a table larger than one page', async () => {
    const insert = parentMain.prepare('INSERT INTO conversation_chunks (id, embedding) VALUES (?, ?)')
    const many = parentMain.transaction(() => {
      for (let i = 0; i < 1200; i++) insert.run(`bulk-${String(i).padStart(5, '0')}`, float32ToBlob(vector(WIDE, i)))
    })
    many()

    const result = await reapplyEmbeddingProfile(state().profile)

    expect(result.perTable.find((t) => t.table === 'conversation_chunks')?.truncated).toBe(1201)
    expect(new Set(dimsOf(parentMain, 'conversation_chunks'))).toEqual(new Set([TARGET]))
  })

  it('leaves the mount index alone when the parent has no connection to it, and opens none', async () => {
    state().mount = null

    const result = await reapplyEmbeddingProfile(state().profile)

    expect(result.mountBackupPath).toBeNull()
    expect(result.perTable.map((t) => t.table)).toEqual(['memories', 'conversation_chunks'])
    expect(dimsOf(parentMount, 'doc_mount_chunks')).toEqual([WIDE, WIDE])
  })

  it('leaves a mount index that failed its integrity check alone, and finishes the main database', async () => {
    state().mountDegraded = true

    const result = await reapplyEmbeddingProfile(state().profile)

    expect(result.mountBackupPath).toBeNull()
    expect(result.perTable.map((t) => t.table)).toEqual(['memories', 'conversation_chunks'])
    expect(dimsOf(parentMount, 'doc_mount_chunks')).toEqual([WIDE, WIDE])
    expect(memoryIndex.reloadAll).toHaveBeenCalled()
  })

  it('refuses a target wider than anything stored', async () => {
    state().profile = { id: 'profile-1', truncateToDimensions: WIDE * 2, normalizeL2: true }

    await expect(reapplyEmbeddingProfile(state().profile)).rejects.toThrow('cannot grow without re-embedding')
    expect(fs.readdirSync(tmpDir).filter((name) => name.includes('.bak-'))).toEqual([])
  })

  it("waits for another writer's open transaction instead of joining it", async () => {
    // A job's write partition, mid-apply on the same connection.
    let fail: (error: Error) => void = () => {}
    const writer = withAsyncTransaction('main', 'apply a job', () => {
      parentMain.prepare('INSERT INTO memories (id, embedding) VALUES (?, ?)').run('m9', float32ToBlob(vector(WIDE, 9)))
      return new Promise<void>((_resolve, reject) => { fail = reject })
    }).catch((error: Error) => error.message)

    let settled = false
    const pass = reapplyEmbeddingProfile(state().profile).then((result) => {
      settled = true
      return result
    })
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(settled).toBe(false)
    expect(parentMain.inTransaction).toBe(true)
    expect(fs.readdirSync(tmpDir).filter((name) => name.includes('.bak-'))).toEqual([])

    fail(new Error('the job failed'))
    expect(await writer).toBe('the job failed')
    const result = await pass

    // The rolled-back row is gone, and nothing of the pass rolled back with it.
    expect(result.perTable.find((t) => t.table === 'memories')?.truncated).toBe(2)
    expect(dimsOf(parentMain, 'memories')).toEqual([TARGET, TARGET, TARGET])
  })

  it('runs directly, without host-RPC, when asked from the parent', async () => {
    const result = await requestEmbeddingProfileReapply({ profileId: 'profile-1' })

    expect(mockCallHost).not.toHaveBeenCalled()
    expect(result.totalTruncated).toBe(5)
  })
})
