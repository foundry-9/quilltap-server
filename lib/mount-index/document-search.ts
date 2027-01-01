/**
 * Document Mount Chunk Search
 * Project Scriptorium Phase 3.2
 *
 * Semantic search across document mount chunks using cosine similarity
 * on pre-computed embeddings. Follows the same pattern as conversation-search.ts.
 *
 * @module mount-index/document-search
 */

import { assertEmbeddingDimensionsMatch, cosineSimilarity } from '@/lib/embedding/embedding-service'
import {
  applyLiteralBoost,
  containsLiteralPhrase,
  getLiteralPhrase,
} from '@/lib/embedding/literal-boost'
import { getRepositories } from '@/lib/repositories/factory'
import { createServiceLogger } from '@/lib/logging/create-logger'
import { isUnreadableError } from '@/lib/database/repository-errors'
import { strictRepositoryFailuresActive } from '@/lib/database/repositories/strict-failures'
import { getErrorMessage } from '@/lib/error-utils'
import { getChunksForMountPoints, type CachedMountChunk } from './mount-chunk-cache'
import { storeMayBeRead } from './capabilities'
import { chunksToFind, closedOnDiskSince } from './chunks-to-embed'
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types'

const logger = createServiceLogger('DocumentSearch')

export interface DocumentSearchResult {
  chunkId: string
  mountPointId: string
  mountPointName: string
  fileId: string
  fileName: string
  relativePath: string
  chunkIndex: number
  headingContext: string | null
  content: string
  score: number
}

/**
 * Which stores to search: these, or those linked to a project. There is no
 * default. A search of everything asks `resolveSearchableStores` itself, so that
 * its answer can say which stores could not be read.
 */
export type DocumentSearchScope =
  | { mountPointIds: string[]; projectId?: undefined }
  | { projectId: string; mountPointIds?: undefined }

export interface DocumentSearchOptions {
  /** Maximum results to return */
  limit?: number
  /** Minimum cosine similarity score */
  minScore?: number
  /**
   * Restrict results to chunks whose file's `relativePath` starts with this
   * prefix (case-insensitive). Used by the per-character knowledge source
   * to scope to `Knowledge/` inside a vault. When set, the search pulls a
   * larger candidate pool than `limit` so prefix filtering doesn't starve
   * the result.
   */
  pathPrefix?: string
  /**
   * Original query text. Required when `applyLiteralPhraseBoost` is set —
   * the embedding alone can't be substring-matched against chunk content.
   */
  query?: string
  /**
   * When true and the trimmed query is ≥ LITERAL_BOOST_MIN_PHRASE_LENGTH
   * characters, items whose chunk content contains the query verbatim
   * (case-insensitive) get their cosine score lifted toward 1.0 by
   * `literalBoostFraction` (default 0.5) before minScore filtering and
   * slicing. Used by the unified `search` tool and the per-turn knowledge
   * injector.
   */
  applyLiteralPhraseBoost?: boolean
  /**
   * Fraction of the distance from the cosine score to 1.0 that a literal
   * hit lifts the score by. Defaults to 0.5 — the legacy halfway boost.
   * The knowledge sources pass smaller fractions for project/global tiers
   * so personal-vault hits outrank shared-pool hits at equal cosine.
   */
  literalBoostFraction?: number
  /**
   * Search for the human operator: what is hidden from characters only is not
   * left out. Defaults to `false` (character-safe); only the operator's surfaces
   * opt in. It does not bring back a document that is closed to embedding, as one
   * with `character_read: false` is too: nobody finds that by its meaning, and the
   * operator finds it by its name or its words.
   */
  includeBlocked?: boolean
}

/**
 * The embedded chunks of these stores whose files may be found by meaning
 * (`chunksToFind`). A store that cannot be read is left out,
 * with a warning, and the search goes on over the others; nothing is kept of it,
 * so the next search reads it again.
 *
 * @throws when none of the stores could be read ("nothing found" would be
 *   untrue), or in the strict scope, when any could not
 */
async function chunksOfReadableStores(mountPointIds: string[]): Promise<CachedMountChunk[]> {
  const chunks: CachedMountChunk[] = []
  let lost = 0
  for (const mountPointId of mountPointIds) {
    try {
      // One by one: a store can hold more chunks than a call takes arguments.
      const embedded = await getChunksForMountPoints([mountPointId])
      for (const chunk of await chunksToFind(mountPointId, embedded)) chunks.push(chunk)
    } catch (error) {
      if (strictRepositoryFailuresActive() || !isUnreadableError(error)) throw error
      lost++
      logger.warn('Document search goes on without a store whose chunks or files could not be read', {
        mountPointId,
        error: getErrorMessage(error),
      })
      if (lost === mountPointIds.length) throw error
    }
  }
  logger.debug('Document search has its chunks in hand', { stores: mountPointIds.length, lost, chunks: chunks.length })
  return chunks
}

/**
 * Search document mount chunks by semantic similarity.
 *
 * Loads embedded chunks, computes cosine similarity against the query embedding,
 * and returns ranked results with file metadata.
 *
 * @throws when no store of the search could be read ({@link chunksOfReadableStores})
 */
export async function searchDocumentChunks(
  queryEmbedding: Float32Array,
  options: DocumentSearchOptions & DocumentSearchScope
): Promise<DocumentSearchResult[]> {
  const repos = getRepositories()
  const limit = options.limit || 10
  // `??`, not `||`: a caller that asks for a threshold of 0 means "no floor".
  const minScore = options.minScore ?? 0.3

  const mountPointIds = options.mountPointIds
    ?? (await repos.projectDocMountLinks.findByProjectId(options.projectId)).map(l => l.mountPointId)

  if (mountPointIds.length === 0) {
    return []
  }

  // Load all embedded chunks for the target mount points (served from the
  // in-memory cache on repeat queries).
  const allChunks = await chunksOfReadableStores(mountPointIds)

  if (allChunks.length === 0) {
    return []
  }

  // A vector of another width cannot be compared with the query: it is of an
  // earlier embedding profile, and its store has not been embedded again. It is
  // left out, so that one such chunk does not cost the answer of every other. When
  // no vector has the query's width, that is said, and not "nothing found".
  const comparable = allChunks.filter(chunk => chunk.embedding.length === queryEmbedding.length)
  if (comparable.length === 0) {
    assertEmbeddingDimensionsMatch(queryEmbedding, allChunks[0].embedding, 'document chunk search')
  }
  if (comparable.length < allChunks.length) {
    const others = allChunks.filter(chunk => chunk.embedding.length !== queryEmbedding.length)
    logger.warn('Document search left out chunks whose vector has another width than the query', {
      leftOut: others.length,
      searched: comparable.length,
      queryWidth: queryEmbedding.length,
      mountPointIds: [...new Set(others.map(chunk => chunk.mountPointId))],
    })
  }

  // pathPrefix is a hard constraint, not a soft signal — apply it to the
  // chunk universe *before* scoring, not as a post-filter on a top-K pool.
  // (A post-filter starves results when the prefix matches a small fraction
  // of files, e.g. a single Knowledge/ file in a vault of 50 wardrobe items.)
  //
  // The `character_read:false` policy is enforced here too: any chunk whose
  // link is hidden from characters is dropped before scoring (unless the
  // operator opted in via includeBlocked), and so is one whose link the store
  // no longer lists: nothing says that chunk may be read. In the job child
  // that is a file the turn has deleted (#1106). Files closed to embedding are
  // out already (`chunksOfReadableStores`). Both constraints are gathered in a
  // single pass over the target mounts' link rows.
  const includeBlocked = options.includeBlocked === true
  const pathPrefix = options.pathPrefix
  const lowerPrefix = pathPrefix ? pathPrefix.toLowerCase() : null

  let chunksInScope = comparable
  const readable = new Map<string, DocMountFileLinkWithContent>()
  if (lowerPrefix || !includeBlocked) {
    const allowedLinkIds = new Set<string>()
    for (const mpId of mountPointIds) {
      const links = await repos.docMountFileLinks.findByMountPointId(mpId)
      for (const link of links) {
        if (lowerPrefix && !link.relativePath.toLowerCase().startsWith(lowerPrefix)) continue
        if (!includeBlocked && link.allowCharacterRead === false) continue
        allowedLinkIds.add(link.id)
        if (!includeBlocked) readable.set(link.id, link)
      }
    }
    chunksInScope = comparable.filter(c => allowedLinkIds.has(c.linkId))
    logger.debug('Document search limited to the links it may read', {
      mountPoints: mountPointIds.length,
      links: allowedLinkIds.size,
      chunks: chunksInScope.length,
      chunksLeftOut: comparable.length - chunksInScope.length,
    })
  }
  if (chunksInScope.length === 0) {
    return []
  }

  // Compute cosine similarity (dot product — vectors are unit-length) for
  // each in-scope chunk. If literal-boost is on, lift the score of any chunk
  // whose content contains the trimmed query verbatim before applying the
  // minScore filter and the limit slice — that way a buried exact match
  // can't be silently outranked or sliced off.
  const literalPhrase = options.applyLiteralPhraseBoost
    ? getLiteralPhrase(options.query)
    : null

  const literalBoostFraction = options.literalBoostFraction ?? 0.5
  const scoredAll = chunksInScope.map(chunk => {
    const rawScore = cosineSimilarity(queryEmbedding, chunk.embedding)
    const literalHit = literalPhrase
      ? containsLiteralPhrase(chunk.content, literalPhrase)
      : false
    return {
      chunk,
      score: literalHit ? applyLiteralBoost(rawScore, literalBoostFraction) : rawScore,
      literalHit,
    }
  })

  const ranked = scoredAll
    .filter(item => item.score >= minScore)
    .sort((a, b) => b.score - a.score)

  if (ranked.length === 0) {
    return []
  }

  const mountPoints = await repos.docMountPoints.findAll()

  // A file on disk can have been closed since its row was made, as the doc
  // tools' gate allows for. Only the chunks about to be answered are asked
  // about, and the next one takes the place of one left out. The operator may
  // find what the database keeps of a store that is out of sight, whose folder
  // is not looked at.
  const storeById = new Map(mountPoints.map(mp => [mp.id, mp]))
  const closedNow = new Map<string, boolean>()
  const isClosedNow = async (linkId: string): Promise<boolean> => {
    let closed = closedNow.get(linkId)
    if (closed === undefined) {
      const link = readable.get(linkId) ?? await repos.docMountFileLinks.findByIdWithContent(linkId)
      const store = link && storeById.get(link.mountPointId)
      closed = !!link && !!store && (!includeBlocked || storeMayBeRead(store)) && await closedOnDiskSince(store, link)
      closedNow.set(linkId, closed)
    }
    return closed
  }
  const scored: typeof ranked = []
  for (const item of ranked) {
    if (scored.length >= limit) break
    if (!(await isClosedNow(item.chunk.linkId))) scored.push(item)
  }
  logger.debug('Document search asked the files on disk whether they are still open', {
    asked: closedNow.size,
    closed: [...closedNow.values()].filter(Boolean).length,
  })
  if (scored.length === 0) {
    return []
  }

  // Build metadata maps for mount points and files (from the surviving rows
  // only — no need to look up files we won't render).
  const mountPointMap = new Map<string, string>()
  for (const mp of mountPoints) {
    mountPointMap.set(mp.id, mp.name)
  }

  // Look up display metadata by linkId. Each surviving chunk traces back to
  // a single link row, which carries fileName + relativePath after the
  // content/link split.
  const linkIds = new Set(scored.map(s => s.chunk.linkId))
  const fileMap = new Map<string, { fileName: string; relativePath: string; fileId: string }>()
  for (const linkId of linkIds) {
    const link = await repos.docMountFileLinks.findByIdWithContent(linkId)
    if (link) {
      fileMap.set(linkId, {
        fileName: link.fileName,
        relativePath: link.relativePath,
        fileId: link.fileId,
      })
    }
  }

  const finalScored = scored

  const results: DocumentSearchResult[] = finalScored.map(({ chunk, score }) => {
    const fileInfo = fileMap.get(chunk.linkId)
    return {
      chunkId: chunk.id,
      mountPointId: chunk.mountPointId,
      mountPointName: mountPointMap.get(chunk.mountPointId) || 'Unknown',
      fileId: fileInfo?.fileId || chunk.linkId,
      fileName: fileInfo?.fileName || 'Unknown',
      relativePath: fileInfo?.relativePath || '',
      chunkIndex: chunk.chunkIndex,
      headingContext: chunk.headingContext,
      content: chunk.content,
      score,
    }
  })

  return results
}
