/**
 * `memoryIndex` — the owner of every memory vector and tier.
 *
 * `memories.embedding` and `memories.tier` are the only stored copy of a
 * memory's vector and tier; the per-character in-process store
 * (`lib/embedding/vector-store.ts`) is a cache of them, loaded with one query
 * and searched by brute-force cosine. This module is the only writer of
 * either column and the only importer of that cache:
 *
 *   - {@link MemoryIndex.upsert} writes a row's embedding (and any fields that
 *     must land in the same update) and puts the vector in the cache;
 *   - {@link MemoryIndex.indexInserted} caches the vector of a row its creator
 *     just inserted *with* its embedding, so a new row is never written twice;
 *   - {@link MemoryIndex.setTier} moves rows between tiers and re-stamps them;
 *   - {@link MemoryIndex.remove} evicts rows `retireMemories` has deleted;
 *   - {@link MemoryIndex.reload} / {@link MemoryIndex.reloadAll} drop a cache,
 *     so the next search reads the rows again.
 *
 * Because the rows are the truth, a cache that fails to update is simply
 * dropped: the next search reloads it. The cache is kept in step only when
 * it is already loaded (or loading); a write to a character nobody has
 * searched costs no load.
 *
 * **In the job child the index is read-only** (invariant 9): every writer here
 * throws. A cache changed by a job that then failed held vectors and tiers that
 * no row had. Admission, the folds, consolidation, demotion and the embedding
 * jobs write in the parent, over host-RPC. A retirement in the child still
 * buffers its row writes ({@link bufferTierMove} among them) and leaves the
 * cache alone. Both caches follow the rows once they have changed: the parent
 * patches the child's ({@link MemoryIndex.takeParentPatch}) or tells it to drop
 * its copy (`child-cache.ts`), and after a job's batch the dispatcher drops both
 * (`lib/background-jobs/host/vector-store-invalidation.ts`).
 *
 * @module memory/index-store/memory-index
 */

import type { Memory, MemoryTier } from '@/lib/schemas/types'
import type { PlannedTierRow } from '@/lib/database/repositories/memories.repository'
import { getRepositories } from '@/lib/repositories/factory'
import { isJobChild } from '@/lib/process/runtime'
import { logger } from '@/lib/logger'
import {
  getVectorStoreManager,
  isHotVector,
  type ICharacterVectorStore,
  type VectorEntry,
  type VectorMetadata,
  type VectorSearchResult,
} from '@/lib/embedding/vector-store'
import { getErrorMessage } from '@/lib/error-utils'

export type { VectorSearchResult as MemoryIndexHit, VectorEntry as MemoryIndexEntryView } from '@/lib/embedding/vector-store'

const log = logger.child({ module: 'memory:index-store' })

/** One vector to write or cache. `tier` defaults to what the row already says. */
export interface MemoryIndexEntry {
  id: string
  embedding: Float32Array
  tier?: MemoryTier
}

/** An upsert entry; `alongside` lands in the same row update as the embedding. */
export interface MemoryIndexUpsert extends MemoryIndexEntry {
  /**
   * Other fields of the row written in the same update, so new text and its
   * vector are never on disk apart (an edit, a reinforcement fold, a digest
   * revision). Never `embedding` or `tier`.
   */
  alongside?: Partial<Omit<Memory, 'embedding' | 'tier' | 'id' | 'characterId'>>
  /**
   * Which text the vector was made from. A writer that read the row, embedded
   * and only then writes gives `embeddedMemoryHash` of the row it read: if the
   * memory changed in between, neither the row nor the cache takes anything of
   * the entry, and the result is null (#907).
   *
   * `'written-together'` is for a writer that holds the admission lock and
   * puts the whole embedded text (every field `embeddedMemoryHash` reads) in
   * `alongside`, so the vector fits whatever the row held before. Never for a
   * vector written alone.
   */
  madeFrom: string | 'written-together'
}

export interface MemoryIndexSearchOptions {
  limit: number
  /** Recall paths read the hot tier only; admission and the search tool read both. */
  hotOnly: boolean
  /** Ids to leave out of the scan (they never take a top-K slot). */
  exclude?: ReadonlySet<string>
  /**
   * When present, only these ids are scored (a date window's rows, read by
   * event time in SQL). Composes with `hotOnly` and `exclude`.
   */
  includeIds?: ReadonlySet<string>
}

/** What the index holds for a character, measured against a query's length. */
export interface MemoryIndexShape {
  size: number
  /** The most common vector length, or null when the index is empty. */
  dominantDimensions: number | null
  /** Entries whose length equals the query's — the ones a search can score. */
  matching: number
}

/** Everything that writes throws in the job child, but for `takeParentPatch`. */
export interface MemoryIndex {
  search(characterId: string, vector: Float32Array, opts: MemoryIndexSearchOptions): Promise<VectorSearchResult[]>
  shape(characterId: string, queryDimensions: number): Promise<MemoryIndexShape>
  entries(characterId: string): Promise<VectorEntry[]>
  upsert(characterId: string, entries: readonly MemoryIndexUpsert[]): Promise<Array<Memory | null>>
  indexInserted(characterId: string, entries: readonly MemoryIndexEntry[]): Promise<void>
  setTier(
    characterId: string,
    ids: readonly string[],
    tier: MemoryTier,
    extra?: Partial<Pick<Memory, 'supersededById' | 'consolidatedAt'>>,
  ): Promise<number>
  /**
   * Send cold those of the planned rows that the cap may still demote as they
   * stand (`updateTierWhereDemotable`). Answers the ids that moved.
   */
  demote(characterId: string, planned: readonly PlannedTierRow[]): Promise<string[]>
  remove(characterId: string, ids: readonly string[]): Promise<number>
  /** The job child's half of `patchChildMemoryIndex`: cache the rows the parent says it has written. */
  takeParentPatch(characterId: string, entries: readonly MemoryIndexEntry[]): Promise<void>
  reload(characterId: string): void
  reloadAll(): void
}

/**
 * Run a cache mutation against the character's store if it is loaded or
 * loading. A failure drops the cache — the rows are already right, and the
 * next search reloads them — and is never rethrown.
 */
async function withLoadedStore(
  characterId: string,
  what: string,
  mutate: (store: ICharacterVectorStore) => Promise<number> | number,
): Promise<number> {
  const manager = getVectorStoreManager()
  try {
    const store = await manager.getLoadedStore(characterId)
    if (!store) return 0
    return await mutate(store)
  } catch (error) {
    manager.unloadStore(characterId)
    log.warn('Memory index cache update failed; dropped the cache so the next search reloads it', {
      characterId,
      what,
      error: getErrorMessage(error),
    })
    return 0
  }
}

function requireParent(what: string): void {
  if (isJobChild()) throw new Error(`memoryIndex.${what} runs in the parent; the job child's index is read-only`)
}

/**
 * The tier move of a retirement that runs in the job child (`retireMemories`):
 * the row write alone, buffered with the job. The cache is left as the rows
 * are, and the dispatcher drops it once the batch has landed.
 */
export async function bufferTierMove(
  characterId: string,
  ids: readonly string[],
  tier: MemoryTier,
  extra: Partial<Pick<Memory, 'supersededById' | 'consolidatedAt'>>,
): Promise<void> {
  if (!isJobChild()) throw new Error('bufferTierMove is for the job child; the parent moves tiers through memoryIndex.setTier')
  await getRepositories().memories.updateTierBulk(characterId, [...ids], tier, extra)
  log.debug('Buffered a tier move with the job; the index follows once it lands', { characterId, tier, requested: ids.length })
}

function metadataFor(characterId: string, id: string, tier: MemoryTier): VectorMetadata {
  return { memoryId: id, characterId, tier }
}

class ProcessMemoryIndex implements MemoryIndex {
  async search(
    characterId: string,
    vector: Float32Array,
    opts: MemoryIndexSearchOptions,
  ): Promise<VectorSearchResult[]> {
    const store = await getVectorStoreManager().getStore(characterId)
    const exclude = opts.exclude && opts.exclude.size > 0 ? opts.exclude : undefined
    const include = opts.includeIds
    const filter = opts.hotOnly || exclude || include
      ? (metadata: VectorMetadata) =>
          (!include || include.has(metadata.memoryId)) &&
          (!exclude || !exclude.has(metadata.memoryId)) &&
          (!opts.hotOnly || isHotVector(metadata))
      : undefined
    return store.search(vector, opts.limit, filter)
  }

  async shape(characterId: string, queryDimensions: number): Promise<MemoryIndexShape> {
    const store = await getVectorStoreManager().getStore(characterId)
    return {
      size: store.size,
      dominantDimensions: store.getDimensions(),
      matching: store.countWithDimensions(queryDimensions),
    }
  }

  async entries(characterId: string): Promise<VectorEntry[]> {
    const store = await getVectorStoreManager().getStore(characterId)
    return store.getAllEntries()
  }

  async upsert(characterId: string, entries: readonly MemoryIndexUpsert[]): Promise<Array<Memory | null>> {
    requireParent('upsert')
    if (entries.length === 0) return []
    const repos = getRepositories()
    const rows: Array<Memory | null> = []
    for (const entry of entries) {
      const patch: Partial<Memory> = { ...(entry.alongside ?? {}), embedding: entry.embedding }
      rows.push(
        entry.madeFrom === 'written-together'
          ? await repos.memories.updateForCharacter(characterId, entry.id, patch)
          : await repos.memories.updateForCharacter(characterId, entry.id, patch, { expectedTextHash: entry.madeFrom }),
      )
    }

    const cached = await withLoadedStore(characterId, 'upsert', async (store) => {
      let n = 0
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]
        // An explicit null is the repository saying the row is gone (retired
        // between the caller's read and this write): caching its vector would
        // be the orphan-at-rank-1 of bug 200. It also says the row no longer
        // holds the text that was embedded (`madeFrom`), and then the
        // cache keeps the vector it has for the new text.
        if (rows[i] === null) {
          log.debug('Upsert wrote no row (gone, or changed since it was embedded); vector not cached', { characterId, memoryId: entry.id })
          continue
        }
        // The tier the caller states, else the row's as written, else the
        // cached entry's.
        const tier: MemoryTier = entry.tier ?? rows[i]?.tier ?? store.tierOf(entry.id) ?? 'hot'
        await store.addVector(entry.id, entry.embedding, metadataFor(characterId, entry.id, tier))
        n++
      }
      return n
    })

    log.debug('Upserted memory vectors', {
      characterId,
      count: entries.length,
      withFields: entries.filter((e) => e.alongside && Object.keys(e.alongside).length > 0).length,
      cached,
    })
    return rows
  }

  async indexInserted(characterId: string, entries: readonly MemoryIndexEntry[]): Promise<void> {
    requireParent('indexInserted')
    await this.cacheWritten(characterId, 'indexInserted', entries)
  }

  async takeParentPatch(characterId: string, entries: readonly MemoryIndexEntry[]): Promise<void> {
    await this.cacheWritten(characterId, 'takeParentPatch', entries)
  }

  /** Cache only: the rows are already written. */
  private async cacheWritten(characterId: string, what: string, entries: readonly MemoryIndexEntry[]): Promise<void> {
    if (entries.length === 0) return
    const cached = await withLoadedStore(characterId, what, async (store) => {
      for (const entry of entries) {
        await store.addVector(entry.id, entry.embedding, metadataFor(characterId, entry.id, entry.tier ?? 'hot'))
      }
      return entries.length
    })
    log.debug('Cached the vectors of written memories', { characterId, what, count: entries.length, cached })
  }

  async setTier(
    characterId: string,
    ids: readonly string[],
    tier: MemoryTier,
    extra: Partial<Pick<Memory, 'supersededById' | 'consolidatedAt'>> = {},
  ): Promise<number> {
    requireParent('setTier')
    if (ids.length === 0) return 0
    const changed = await getRepositories().memories.updateTierBulk(characterId, [...ids], tier, extra)
    await withLoadedStore(characterId, 'setTier', (store) => {
      store.setTier(ids, tier)
      return ids.length
    })
    log.debug('Moved memories between tiers through the index', {
      characterId,
      tier,
      requested: ids.length,
      changed,
    })
    return changed
  }

  async demote(characterId: string, planned: readonly PlannedTierRow[]): Promise<string[]> {
    requireParent('demote')
    if (planned.length === 0) return []
    const moved = await getRepositories().memories.updateTierWhereDemotable(characterId, planned)
    await withLoadedStore(characterId, 'demote', (store) => {
      store.setTier(moved, 'cold')
      return moved.length
    })
    log.debug('Demoted memories through the index', { characterId, planned: planned.length, moved: moved.length })
    return moved
  }

  async remove(characterId: string, ids: readonly string[]): Promise<number> {
    requireParent('remove')
    if (ids.length === 0) return 0
    const removed = await withLoadedStore(characterId, 'remove', async (store) => {
      let n = 0
      for (const id of ids) {
        if (await store.removeVector(id)) n++
      }
      return n
    })
    log.debug('Evicted retired memories from the index', { characterId, requested: ids.length, removed })
    return removed
  }

  reload(characterId: string): void {
    const dropped = getVectorStoreManager().unloadStore(characterId)
    log.debug('Dropped memory index cache', { characterId, dropped })
  }

  reloadAll(): void {
    getVectorStoreManager().unloadAll()
    log.debug('Dropped every memory index cache')
  }
}

/** The process's memory index — parent or job child. */
export const memoryIndex: MemoryIndex = new ProcessMemoryIndex()
