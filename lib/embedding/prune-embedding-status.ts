/**
 * Drop `embedding_status` rows whose entity or profile no longer exists
 * (#624, #699).
 *
 * A status row is written for each (entity, profile) an embedding job is
 * queued for, and nothing removes it when the entity goes: a document's
 * chunks are replaced on every re-chunk in the mount-index database (which
 * cannot reach the main database's status table in the same write), a chat's
 * conversation chunks go with the chat or a re-render, a memory is deleted or
 * merged, a help page is dropped. So the rows for entities that are gone are
 * collected here instead, for every entity type with an owning table
 * ({@link STATUS_OWNERS}), and every row of a profile that has been deleted.
 * Without this, a profile's pending and failed counts never reach zero, and a
 * re-embedding marks thousands of dead rows pending for good.
 *
 * The one door for this: never add a second pruner beside it.
 *
 * Called at start-up, at the start of a full re-embedding (before every row is
 * marked pending), after a store's embedding pass (debounced and coalesced
 * instance-wide, #703),
 * by an embedding job that finds its chunk gone, and by the daily maintenance
 * sweep. Safe in the job child: the reads are reads and the deletes are
 * buffered writes the parent replays.
 *
 * When an owning table cannot be read, that type's rows are left as they are:
 * an unreadable table must never look like an empty one. Likewise the profile
 * half reads the profiles strictly: an unreadable profile table deletes no
 * profile's rows, and one whose own row is damaged is there and keeps its rows.
 * With `dryRun` it only counts.
 *
 * @module embedding/prune-embedding-status
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { getRepositories } from '@/lib/repositories/factory'
import { skippedIds } from '@/lib/database/repositories/every-row'
import { createKeyedCoalescer } from '@/lib/utils/coalesce-by-key'
import { processSingleton } from '@/lib/utils/process-singleton'
import { getErrorMessage } from '@/lib/error-utils'
import type { EmbeddableEntityType } from '@/lib/schemas/embedding-job.types'

const logger = createServiceLogger('Embedding:PruneStatus')

type Repos = ReturnType<typeof getRepositories>

/** The entity types whose status rows can be judged, each with its owning table. */
export const STATUS_OWNERS = {
  MOUNT_CHUNK: (repos: Repos) => repos.docMountChunks,
  MEMORY: (repos: Repos) => repos.memories,
  CONVERSATION_CHUNK: (repos: Repos) => repos.conversationChunks,
  HELP_DOC: (repos: Repos) => repos.helpDocs,
} as const satisfies Partial<Record<EmbeddableEntityType, (repos: Repos) => {
  findExistingIds(ids: readonly string[]): Promise<Set<string> | null>
}>>

export type PrunableEntityType = keyof typeof STATUS_OWNERS

const PRUNABLE_TYPES = Object.keys(STATUS_OWNERS) as PrunableEntityType[]

export interface EmbeddingStatusPruneResult {
  /** Rows removed (or, dry, that would be) because their entity is gone, by type. */
  deadEntityRows: Record<PrunableEntityType, number>
  /** Rows removed (or that would be) because their embedding profile is gone. */
  deadProfileRows: number
  /** Types whose owning table could not be read, so none of their rows were judged. */
  unreadable: PrunableEntityType[]
}

function emptyResult(): EmbeddingStatusPruneResult {
  return {
    deadEntityRows: { MOUNT_CHUNK: 0, MEMORY: 0, CONVERSATION_CHUNK: 0, HELP_DOC: 0 },
    deadProfileRows: 0,
    unreadable: [],
  }
}

/** Every row the result counts, entity and profile rows together. */
export function totalPrunedRows(result: EmbeddingStatusPruneResult): number {
  return Object.values(result.deadEntityRows).reduce((a, b) => a + b, 0) + result.deadProfileRows
}

/**
 * Remove the status rows of entities that are gone and of deleted profiles.
 * Never throws; failures are logged and counted as nothing removed. One
 * type's failure leaves the other types to be judged.
 */
export async function pruneEmbeddingStatus(
  repos: Repos = getRepositories(),
  options: { dryRun?: boolean } = {},
): Promise<EmbeddingStatusPruneResult> {
  const result = emptyResult()
  const dryRun = options.dryRun === true

  for (const entityType of PRUNABLE_TYPES) {
    try {
      const ids = await repos.embeddingStatus.listEntityIdsByType(entityType)
      if (ids.length === 0) continue
      const existing = await STATUS_OWNERS[entityType](repos).findExistingIds(ids)
      if (existing === null) {
        result.unreadable.push(entityType)
        logger.debug('Owning table unreadable; status rows left as they are', { entityType, rows: ids.length })
        continue
      }
      const dead = ids.filter(id => !existing.has(id))
      logger.debug('Status rows judged', { entityType, rows: ids.length, dead: dead.length, dryRun })
      if (dead.length === 0) continue
      // The return is the synthetic `undefined` in the job child; count what was asked.
      if (!dryRun) await repos.embeddingStatus.deleteByEntityIds(entityType, dead)
      result.deadEntityRows[entityType] = dead.length
    } catch (error) {
      logger.warn('Embedding status prune failed for one entity type', { entityType, error: getErrorMessage(error) })
    }
  }

  try {
    const statusProfileIds = await repos.embeddingStatus.listProfileIds()
    if (statusProfileIds.length > 0) {
      // A list leaves out a damaged profile and answers a failed read with [],
      // and either would read as "deleted". A throw here lands in the catch
      // below and removes nothing more.
      const { rows, skipped } = await repos.embeddingProfiles.readEvery()
      const live = new Set([...rows.map(p => p.id), ...skippedIds(skipped)])
      logger.debug('Live embedding profiles read for the prune', {
        live: live.size, damaged: skipped.length, statusProfiles: statusProfileIds.length,
      })
      for (const profileId of statusProfileIds) {
        if (live.has(profileId)) continue
        if (!dryRun) await repos.embeddingStatus.deleteByProfileId(profileId)
        result.deadProfileRows++
      }
    }
  } catch (error) {
    logger.warn('Embedding status prune failed for deleted profiles', { error: getErrorMessage(error) })
  }

  if (totalPrunedRows(result) > 0) {
    logger.info(dryRun
      ? 'Embedding status rows for entities that no longer exist (dry run)'
      : 'Pruned embedding status rows for entities that no longer exist', { ...result, dryRun })
  } else {
    logger.debug('Embedding status rows all belong to live entities', { ...result })
  }
  return result
}

const coalescePrune = createKeyedCoalescer('embedding.pruneStatus')

/** Quiet time after the last request before the debounced prune runs (#703). */
export const PRUNE_DEBOUNCE_MS = 5_000
/** Longest a steady stream of requests may hold the prune off. */
export const PRUNE_MAX_WAIT_MS = 60_000

interface DebounceState {
  timer: ReturnType<typeof setTimeout> | null
  /** When the first request of the waiting batch arrived, or null when none waits. */
  firstRequestAt: number | null
}

const debounce = processSingleton<DebounceState>('embedding.pruneStatus.debounce', () => ({
  timer: null,
  firstRequestAt: null,
}))

/**
 * {@link pruneEmbeddingStatus}, debounced then coalesced (#703). Store passes
 * at start-up run one after another, each longer than a prune, so a coalescer
 * alone (which merges only overlapping calls) ran one prune per pass. Each
 * request now pushes the run back to {@link PRUNE_DEBOUNCE_MS} after itself,
 * up to {@link PRUNE_MAX_WAIT_MS} after the first waiting request, and the run
 * goes through the coalescer, so a sequence of passes costs one prune.
 */
export function schedulePruneEmbeddingStatus(): void {
  const now = Date.now()
  if (debounce.firstRequestAt === null) debounce.firstRequestAt = now
  if (debounce.timer) clearTimeout(debounce.timer)
  const delay = Math.max(0, Math.min(PRUNE_DEBOUNCE_MS, debounce.firstRequestAt + PRUNE_MAX_WAIT_MS - now))
  logger.debug('Embedding status prune requested; debounced', { delayMs: delay })
  const timer = setTimeout(() => {
    debounce.timer = null
    debounce.firstRequestAt = null
    void coalescePrune('all', () => pruneEmbeddingStatus())
  }, delay)
  timer.unref?.()
  debounce.timer = timer
}
