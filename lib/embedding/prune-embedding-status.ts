/**
 * Drop `embedding_status` rows whose entity or profile no longer exists (#624).
 *
 * A status row is written for each (entity, profile) an embedding job is
 * queued for, but a document's chunks are replaced on every re-chunk (an
 * edit, a store rescan, a file or store removed) in the mount-index database,
 * and nothing there can reach the main database's status table in the same
 * write. So the rows for retired chunks are collected here instead: every
 * `MOUNT_CHUNK` row whose chunk is not in `doc_mount_chunks`, and every row
 * of a profile that has been deleted. Without this, a profile's pending and
 * failed counts never reach zero, and a re-embedding marks thousands of dead
 * rows pending for good.
 *
 * Called at start-up, at the start of a full re-embedding (before every row is
 * marked pending), after a store's embedding pass (coalesced instance-wide),
 * and by an embedding job that finds its chunk gone. Safe in the job child:
 * the reads are reads and the deletes are buffered writes the parent replays.
 *
 * When the mount index cannot be read the chunk half deletes nothing: an
 * unreadable index must never look like an empty one. Likewise the profile
 * half reads the profiles strictly: an unreadable profile table deletes no
 * profile's rows.
 *
 * @module embedding/prune-embedding-status
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { getRepositories } from '@/lib/repositories/factory'
import { createKeyedCoalescer } from '@/lib/utils/coalesce-by-key'
import { getErrorMessage } from '@/lib/error-utils'

const logger = createServiceLogger('Embedding:PruneStatus')

export interface EmbeddingStatusPruneResult {
  /** `MOUNT_CHUNK` rows removed because their chunk is gone. */
  deadChunkRows: number
  /** Rows removed because their embedding profile is gone. */
  deadProfileRows: number
  /** True when the mount index could not be read, so no chunk rows were judged. */
  mountIndexUnavailable: boolean
}

type Repos = ReturnType<typeof getRepositories>

/**
 * Remove the status rows of retired mount chunks and deleted profiles.
 * Never throws; failures are logged and counted as nothing removed.
 */
export async function pruneEmbeddingStatus(repos: Repos = getRepositories()): Promise<EmbeddingStatusPruneResult> {
  const result: EmbeddingStatusPruneResult = { deadChunkRows: 0, deadProfileRows: 0, mountIndexUnavailable: false }
  try {
    const chunkIds = await repos.embeddingStatus.listEntityIdsByType('MOUNT_CHUNK')
    if (chunkIds.length > 0) {
      const existing = await repos.docMountChunks.findExistingIds(chunkIds)
      if (existing === null) {
        result.mountIndexUnavailable = true
        logger.debug('Mount index unreadable; mount chunk status rows left as they are', { rows: chunkIds.length })
      } else {
        const dead = chunkIds.filter(id => !existing.has(id))
        if (dead.length > 0) {
          // The return is the synthetic `undefined` in the job child; count what was asked.
          await repos.embeddingStatus.deleteByEntityIds('MOUNT_CHUNK', dead)
          result.deadChunkRows = dead.length
        }
      }
    }

    const statusProfileIds = await repos.embeddingStatus.listProfileIds()
    if (statusProfileIds.length > 0) {
      // Strict read: `findAll` answers a failed read with [], which would
      // read as "every profile deleted" and drop every profile's rows. A
      // throw here lands in the catch below and removes nothing more.
      const live = new Set((await repos.embeddingProfiles.findAllOrThrow()).map(p => p.id))
      logger.debug('Live embedding profiles read for the prune', { live: live.size, statusProfiles: statusProfileIds.length })
      for (const profileId of statusProfileIds) {
        if (live.has(profileId)) continue
        await repos.embeddingStatus.deleteByProfileId(profileId)
        result.deadProfileRows++
      }
    }

    if (result.deadChunkRows > 0 || result.deadProfileRows > 0) {
      logger.info('Pruned embedding status rows for entities that no longer exist', { ...result })
    } else {
      logger.debug('Embedding status rows all belong to live entities', { ...result })
    }
  } catch (error) {
    logger.warn('Embedding status prune failed', { error: getErrorMessage(error) })
  }
  return result
}

const coalescePrune = createKeyedCoalescer('embedding.pruneStatus')

/**
 * {@link pruneEmbeddingStatus}, coalesced: one running and one queued behind
 * it, so a burst of store passes runs it at most twice.
 */
export function schedulePruneEmbeddingStatus(): Promise<EmbeddingStatusPruneResult> {
  return coalescePrune('all', () => pruneEmbeddingStatus())
}
