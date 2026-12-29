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
 *   - The stored vectors are the default profile's, at the settings it has.
 *     When another profile is made the default, or a setting that decides its
 *     vectors is changed (`OUTPUT_SETTINGS`), the pass ends where it is: the
 *     longer vectors may be from the new settings. A change saved through the
 *     profile routes queues its own re-embedding or re-apply; an overwriting
 *     import of the default profile queues nothing, during a pass or without
 *     one. Every backup and every page goes through
 *     `whileStandard`, which asks; `reapply-standard.test.ts` fails on one
 *     that does not.
 *   - A page is read, shortened and written in one transaction, so a vector
 *     embedded again meanwhile is never overwritten by the old one.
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
import { withConnectionTurn } from '@/lib/database/connection-turn'
import { DatabaseUnavailableError } from '@/lib/database/repository-errors'
import { unitOfWork } from '@/lib/database/unit-of-work'
import { getMountIndexDatabasePath, getSQLiteDatabasePath } from '@/lib/paths'
import { getRepositories } from '@/lib/repositories/factory'
import { invalidateAll as invalidateMountChunkCacheAll } from '@/lib/mount-index/mount-chunk-cache'
import { memoryIndex } from '@/lib/memory/index-store'
import { readDefaultEmbeddingProfile } from '@/lib/embedding/default-profile'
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

const MAIN_DB_TABLES = ['memories', 'conversation_chunks', 'help_docs', 'help_doc_chunks'] as const

/** What the job child sends the parent: ids only, never a vector. */
export interface ReapplyEmbeddingProfileRequest {
  profileId: string
}

/**
 * Compact a database while no transaction is open on the connection. A job's
 * results and an overwriting import hold theirs open around awaited calls, and
 * hold the connection's turn meanwhile: `VACUUM` is refused inside one. It
 * waits as long as they take. It changes no vector, so it does not ask.
 */
function vacuum(database: 'main' | 'mountIndex', db: DatabaseType): Promise<void> {
  return withConnectionTurn(database, 're-apply embedding profile: vacuum', async () => { db.exec('VACUUM') })
}

/**
 * The settings that decide which vectors a profile makes. A change of one saved
 * on the default profile through its route queues a re-embedding or a re-apply
 * (`reembedAfterUpdate`, `lib/profiles/routes/descriptors.ts`). An import that
 * overwrites the default profile (`importProfilesOfKind`) queues neither, so
 * after one the vectors stay as they are until a re-embedding is asked for or
 * the start-up check finds their length wrong. `normalizeL2` is not among them:
 * no job follows its change on any path, so the pass goes on and each page takes
 * the value of then.
 * `reapply-standard.test.ts` holds this list equal to the one a save goes by.
 */
export const OUTPUT_SETTINGS = ['provider', 'modelName', 'dimensions', 'truncateToDimensions'] as const

/** The default profile as it is now, if it is still what the pass began with. Throws when it cannot be read. */
async function currentStandard(began: EmbeddingProfile): Promise<EmbeddingProfile | null> {
  const current = await readDefaultEmbeddingProfile()
  const changed = OUTPUT_SETTINGS.filter((name) => (current?.[name] ?? null) !== (began[name] ?? null))
  if (current?.id === began.id && changed.length === 0) return current
  logger.info('[ReapplyProfile] The default embedding profile is not what this pass is for', {
    profileId: began.id, defaultProfileId: current?.id ?? null, changed,
  })
  return null
}

const STOPPED = Symbol('the standard of the stored vectors has changed')

/**
 * Take a turn on the connection and, in it, ask whether the default profile is
 * still what the pass began with; only then run the synchronous step, with the
 * profile as it is now. The step follows the answer with no wait between them
 * but promises, so nothing that called a provider meanwhile lands there.
 */
function whileStandard<T>(
  database: 'main' | 'mountIndex',
  what: string,
  began: EmbeddingProfile,
  step: (current: EmbeddingProfile, who: string) => T,
): Promise<T | typeof STOPPED> {
  const who = `re-apply embedding profile: ${what}`
  return withConnectionTurn(database, who, async () => {
    const current = await currentStandard(began)
    return current ? step(current, who) : STOPPED
  })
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
  /**
   * Another profile was made the default, or the default's output settings were
   * changed, and the pass ended there; `perTable` is what it had done.
   */
  stopped: boolean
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
  // A damaged one keeps its connection open, and a unit of work on it is refused.
  const degraded = isMountIndexDegraded()
  const db = degraded ? null : getRawMountIndexDatabase()
  if (!db) {
    logger.warn('[ReapplyProfile] The mount index is not open in this process or is degraded; doc_mount_chunks is left alone', { degraded })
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

/** What a pass began with: the profile, whose vectors they are, and the length it asks for. */
interface PassTarget {
  profile: EmbeddingProfile
  targetDim: number
}

/**
 * Walk one table and rewrite any embedding BLOBs longer than the target, a
 * page of rows at a time in id order. Each page takes one turn on the
 * connection, asks whether the standard still holds, and is then read,
 * shortened and written in one transaction. The event loop gets its turns
 * between pages (`forEachRow`) so the parent keeps serving requests. Answers
 * false when the standard has changed; `result` then counts the pages before
 * that.
 */
async function reapplyTable(
  database: 'main' | 'mountIndex',
  table: string,
  { profile, targetDim }: PassTarget,
  result: TableReapplyResult,
): Promise<boolean> {
  let finished = true
  async function* pages(): AsyncGenerator<RewrittenPage, void, undefined> {
    for (let after: string | null = ''; after !== null;) {
      const afterId: string = after
      const page: RewrittenPage | typeof STOPPED = await whileStandard(database, table, profile, ({ normalizeL2 }, who) =>
        unitOfWork(database, who, ({ db }) => rewritePage(db, table, afterId, targetDim, normalizeL2 !== false)))
      if (page === STOPPED) {
        finished = false
        return
      }
      yield page
      after = page.lastId
    }
  }

  // Counted once the page has landed.
  await forEachRow(pages(), (page) => {
    result.truncated += page.truncated
    result.alreadyAtTarget += page.alreadyAtTarget
    result.shorterThanTarget += page.shorterThanTarget
    result.degenerate += page.degenerate
    if (page.truncated > 0) {
      logger.debug('[ReapplyProfile] Page rewritten', { table, rows: page.truncated, truncated: result.truncated })
    }
  })
  return finished
}

/** What one page held. `lastId` is null when it was the last one. */
type RewrittenPage = Omit<TableReapplyResult, 'table'> & { lastId: string | null }

/** Shorten the page of `table` after `afterId`. */
function rewritePage(db: DatabaseType, table: string, afterId: string, targetDim: number, normalize: boolean): RewrittenPage {
  const counts = { truncated: 0, alreadyAtTarget: 0, shorterThanTarget: 0, degenerate: 0 }
  const rows = db
    .prepare(`SELECT id, embedding FROM "${table}" WHERE embedding IS NOT NULL AND id > ? ORDER BY id LIMIT ?`)
    .all(afterId, PAGE_SIZE) as { id: string; embedding: Buffer | string | null }[]
  const update = db.prepare(`UPDATE "${table}" SET embedding = ? WHERE id = ?`)

  for (const row of rows) {
    if (!row.embedding || typeof row.embedding === 'string') continue
    // Dimensions must come from the decoded vector, not the byte length —
    // blobs may be legacy raw Float32 OR the self-describing quantized format
    // (different bytes-per-dimension).
    const src = blobToFloat32(row.embedding)
    if (src.length === targetDim) {
      counts.alreadyAtTarget++
      continue
    }
    if (src.length < targetDim) {
      counts.shorterThanTarget++
      continue
    }

    const { dst, magnitude } = sliceAndNormalize(src, targetDim, normalize)

    if (magnitude < ZERO_MAG) {
      counts.degenerate++
      continue
    }

    update.run(float32ToBlob(dst), row.id)
    counts.truncated++
  }
  return { ...counts, lastId: rows.length < PAGE_SIZE ? null : rows[rows.length - 1].id }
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
 * Ends early, with `stopped` set, when the profile is not the default one,
 * stops being it, or has a setting that decides its vectors changed. Throws if
 * the default cannot be read, if the profile lacks a `truncateToDimensions`
 * setting, or if every stored vector is *shorter* than the target (which would
 * require re-embedding, not slicing).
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

  const target: PassTarget = { profile, targetDim }
  const result: ReapplyEmbeddingProfileResult = {
    profileId: profile.id,
    targetDimensions: targetDim,
    perTable: [],
    totalTruncated: 0,
    durationMs: 0,
    backupPath: null,
    mountBackupPath: null,
    stopped: false,
  }

  if (!(await currentStandard(profile))) {
    result.stopped = true
    logger.info('[ReapplyProfile] Vectors left as they are', { profileId: profile.id })
    return result
  }

  const observedMax = maxStoredDimension()
  if (observedMax === 0) {
    logger.info('[ReapplyProfile] No stored embeddings found; nothing to do', {
      profileId: profile.id,
      targetDim,
    })
    result.durationMs = Date.now() - startTime
    return result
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
    normalize: profile.normalizeL2 !== false,
    observedMax,
  })

  try {
    result.stopped = !(await rewriteMainDatabase(target, result) && await rewriteMountIndex(target, result))
  } finally {
    // Also when it ended early or failed: the pages before that are rewritten.
    dropVectorCaches()
    result.totalTruncated = result.perTable.reduce((sum, r) => sum + r.truncated, 0)
    result.durationMs = Date.now() - startTime
  }

  logger.info(
    result.stopped
      ? '[ReapplyProfile] The default embedding profile was changed; stopped where it was'
      : '[ReapplyProfile] Completed',
    { ...result, targetDim },
  )
  return result
}

/** Rewrite one table into a new line of the report. False: the standard has changed. */
async function rewriteInto(
  result: ReapplyEmbeddingProfileResult,
  database: 'main' | 'mountIndex',
  table: string,
  target: PassTarget,
): Promise<boolean> {
  const counts: TableReapplyResult = { table, truncated: 0, alreadyAtTarget: 0, shorterThanTarget: 0, degenerate: 0 }
  result.perTable.push(counts)
  const finished = await reapplyTable(database, table, target, counts)
  logger.info(`[ReapplyProfile] ${table}`, { ...counts, finished })
  return finished
}

/** Back the main database up, rewrite its tables, and reclaim the space. False: stopped partway. */
async function rewriteMainDatabase(target: PassTarget, result: ReapplyEmbeddingProfileResult): Promise<boolean> {
  const main = requireMainDatabase()
  const mainPath = getSQLiteDatabasePath()

  // The backup comes BEFORE any write.
  try {
    const backup = await whileStandard('main', 'back up the main database', target.profile, () => vacuumIntoBackup(main, mainPath))
    if (backup === STOPPED) return false
    result.backupPath = backup
    logger.info('[ReapplyProfile] Main DB backed up', { backupPath: result.backupPath })
  } catch (err) {
    logger.error('[ReapplyProfile] Main DB backup failed — aborting', {
      error: getErrorMessage(err),
    })
    throw err
  }

  for (const table of MAIN_DB_TABLES) {
    if (!tableExists(main, table)) continue
    if (!(await rewriteInto(result, 'main', table, target))) return false
  }

  // VACUUM main DB to reclaim space.
  try {
    await vacuum('main', main)
  } catch (err) {
    logger.warn('[ReapplyProfile] VACUUM on main DB failed (non-fatal)', {
      error: getErrorMessage(err),
    })
  }
  return true
}

/** The same for the mount index, on the parent's own connection. */
async function rewriteMountIndex(target: PassTarget, result: ReapplyEmbeddingProfileResult): Promise<boolean> {
  const mount = parentMountIndexDatabase()
  if (!mount || !tableExists(mount, 'doc_mount_chunks')) return true

  try {
    const backup = await whileStandard('mountIndex', 'back up the mount index', target.profile, () =>
      vacuumIntoBackup(mount, getMountIndexDatabasePath()),
    )
    if (backup === STOPPED) return false
    result.mountBackupPath = backup
    logger.info('[ReapplyProfile] Mount index DB backed up', { mountBackupPath: result.mountBackupPath })
  } catch (err) {
    logger.error('[ReapplyProfile] Mount index DB backup failed — aborting', {
      error: getErrorMessage(err),
    })
    throw err
  }

  if (!(await rewriteInto(result, 'mountIndex', 'doc_mount_chunks', target))) return false

  try {
    await vacuum('mountIndex', mount)
  } catch (err) {
    logger.warn('[ReapplyProfile] VACUUM on mount DB failed (non-fatal)', {
      error: getErrorMessage(err),
    })
  }
  return true
}

/**
 * Drop the in-memory caches that hold the vectors as they were. In the parent
 * `invalidateAll` also tells the job child to drop its mount-chunk cache (the
 * dispatcher's listener forwards it).
 */
function dropVectorCaches(): void {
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
 * are dropped once the parent has finished or failed (the parent drops its own).
 */
export async function requestEmbeddingProfileReapply(
  request: ReapplyEmbeddingProfileRequest,
): Promise<ReapplyEmbeddingProfileResult> {
  if (!isJobChild()) return runEmbeddingProfileReapply(request)

  logger.debug('[ReapplyProfile] Asking the parent to re-apply the profile', { profileId: request.profileId })
  const { callHost } = await import('@/lib/background-jobs/child/host-rpc-client')
  try {
    return await callHost<ReapplyEmbeddingProfileResult>('reapplyEmbeddingProfile', request)
  } finally {
    // This process's caches may still hold the wider vectors, also when the pass failed partway.
    dropVectorCaches()
  }
}
