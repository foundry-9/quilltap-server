/**
 * Re-apply Embedding Profile
 *
 * Walks every embedding-bearing table in the system and rewrites stored
 * Float32 BLOBs to match the active embedding profile's storage policy
 * (Matryoshka truncation + L2 normalisation).
 *
 * For Matryoshka-trained models like Qwen3-Embedding the first N components
 * of an embedding are themselves a valid embedding at dimension N — so a
 * change from 4096d to 1024d is a pure-local slice-and-renormalise on every
 * stored vector, no provider call needed.
 *
 * Tables walked (mirrors `normalize-embeddings-unit-vectors-v1`):
 *   - memories                 (main DB — the memory index itself; its
 *                                in-process cache is dropped afterwards)
 *   - conversation_chunks      (main DB)
 *   - help_docs                (main DB)
 *   - help_doc_chunks          (main DB)
 *   - doc_mount_chunks         (mount index DB)
 *
 * Rules:
 *   - Vectors longer than the target are sliced and renormalised.
 *   - Vectors already at target length are left alone (idempotent).
 *   - Vectors shorter than the target cannot grow without re-embedding —
 *     the runner refuses up front when it detects the corpus is wider than
 *     the requested target. Callers should fall back to the existing
 *     reindex flow in that case.
 *
 * Where it runs: in the parent, always, on the parent's own connections
 * (`getRawDatabase()` and `getRawMountIndexDatabase()`), because the parent is
 * the only database writer. The `EMBEDDING_REAPPLY_PROFILE` job handler runs
 * in the forked job child and asks for the pass over host-RPC
 * (`requestEmbeddingProfileReapply` → `reapplyEmbeddingProfile` →
 * `runEmbeddingProfileReapply`), the way maintenance's near-duplicate fold
 * does (#430). The request and the reply are plain JSON: a profile id in,
 * counts and backup paths out. No vector crosses the IPC channel.
 *
 * @module lib/embedding/reapply-profile
 */

import fs from 'fs'
import path from 'path'
import type { Database as DatabaseType } from 'better-sqlite3'
import { logger } from '@/lib/logger'
import { getRawDatabase } from '@/lib/database/backends/sqlite/client'
import { getRawMountIndexDatabase, isMountIndexDegraded } from '@/lib/database/backends/sqlite/mount-index-client'
import { DatabaseUnavailableError } from '@/lib/database/repository-errors'
import { unitOfWork } from '@/lib/database/unit-of-work'
import { getMountIndexDatabasePath, getSQLiteDatabasePath } from '@/lib/paths'
import { getRepositories } from '@/lib/repositories/factory'
import { invalidateAll as invalidateMountChunkCacheAll } from '@/lib/mount-index/mount-chunk-cache'
import { memoryIndex } from '@/lib/memory/index-store'
import { blobToFloat32, float32ToBlob, EMBEDDING_DIM_SQL } from '@/lib/embedding/float32-conversion'
import { tableExists } from '@/lib/database/backends/sqlite/introspection'
import type { EmbeddingProfile } from '@/lib/schemas/types'
import { isJobChild } from '@/lib/process/runtime'
import { createKeyedLock } from '@/lib/utils/keyed-lock'
import { forEachRow } from '@/lib/utils/for-each-row'
import { getErrorMessage } from '@/lib/error-utils'

/** Rows read, rewritten and committed per step; the event loop gets a turn between steps. */
const PAGE_SIZE = 500
const ZERO_MAG = 1e-10
/** How long a step waits for another writer's open transaction on the same connection. */
const IDLE_WAIT_MS = 60_000
const IDLE_POLL_MS = 25

const MAIN_DB_TABLES = ['memories', 'conversation_chunks', 'help_docs', 'help_doc_chunks'] as const

/** What the job child sends the parent: ids only, never a vector. */
export interface ReapplyEmbeddingProfileRequest {
  profileId: string
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Run a synchronous step on one of the parent's shared connections once no
 * transaction is open on it. The job dispatcher drives its write partitions by
 * hand (`BEGIN IMMEDIATE` … `COMMIT`) on these same connections; a step run
 * inside one would join that job's transaction (and roll back with it), and
 * `VACUUM` refuses to run inside any. The last check and `step` run with no
 * `await` between them, so nothing can open a transaction in the gap.
 */
async function runWhenIdle<T>(db: DatabaseType, what: string, step: () => T): Promise<T> {
  const deadline = Date.now() + IDLE_WAIT_MS
  let waited = false
  while (db.inTransaction) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for the connection to be idle before: ${what}`)
    }
    waited = true
    await pause(IDLE_POLL_MS)
  }
  if (waited) {
    logger.debug('[ReapplyProfile] Waited for an open transaction to finish', { what })
  }
  return step()
}

function requireMainDatabase(): DatabaseType {
  const db = getRawDatabase()
  if (!db) {
    throw new DatabaseUnavailableError('Main SQLite database is not initialized; cannot re-apply embedding profile.')
  }
  return db
}

/**
 * Per-table outcome from a re-apply pass.
 */
export interface TableReapplyResult {
  table: string
  /** Rows that were rewritten (sliced + renormalised). */
  truncated: number
  /** Rows already at target length — left untouched. */
  alreadyAtTarget: number
  /** Rows shorter than the target — cannot grow, left untouched. */
  shorterThanTarget: number
  /** Rows whose truncated magnitude was below ZERO_MAG (degenerate); skipped. */
  degenerate: number
}

/**
 * Aggregate report from `reapplyEmbeddingProfile`.
 */
export interface ReapplyEmbeddingProfileResult {
  profileId: string
  targetDimensions: number
  perTable: TableReapplyResult[]
  totalTruncated: number
  durationMs: number
  backupPath: string | null
  mountBackupPath: string | null
}

/**
 * In-place slice + L2-normalise. Returns the pre-normalisation magnitude so
 * callers can detect degenerate (near-zero) vectors.
 */
function sliceAndNormalize(
  src: Float32Array,
  targetDim: number,
  normalize: boolean,
): { dst: Float32Array; magnitude: number } {
  const dst = new Float32Array(targetDim)
  let sumSq = 0
  for (let i = 0; i < targetDim; i++) {
    const v = src[i]
    dst[i] = v
    sumSq += v * v
  }
  const magnitude = Math.sqrt(sumSq)
  if (normalize && magnitude >= ZERO_MAG) {
    const inv = 1 / magnitude
    for (let i = 0; i < targetDim; i++) dst[i] *= inv
  }
  return { dst, magnitude }
}

/**
 * The parent's own mount-index connection, or null when it has none (never
 * opened, or degraded). This module never opens a connection of its own.
 */
function parentMountIndexDatabase(): DatabaseType | null {
  const db = isMountIndexDegraded() ? null : getRawMountIndexDatabase()
  if (!db) {
    logger.warn('[ReapplyProfile] The mount index is not open in this process; doc_mount_chunks is left alone')
  }
  return db
}

/**
 * Hot-copy a DB file via `VACUUM INTO`. Produces a fully-consistent backup
 * with the same SQLCipher encryption applied (the destination inherits the
 * source's key context). The destination must not already exist — SQLite
 * will refuse to overwrite.
 */
function vacuumIntoBackup(db: DatabaseType, srcPath: string): string {
  const dir = path.dirname(srcPath)
  const base = path.basename(srcPath, '.db')
  const stamp = new Date().toISOString().split('T')[0]
  const dst = path.join(dir, `${base}.bak-pre-truncation-${stamp}.db`)

  if (fs.existsSync(dst)) {
    // If a backup from earlier today exists, suffix with a timestamp so we
    // never overwrite a prior safety net.
    const epoch = Date.now()
    const dstStamped = path.join(dir, `${base}.bak-pre-truncation-${stamp}-${epoch}.db`)
    db.exec(`VACUUM INTO '${dstStamped.replace(/'/g, "''")}'`)
    return dstStamped
  }

  db.exec(`VACUUM INTO '${dst.replace(/'/g, "''")}'`)
  return dst
}

/**
 * Walk one table and rewrite any embedding BLOBs longer than `targetDim`, a
 * page of rows at a time in id order. Each page is read and computed outside
 * a transaction and written in a unit of work on `target`, whose connection
 * `db` is, and the event loop gets its turns
 * between pages (`forEachRow`) so the parent keeps serving requests.
 */
async function reapplyTable(
  target: 'main' | 'mountIndex',
  db: DatabaseType,
  table: string,
  targetDim: number,
  normalize: boolean,
): Promise<TableReapplyResult> {
  const result: TableReapplyResult = {
    table,
    truncated: 0,
    alreadyAtTarget: 0,
    shorterThanTarget: 0,
    degenerate: 0,
  }

  const page = db.prepare(
    `SELECT id, embedding FROM "${table}" WHERE embedding IS NOT NULL AND id > ? ORDER BY id LIMIT ?`,
  )
  const update = db.prepare(`UPDATE "${table}" SET embedding = ? WHERE id = ?`)
  const writeMany = (items: { id: string; blob: Buffer }[]): void => unitOfWork(target, 'Re-apply embedding profile', () => {
    for (const item of items) update.run(item.blob, item.id)
  })

  type StoredVector = { id: string; embedding: Buffer | string | null }
  function* pages(): Generator<StoredVector[], void, undefined> {
    let afterId = ''
    for (;;) {
      const rows = page.all(afterId, PAGE_SIZE) as StoredVector[]
      if (rows.length > 0) yield rows
      if (rows.length < PAGE_SIZE) return
      afterId = rows[rows.length - 1].id
    }
  }

  await forEachRow(pages(), async (rows) => {
    const batch: { id: string; blob: Buffer }[] = []
    for (const row of rows) {
      if (!row.embedding || typeof row.embedding === 'string') continue
      // Dimensions must come from the decoded vector, not the byte length —
      // blobs may be legacy raw Float32 OR the self-describing quantized format
      // (different bytes-per-dimension).
      const src = blobToFloat32(row.embedding)
      if (src.length === targetDim) {
        result.alreadyAtTarget++
        continue
      }
      if (src.length < targetDim) {
        result.shorterThanTarget++
        continue
      }

      const { dst, magnitude } = sliceAndNormalize(src, targetDim, normalize)

      if (magnitude < ZERO_MAG) {
        result.degenerate++
        continue
      }

      batch.push({ id: row.id, blob: float32ToBlob(dst) })
    }

    if (batch.length > 0) {
      await runWhenIdle(db, `rewrite ${table}`, () => writeMany(batch))
      result.truncated += batch.length
      logger.debug('[ReapplyProfile] Page rewritten', { table, rows: batch.length, truncated: result.truncated })
    }
  })

  return result
}

/**
 * Inspect every relevant table and return the maximum embedding dimension
 * found anywhere (format-aware: legacy Float32 and quantized blobs coexist).
 * Lets the caller short-circuit if the corpus is already smaller than the
 * requested target.
 */
function maxStoredDimension(): number {
  let max = 0

  const main = requireMainDatabase()
  for (const table of MAIN_DB_TABLES) {
    if (!tableExists(main, table)) continue
    const row = main
      .prepare(
        `SELECT MAX(${EMBEDDING_DIM_SQL}) AS maxDim FROM "${table}" WHERE embedding IS NOT NULL`,
      )
      .get() as { maxDim: number | null }
    if (row?.maxDim && row.maxDim > max) {
      max = row.maxDim
    }
  }

  const mount = parentMountIndexDatabase()
  if (mount && tableExists(mount, 'doc_mount_chunks')) {
    const row = mount
      .prepare(
        `SELECT MAX(${EMBEDDING_DIM_SQL}) AS maxDim FROM doc_mount_chunks WHERE embedding IS NOT NULL`,
      )
      .get() as { maxDim: number | null }
    if (row?.maxDim && row.maxDim > max) {
      max = row.maxDim
    }
  }

  return max
}

/**
 * Re-apply the supplied profile's storage policy across every embedding-
 * bearing table. Takes a `VACUUM INTO` backup of each affected DB before any
 * writes, rewrites each table a page per transaction, then VACUUMs the source
 * DBs to reclaim freed space.
 *
 * Parent only, on the parent's own connections; it throws in the job child,
 * which asks through `requestEmbeddingProfileReapply`. Two passes never
 * overlap: a second waits for the first.
 *
 * Throws if the profile lacks a `truncateToDimensions` setting, or if the
 * corpus contains vectors *shorter* than the target (which would require
 * re-embedding, not slicing).
 */
export async function reapplyEmbeddingProfile(
  profile: EmbeddingProfile,
): Promise<ReapplyEmbeddingProfileResult> {
  if (isJobChild()) {
    throw new Error(
      'reapplyEmbeddingProfile runs in the parent; the job child asks through host-RPC (reapplyEmbeddingProfile)',
    )
  }
  return serialisePass(PASS_KEY, () => reapplyOnParentConnections(profile))
}

/** One pass at a time per process, whichever bundle copy starts it: the next waits for the one in flight. */
const serialisePass = createKeyedLock('embedding.reapplyProfile')
const PASS_KEY = 'pass'

async function reapplyOnParentConnections(
  profile: EmbeddingProfile,
): Promise<ReapplyEmbeddingProfileResult> {
  const startTime = Date.now()

  const targetDim = profile.truncateToDimensions
  if (!targetDim || targetDim <= 0) {
    throw new Error(
      `Embedding profile ${profile.id} has no truncateToDimensions set — nothing to re-apply.`,
    )
  }

  const normalize = profile.normalizeL2 !== false

  const observedMax = maxStoredDimension()
  if (observedMax === 0) {
    logger.info('[ReapplyProfile] No stored embeddings found; nothing to do', {
      profileId: profile.id,
      targetDim,
    })
    return {
      profileId: profile.id,
      targetDimensions: targetDim,
      perTable: [],
      totalTruncated: 0,
      durationMs: Date.now() - startTime,
      backupPath: null,
      mountBackupPath: null,
    }
  }

  if (observedMax < targetDim) {
    throw new Error(
      `Stored corpus has ${observedMax}-d vectors but profile requests ${targetDim}-d. ` +
        `Vectors cannot grow without re-embedding — use the reindex flow instead.`,
    )
  }

  logger.info('[ReapplyProfile] Starting truncation pass', {
    profileId: profile.id,
    targetDim,
    normalize,
    observedMax,
  })

  // Backup each DB BEFORE opening any write transaction.
  const main = requireMainDatabase()
  const mainPath = getSQLiteDatabasePath()

  let backupPath: string | null = null
  try {
    backupPath = await runWhenIdle(main, 'back up the main database', () => vacuumIntoBackup(main, mainPath))
    logger.info('[ReapplyProfile] Main DB backed up', { backupPath })
  } catch (err) {
    logger.error('[ReapplyProfile] Main DB backup failed — aborting', {
      error: getErrorMessage(err),
    })
    throw err
  }

  // Walk main DB tables.
  const perTable: TableReapplyResult[] = []
  for (const table of MAIN_DB_TABLES) {
    if (!tableExists(main, table)) continue
    const result = await reapplyTable('main', main, table, targetDim, normalize)
    perTable.push(result)
    logger.info(`[ReapplyProfile] ${table}`, result)
  }

  // VACUUM main DB to reclaim space.
  try {
    await runWhenIdle(main, 'vacuum the main database', () => main.exec('VACUUM'))
  } catch (err) {
    logger.warn('[ReapplyProfile] VACUUM on main DB failed (non-fatal)', {
      error: getErrorMessage(err),
    })
  }

  // Walk the mount index, on the parent's own connection.
  let mountBackupPath: string | null = null
  const mount = parentMountIndexDatabase()
  if (mount && tableExists(mount, 'doc_mount_chunks')) {
    try {
      mountBackupPath = await runWhenIdle(mount, 'back up the mount index', () =>
        vacuumIntoBackup(mount, getMountIndexDatabasePath()),
      )
      logger.info('[ReapplyProfile] Mount index DB backed up', { mountBackupPath })
    } catch (err) {
      logger.error('[ReapplyProfile] Mount index DB backup failed — aborting', {
        error: getErrorMessage(err),
      })
      throw err
    }

    const result = await reapplyTable('mountIndex', mount, 'doc_mount_chunks', targetDim, normalize)
    perTable.push(result)
    logger.info('[ReapplyProfile] doc_mount_chunks', result)

    try {
      await runWhenIdle(mount, 'vacuum the mount index', () => mount.exec('VACUUM'))
    } catch (err) {
      logger.warn('[ReapplyProfile] VACUUM on mount DB failed (non-fatal)', {
        error: getErrorMessage(err),
      })
    }
  }

  // Invalidate any in-memory caches that hold stale (now-truncated) vectors.
  // `invalidateAll` also tells the job child to drop its mount-chunk cache
  // (the dispatcher's listener forwards it).
  try {
    invalidateMountChunkCacheAll()
  } catch (err) {
    logger.warn('[ReapplyProfile] Failed to invalidate mount-chunk cache', {
      error: getErrorMessage(err),
    })
  }
  try {
    memoryIndex.reloadAll()
  } catch (err) {
    logger.warn('[ReapplyProfile] Failed to drop the memory index caches', {
      error: getErrorMessage(err),
    })
  }

  const totalTruncated = perTable.reduce((sum, r) => sum + r.truncated, 0)
  const durationMs = Date.now() - startTime

  logger.info('[ReapplyProfile] Completed', {
    profileId: profile.id,
    targetDim,
    totalTruncated,
    durationMs,
    backupPath,
    mountBackupPath,
  })

  return {
    profileId: profile.id,
    targetDimensions: targetDim,
    perTable,
    totalTruncated,
    durationMs,
    backupPath,
    mountBackupPath,
  }
}

/**
 * Host side of the `reapplyEmbeddingProfile` host-RPC: look the profile up
 * and run the pass on the parent's connections.
 */
export async function runEmbeddingProfileReapply(
  request: ReapplyEmbeddingProfileRequest,
): Promise<ReapplyEmbeddingProfileResult> {
  logger.debug('[ReapplyProfile] Re-apply requested', { profileId: request.profileId })
  const profile = await getRepositories().embeddingProfiles.findById(request.profileId)
  if (!profile) {
    throw new Error(`Embedding profile not found: ${request.profileId}`)
  }
  return reapplyEmbeddingProfile(profile)
}

/**
 * Run the pass from wherever the caller is: directly in the parent, over
 * host-RPC from the job child. In the child, the caches this process holds
 * are dropped once the parent has finished (the parent drops its own).
 */
export async function requestEmbeddingProfileReapply(
  request: ReapplyEmbeddingProfileRequest,
): Promise<ReapplyEmbeddingProfileResult> {
  if (!isJobChild()) return runEmbeddingProfileReapply(request)

  logger.debug('[ReapplyProfile] Asking the parent to re-apply the profile', { profileId: request.profileId })
  const { callHost } = await import('@/lib/background-jobs/child/host-rpc-client')
  const result = await callHost<ReapplyEmbeddingProfileResult>('reapplyEmbeddingProfile', request)

  // This process's caches still hold the wider vectors.
  try {
    invalidateMountChunkCacheAll()
    memoryIndex.reloadAll()
  } catch (err) {
    logger.warn('[ReapplyProfile] Failed to drop the job child caches', {
      error: getErrorMessage(err),
    })
  }
  return result
}
