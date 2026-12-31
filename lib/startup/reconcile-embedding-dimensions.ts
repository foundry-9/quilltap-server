/**
 * Embedding dimension reconciliation (startup self-heal)
 *
 * There is exactly one embedding standard per instance: the vectors the
 * default embedding profile produces. This pass runs on every boot and makes
 * the stored corpus conform to it, across every embedding-bearing store:
 *
 *   - memories               (main DB — re-embedded via reindex; the row is
 *                             the memory index, so a non-conforming vector
 *                             is skipped by search until it is replaced)
 *   - conversation_chunks    (main DB — re-embedded via reindex; stale chats
 *                             are treated like any other chat, since chunk
 *                             embeddings are never cold-tiered)
 *   - help_docs              (main DB — re-embedded via reindex)
 *   - doc_mount_chunks       (mount index DB — enabled mounts re-embedded)
 *
 * How this state arises: historically, switching WHICH profile was the
 * default did not trigger a re-embed (only editing an already-default
 * profile's provider/model did), so a TF-IDF-era corpus could survive under
 * a neural default indefinitely — stored 258-d vectors silently skipped by
 * every cosine scan, and warned about on every housekeeping pass. The
 * profile routes now trigger the reindex at switch time; this pass is the
 * recurring safety net for corpora already in that state, for kills mid-
 * reindex, and for any future writer that slips a non-conforming vector in.
 *
 * Cheap when clean: one COUNT per table (format-aware SQL on the blob
 * header), no rows hydrated. When non-conforming vectors ARE found, the
 * repair work is enqueued as a `mismatched-dim` EMBEDDING_REINDEX_ALL rather
 * than run inline, so a big backlog can't block the loading screen. Rows that
 * can never be embedded under the default profile are excluded from the "needs
 * work" count: they would otherwise re-enqueue a reindex on every boot with no
 * progress. A row that failed for a passing reason, such as a provider that was
 * down, is counted and tried again (`listUnembeddableIds`). A document-store
 * chunk with no vector is never counted, failed or not: the phase after this one
 * queues it (`lib/startup/requeue-unembedded-chunks.ts`).
 *
 * Skipped entirely for BUILTIN (TF-IDF) defaults: their dimension is the
 * fitted vocabulary size, which the refit pipeline owns.
 *
 * Runs in the parent (the sole DB writer), like the other startup self-heals.
 *
 * @module startup/reconcile-embedding-dimensions
 */

import type { Database as DatabaseType } from 'better-sqlite3'
import { createServiceLogger } from '@/lib/logging/create-logger'
import { EMBEDDING_DIM_SQL } from '@/lib/embedding/float32-conversion'
import { listUnembeddableIds } from '@/lib/embedding/unembeddable'
import type { EmbeddableEntityType } from '@/lib/schemas/types'
import { tableExists } from '@/lib/database/backends/sqlite/introspection'
import { readEach } from '@/lib/database/repositories/read-each'
import { getErrorMessage } from '@/lib/error-utils'

const logger = createServiceLogger('Startup:EmbeddingDimReconcile')

export interface EmbeddingDimensionReconcileResult {
  /** Target dimension enforced, or null when the pass was skipped. */
  targetDimensions: number | null
  /** Why the pass was skipped, if it was. */
  skippedReason: 'no-profile' | 'builtin-profile' | 'no-fixed-dim' | 'db-unavailable' | null
  /** Recoverable non-conforming rows found, per table. */
  mismatched: {
    memories: number
    conversationChunks: number
    helpDocs: number
    mountChunks: number
  }
  /** Whether a mismatched-dim reindex was enqueued. */
  reindexEnqueued: boolean
}

const EMPTY_RESULT: Omit<EmbeddingDimensionReconcileResult, 'targetDimensions' | 'skippedReason'> = {
  mismatched: { memories: 0, conversationChunks: 0, helpDocs: 0, mountChunks: 0 },
  reindexEnqueued: false,
}

/** WHERE fragment: embedding present and not at the target dimension. */
const NONCONFORMING = `embedding IS NOT NULL AND ${EMBEDDING_DIM_SQL} != ?`

/**
 * Exclusion fragment for rows that can never be embedded (oversize,
 * over-context), which must not keep re-triggering reindexes. `?` binds their
 * ids, from {@link unembeddable}.
 */
const NOT_UNEMBEDDABLE = `"id" NOT IN (SELECT value FROM json_each(?))`

/** The bind for {@link NOT_UNEMBEDDABLE}: a JSON array. `mainDb` holds `embedding_status`. */
const unembeddable = (mainDb: DatabaseType, entityType: EmbeddableEntityType, profileId: string): string =>
  JSON.stringify(listUnembeddableIds(mainDb, entityType, profileId))

function countNonconforming(
  db: DatabaseType,
  table: string,
  targetDim: number,
  entityType: EmbeddableEntityType,
  profileId: string,
  opts: { includeNull?: boolean } = {},
): number {
  // For memories and help docs a NULL embedding is also non-conforming —
  // nothing else re-embeds it. Conversation chunks are NOT counted when NULL:
  // that is simply "not embedded yet" (a fresh chunk, or one the embedder
  // hasn't gotten to), and the conversation-render reconcile
  // (`lib/startup/reconcile-conversation-rendering.ts`) already owns healing
  // that gap. Mount chunks' NULLs belong to `requeue-unembedded-chunks.ts`.
  const where = opts.includeNull ? `(embedding IS NULL OR ${NONCONFORMING})` : NONCONFORMING
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE ${where} AND ${NOT_UNEMBEDDABLE}`)
    .get(targetDim, unembeddable(db, entityType, profileId)) as { n: number }
  return row.n
}

/**
 * Reconcile every stored embedding against the default profile's dimension.
 * Never throws into the startup path.
 */
export async function reconcileEmbeddingDimensions(): Promise<EmbeddingDimensionReconcileResult> {
  try {
    return await runReconcile()
  } catch (error) {
    logger.error('Embedding dimension reconcile failed', {
      error: getErrorMessage(error),
    })
    return { targetDimensions: null, skippedReason: null, ...EMPTY_RESULT }
  }
}

async function runReconcile(): Promise<EmbeddingDimensionReconcileResult> {
  const { getRawDatabase } = await import('@/lib/database/backends/sqlite/client')
  const db = getRawDatabase()
  if (!db) {
    return { targetDimensions: null, skippedReason: 'db-unavailable', ...EMPTY_RESULT }
  }

  // Resolve the default profile straight off the row — this runs before some
  // subsystems are up, and all we need are four columns.
  const profile = db
    .prepare(
      `SELECT id, userId, provider, dimensions, truncateToDimensions
       FROM embedding_profiles WHERE isDefault = 1 LIMIT 1`,
    )
    .get() as
    | {
        id: string
        userId: string
        provider: string
        dimensions: number | null
        truncateToDimensions: number | null
      }
    | undefined

  if (!profile) {
    return { targetDimensions: null, skippedReason: 'no-profile', ...EMPTY_RESULT }
  }
  if (profile.provider === 'BUILTIN') {
    return { targetDimensions: null, skippedReason: 'builtin-profile', ...EMPTY_RESULT }
  }

  const targetDim = profile.truncateToDimensions ?? profile.dimensions
  if (!targetDim || targetDim <= 0) {
    logger.warn('Default embedding profile has no fixed dimension; cannot enforce conformance', {
      profileId: profile.id,
      provider: profile.provider,
    })
    return { targetDimensions: null, skippedReason: 'no-fixed-dim', ...EMPTY_RESULT }
  }

  const result: EmbeddingDimensionReconcileResult = {
    targetDimensions: targetDim,
    skippedReason: null,
    ...EMPTY_RESULT,
    mismatched: { ...EMPTY_RESULT.mismatched },
  }

  // ---- Count what still needs re-embedding (recoverable rows only).
  if (tableExists(db, 'memories')) {
    // characterId guard mirrors the reindex fan-out (it enumerates characters
    // from memories.characterId) — a row it can't reach must not re-trigger
    // the sweep every boot.
    const row = db
      .prepare(
        `SELECT COUNT(*) AS n FROM "memories"
         WHERE (embedding IS NULL OR ${NONCONFORMING})
           AND "characterId" IS NOT NULL
           AND ${NOT_UNEMBEDDABLE}`,
      )
      .get(targetDim, unembeddable(db, 'MEMORY', profile.id)) as { n: number }
    result.mismatched.memories = row.n
  }
  if (tableExists(db, 'conversation_chunks') && tableExists(db, 'chats')) {
    // Restricted to chunks whose chat still exists: the reindex handler only
    // walks chats it can enumerate, so counting orphaned chunks would
    // re-enqueue a sweep on every boot that can never make progress. Stale
    // chats are counted like any other — their chunk embeddings are never
    // cold-tiered.
    result.mismatched.conversationChunks = await countNonconformingChunks(db, targetDim, profile.id)
  }
  if (tableExists(db, 'help_docs')) {
    result.mismatched.helpDocs = countNonconforming(
      db, 'help_docs', targetDim, 'HELP_DOC', profile.id, { includeNull: true },
    )
  }
  result.mismatched.mountChunks = await countNonconformingMountChunks(db, targetDim, profile.id)

  const totalMismatched =
    result.mismatched.memories +
    result.mismatched.conversationChunks +
    result.mismatched.helpDocs +
    result.mismatched.mountChunks

  if (totalMismatched > 0) {
    result.reindexEnqueued = await enqueueMismatchedReindex(profile.id)
  }

  if (totalMismatched > 0) {
    logger.info('Embedding dimension reconcile found non-conforming vectors', {
      profileId: profile.id,
      targetDimensions: targetDim,
      ...result.mismatched,
      reindexEnqueued: result.reindexEnqueued,
    })
  } else {
    logger.debug('Embedding dimension reconcile: corpus conforms', {
      profileId: profile.id,
      targetDimensions: targetDim,
    })
  }

  return result
}

/**
 * Count non-conforming conversation chunks that the reindex handler can
 * actually reach: the chat must still exist (orphaned chunks would otherwise
 * re-trigger a futile reindex on every boot). Stale chats are counted like
 * any other chat — chunk embeddings are never cold-tiered.
 */
async function countNonconformingChunks(
  db: DatabaseType,
  targetDim: number,
  profileId: string,
): Promise<number> {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM "conversation_chunks"
       WHERE ${NONCONFORMING}
         AND "chatId" IN (SELECT "id" FROM "chats")
         AND ${NOT_UNEMBEDDABLE}`,
    )
    .get(targetDim, unembeddable(db, 'CONVERSATION_CHUNK', profileId)) as { n: number }
  return row.n
}

/**
 * Count the document chunks whose vector has another width and that the reindex
 * would queue. Which those are is asked of the same rule (`chunksToEmbed`), store
 * by store, so that a chunk nothing re-embeds asks for no reindex at every start:
 * one of a closed file, or of a file whose record is damaged or missing. A store
 * that takes no vectors at this time is left out too (`storeTakesVectors`).
 *
 * The chunks that can never be embedded come from the main DB (`embedding_status`).
 */
async function countNonconformingMountChunks(
  mainDb: DatabaseType,
  targetDim: number,
  profileId: string,
): Promise<number> {
  try {
    const { getRawMountIndexDatabase } = await import(
      '@/lib/database/backends/sqlite/mount-index-client'
    )
    const mountDb = getRawMountIndexDatabase()
    if (!mountDb || !tableExists(mountDb, 'doc_mount_points') || !tableExists(mountDb, 'doc_mount_chunks')) return 0

    const byStore = new Map<string, Array<{ linkId: string }>>()
    const rows = mountDb
      .prepare(
        `SELECT "mountPointId", "linkId" FROM "doc_mount_chunks"
         WHERE ${NONCONFORMING} AND ${NOT_UNEMBEDDABLE}
           AND "mountPointId" IN (SELECT id FROM doc_mount_points WHERE enabled = 1)`,
      )
      .all(targetDim, unembeddable(mainDb, 'MOUNT_CHUNK', profileId)) as Array<{ mountPointId: string; linkId: string }>
    if (rows.length === 0) return 0
    for (const { mountPointId, linkId } of rows) {
      const chunks = byStore.get(mountPointId)
      if (chunks) chunks.push({ linkId })
      else byStore.set(mountPointId, [{ linkId }])
    }

    const { getRepositories } = await import('@/lib/repositories/factory')
    const { chunksToEmbed, storeTakesVectors } = await import('@/lib/mount-index/chunks-to-embed')
    let count = 0
    const { rows: stores } = await readEach(byStore.keys(), (id) => getRepositories().docMountPoints.findById(id))
    for (const [mountPointId, store] of stores) {
      if (await storeTakesVectors(store)) count += (await chunksToEmbed(mountPointId, byStore.get(mountPointId) ?? [])).open.length
    }
    return count
  } catch (error) {
    logger.warn('Mount-chunk dimension check skipped', {
      error: getErrorMessage(error),
    })
    return 0
  }
}

/**
 * Enqueue a mismatched-dim EMBEDDING_REINDEX_ALL, deduping against one
 * already pending/processing so repeated boots while a backlog drains cannot
 * stack duplicate sweeps.
 */
async function enqueueMismatchedReindex(profileId: string): Promise<boolean> {
  const { getRepositories } = await import('@/lib/repositories/factory')
  const { enqueueEmbeddingReindexAll } = await import('@/lib/background-jobs/queue-service')

  const repos = getRepositories()
  const recent = await repos.backgroundJobs.findRecentByType('EMBEDDING_REINDEX_ALL', 10)
  const alreadyQueued = recent.some(
    (job) => job.status === 'PENDING' || job.status === 'PROCESSING',
  )
  if (alreadyQueued) {
    logger.info('Mismatched-dim reindex already queued; not enqueueing another')
    return false
  }

  await enqueueEmbeddingReindexAll({ profileId, scope: 'mismatched-dim' })
  return true
}
