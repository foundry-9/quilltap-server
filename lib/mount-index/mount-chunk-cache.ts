/**
 * Mount Chunk In-Memory Cache
 *
 * Keeps the embedded chunks for each document mount point resident in
 * process memory so we don't re-decode thousands of Float32 BLOBs from
 * SQLCipher on every chat turn. The corpus is mostly static; chunks
 * change only when documents are re-indexed or deleted, so the cache is
 * a good fit here.
 *
 * Mirrors the shape of `VectorStoreManager` in `lib/embedding/vector-store.ts`:
 * a Map keyed by mount point, populated lazily on first use, explicitly
 * invalidated by whatever changes a store's chunks.
 *
 * `invalidateMountPoint` is the one door for that. It drops the store's entry
 * in this process and tells the registered listener, which in the parent is
 * the job dispatcher forwarding the same drop to the job child (the child
 * keeps a cache of its own and no write it can see invalidates it). Nobody
 * else notifies the child about a store's chunks.
 *
 * The state is a process singleton: a process may evaluate a module more
 * than once, and an invalidation made through the dispatcher's copy of this
 * module has to reach the cache the routes read (bug 235).
 */

import { getRepositories } from '@/lib/repositories/locator'
import { logger } from '@/lib/logger'
import { processSingleton } from '@/lib/utils/process-singleton'
import { getErrorMessage } from '@/lib/error-utils'
import { isUnreadableError } from '@/lib/database/repository-errors'
import { strictRepositoryFailuresActive, withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'

/**
 * A single chunk with everything `searchDocumentChunks` needs — no further
 * DB round-trips required to render results.
 */
export interface CachedMountChunk {
  id: string
  mountPointId: string
  linkId: string
  chunkIndex: number
  headingContext: string | null
  content: string
  embedding: Float32Array
}

/**
 * What a listener hears, and what the job child is sent, when every store is
 * invalidated at once. No store has this id.
 */
export const ALL_MOUNT_POINTS = '*'

/** Hears each invalidation: a mount point id, or {@link ALL_MOUNT_POINTS}. */
export type MountChunkInvalidationListener = (mountPointId: string) => void

interface MountChunkCacheState {
  cache: Map<string, CachedMountChunk[]>
  /**
   * How many times each store has been invalidated since the last
   * `invalidateAll`. A load notes the count when it starts reading; if it has
   * moved by the time the read returns, the rows predate a write and are not
   * cached.
   */
  generations: Map<string, number>
  /** Bumped by `invalidateAll`, which every load in flight must also notice. */
  epoch: number
  listener: MountChunkInvalidationListener | null
}

const state = processSingleton<MountChunkCacheState>('mountIndex.chunkCache', () => ({
  cache: new Map(),
  generations: new Map(),
  epoch: 0,
  listener: null,
}))

/** Identifies the state a load of `mountPointId` started from. */
function loadToken(mountPointId: string): string {
  return `${state.epoch}:${state.generations.get(mountPointId) ?? 0}`
}

function tellListener(mountPointId: string): void {
  const listener = state.listener
  if (!listener) return
  try {
    listener(mountPointId)
  } catch (error) {
    // The drop in this process has already happened; a listener that cannot
    // pass it on must not turn a committed write into a thrown one.
    logger.warn('Mount chunk cache: invalidation listener failed', {
      mountPointId,
      error: getErrorMessage(error),
    })
  }
}

/**
 * Register the one listener that hears every invalidation made in this
 * process, or clear it with null. The job dispatcher registers at start-up so
 * the job child drops what the parent drops; the child itself registers
 * nothing, so an invalidation it is sent goes no further.
 */
export function setMountChunkInvalidationListener(listener: MountChunkInvalidationListener | null): void {
  state.listener = listener
  logger.debug('Mount chunk cache: invalidation listener set', { registered: listener !== null })
}

/**
 * Load chunks for a single mount point from the repository and freeze them
 * into the cache shape. Read strictly whoever asks: the finder's empty answer
 * for a failed read would be kept as an empty store.
 *
 * @throws when the chunks cannot be read
 */
async function loadMountPoint(mountPointId: string): Promise<CachedMountChunk[]> {
  const repos = getRepositories()
  const chunks = await withStrictRepositoryFailures(() => repos.docMountChunks.findAllWithEmbeddingsByMountPointIds([mountPointId]))

  const cached: CachedMountChunk[] = chunks.map(chunk => ({
    id: chunk.id,
    mountPointId: chunk.mountPointId,
    linkId: chunk.linkId,
    chunkIndex: chunk.chunkIndex,
    headingContext: chunk.headingContext ?? null,
    content: chunk.content,
    // Zod transforms guarantee Float32Array, but guard against the
    // (impossible) legacy number[] shape in case a future schema change drifts.
    embedding: chunk.embedding instanceof Float32Array
      ? chunk.embedding
      : new Float32Array(chunk.embedding as unknown as ArrayLike<number>),
  }))

  return cached
}

/**
 * Return the cached chunks for a set of mount points, loading any that
 * aren't in the cache yet. Order of results is stable per mountPointId
 * but not guaranteed across mount points.
 *
 * A load whose store was invalidated while it was reading answers its caller
 * with what it read but is not cached: the invalidation was about a write the
 * read may not have seen, and caching it would bury that write until the next
 * one.
 *
 * A load that fails is not cached either, so the next call reads again. Outside
 * the strict scope the store is left out of the answer; inside it, this throws.
 */
export async function getChunksForMountPoints(mountPointIds: string[]): Promise<CachedMountChunk[]> {
  const results: CachedMountChunk[] = []
  for (const mountPointId of mountPointIds) {
    let chunks = state.cache.get(mountPointId)
    if (!chunks) {
      const startedFrom = loadToken(mountPointId)
      try {
        chunks = await loadMountPoint(mountPointId)
      } catch (error) {
        if (strictRepositoryFailuresActive() || !isUnreadableError(error)) throw error
        logger.warn('Mount chunk cache: a store could not be read and is left out of this search', {
          mountPointId,
          error: getErrorMessage(error),
        })
        continue
      }
      if (loadToken(mountPointId) === startedFrom) {
        state.cache.set(mountPointId, chunks)
      } else {
        logger.debug('Mount chunk cache: a load raced an invalidation and was not cached', {
          mountPointId,
          chunks: chunks.length,
        })
      }
    }
    results.push(...chunks)
  }
  return results
}

/**
 * Drop the cache entry for a single mount point, here and wherever the
 * listener carries it. Call after any embedding write, chunk delete, move or
 * scan that changes the set of chunks for that mount point, once the change
 * has committed.
 */
export function invalidateMountPoint(mountPointId: string): void {
  state.generations.set(mountPointId, (state.generations.get(mountPointId) ?? 0) + 1)
  if (state.cache.delete(mountPointId)) {
    logger.debug('Mount chunk cache: dropped a store', { mountPointId })
  }
  tellListener(mountPointId)
}

/**
 * Nuke the entire cache, here and wherever the listener carries it. Used when
 * the embedding profile changes and all chunks are going to be re-embedded,
 * and after a sweep that removed or re-filed chunks across stores.
 */
export function invalidateAll(): void {
  const size = state.cache.size
  state.epoch += 1
  state.generations.clear()
  state.cache.clear()
  if (size > 0) {
    logger.debug('Mount chunk cache: dropped every store', { stores: size })
  }
  tellListener(ALL_MOUNT_POINTS)
}
