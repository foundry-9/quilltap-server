/**
 * Stage 2 — gather: the candidate pool, as raw hits.
 *
 * Two strategies yield the same {@link RawHit} shape, so every later stage
 * (floor, window, multipliers, expansion, reservation) applies to both:
 *
 * - **vector** — the index's top-K for the query, unioned with each
 *   retrospective probe's top-K (a memory keeps its best cosine), then — when
 *   the query names a period — the top-K of that period's rows alone (read by
 *   event time in SQL, so a dated question is not lost behind months of
 *   better-matching rows from other times), then the literal hits: the whole query on the tool path, the turn's entity anchors
 *   on the prompt paths (R4 picks the names that narrow the search). Names are
 *   counted and matched by id in SQL and scored by the index, so no row is read
 *   here. Anchor hits widen the pool only; they are scored at their raw cosine
 *   and face the floor like any row (R5, bug 202). At most the best
 *   {@link CONTENT_HITS_MAX} join.
 * - **text** — when there is no usable vector (no embedding, or the index holds
 *   no vector of the query's length): phrase and word matches for the query
 *   and each probe, plus the anchors, scored by text match (bug 214). Each
 *   phrase or word reads at most {@link CONTENT_HITS_MAX} rows, the most
 *   important first; with a window, the period's matches come before the
 *   others. The period's newest rows then join at their text score (which may
 *   be 0).
 *
 * @module memory/recall/gather
 */

import { getRepositories } from '@/lib/repositories/factory'
import type { Memory } from '@/lib/schemas/types'
import { isEmbeddingReindexInProgress } from '@/lib/embedding/search-degradation-log'
import { applyLiteralBoost, getLiteralPhrase } from '@/lib/embedding/literal-boost'
import { logger } from '@/lib/logger'
import { QUERY_STOP_WORDS } from '@/lib/text/stop-words'
import { memoryIndex } from '../index-store'
import { defaultMinCosineForProvider } from '../scoring'
import { selectSpecificAnchors } from './tuning'
import type { RecallQuery } from './query'
import type { ResolvedRecallTuning } from './tuning'
import { traceStage, type RawHit, type RecallTrace } from './types'

/**
 * The most hits by words that join one pool, and the most rows one phrase or
 * word reads without vectors. A name in thousands of memories narrows nothing.
 */
export const CONTENT_HITS_MAX = 500

export interface GatherOptions {
  /** How many the search will return; the vector top-K is three times this. */
  limit: number
  includeCold: boolean
  excludeIds?: ReadonlySet<string>
  /** `hydrate`'s filters on subject, source and importance, so that rows it would drop do not use up {@link CONTENT_HITS_MAX}. */
  aboutCharacterId?: string
  source?: Memory['source']
  minImportance?: number
  /** The tool path: union and boost verbatim matches of the whole query. */
  literalPhrase?: boolean
  /** R4 knobs, when a turn's tuning chooses specific anchors. */
  tuning?: ResolvedRecallTuning
  /** Names of the characters present (R4 skips them as anchors). */
  presentParticipantNames?: readonly string[]
  /** An explicit relevance floor; otherwise the embedding provider's default. */
  minScore?: number
  /** Force the text strategy (the replay's "what the fallback would do"). */
  forceText?: boolean
}

export interface Gathered {
  strategy: 'vector' | 'text'
  hits: RawHit[]
  /** The relevance floor `score` applies (`> 0` for text). */
  minScore: number
  /** The embedding provider, when the vector strategy ran. */
  provider: string | null
  /** The phrase the tool path boosts, when it applies. */
  literalPhrase: string | null
  /** Ids the literal phrases matched; they take the boost when `literalPhrase` is set. */
  literalHitIds: ReadonlySet<string>
}

/**
 * One-time-per-key throttle for the dimension-mismatch warning. A corpus
 * embedded with a different profile than the one now searching degrades recall
 * to text search; said loudly, once per (character, dimension pair).
 */
const dimensionMismatchWarned = new Set<string>()

/** A query's words longer than two letters that are not {@link QUERY_STOP_WORDS}. */
export function significantQueryWords(text: string): string[] {
  return text.toLowerCase().split(/\s+/).filter(w => w.length > 2 && !QUERY_STOP_WORDS.has(w))
}

/** Text-match score in [0, 1] for one memory against one query string. */
export function scoreTextMatch(memory: Pick<Memory, 'content' | 'summary' | 'keywords'>, text: string): number {
  const queryLower = text.toLowerCase()
  const queryWords = significantQueryWords(text)
  let score = 0
  const contentLower = memory.content.toLowerCase()
  const summaryLower = memory.summary.toLowerCase()

  if (summaryLower.includes(queryLower)) score += 0.4
  if (contentLower.includes(queryLower)) score += 0.3

  if (queryWords.length > 0) {
    const contentWordMatches = queryWords.filter(w => contentLower.includes(w)).length
    const summaryWordMatches = queryWords.filter(w => summaryLower.includes(w)).length
    score += 0.2 * (contentWordMatches / queryWords.length)
    score += 0.1 * (summaryWordMatches / queryWords.length)
  }

  const matchingKeywords = memory.keywords.filter(kw => queryWords.some(qw => kw.toLowerCase().includes(qw)))
  score += 0.1 * (matchingKeywords.length / Math.max(memory.keywords.length, 1))
  return Math.min(score, 1.0)
}

function cleanAnchors(anchors: readonly string[]): string[] {
  return anchors.map(a => a?.trim()).filter((p): p is string => !!p && p.length >= 2)
}

/**
 * Gather the candidate pool for `query`. The vector strategy runs when the
 * query has an embedding and the index holds vectors of its length; otherwise
 * the text strategy runs.
 */
export async function gather(
  characterId: string,
  query: RecallQuery,
  opts: GatherOptions,
  trace: RecallTrace = [],
  label?: string,
): Promise<Gathered> {
  const embedding = query.embedding
  if (!embedding || opts.forceText) {
    return gatherText(characterId, query, opts, trace, label, embedding ? 'forced' : 'no embedding')
  }

  const indexShape = await memoryIndex.shape(characterId, embedding.embedding.length)
  if (indexShape.size > 0 && indexShape.matching === 0) {
    const warnKey = `${characterId}:${indexShape.dominantDimensions}->${embedding.embedding.length}`
    const mismatchFields = {
      characterId,
      query: query.text.substring(0, 100),
      storedDimensions: indexShape.dominantDimensions,
      queryDimensions: embedding.embedding.length,
      provider: embedding.provider,
    }
    if (await isEmbeddingReindexInProgress()) {
      // #460: the backfill is already migrating this corpus; the advice
      // below would be wrong. Not added to the warned set, so a drift that
      // outlives the re-embed still warns once.
      logger.debug('[Memory] Embedding dimension mismatch while a re-embed is in progress — recall uses TEXT search until it finishes', mismatchFields)
    } else if (!dimensionMismatchWarned.has(warnKey)) {
      dimensionMismatchWarned.add(warnKey)
      logger.warn('[Memory] Embedding dimension mismatch — recall is degraded to TEXT search (embeddings ignored). Reindex this character or restore the matching embedding profile.', mismatchFields)
    }
    return gatherText(characterId, query, opts, trace, label, 'dimension mismatch')
  }

  const repos = getRepositories()
  const excluded = opts.excludeIds
  const includeCold = opts.includeCold
  const minScore = opts.minScore ?? defaultMinCosineForProvider(embedding.provider)
  const indexSearch = { hotOnly: !includeCold, exclude: excluded, limit: opts.limit * 3 }

  const hits: RawHit[] = (await memoryIndex.search(characterId, embedding.embedding, indexSearch))
    .map(vr => ({ id: vr.id, score: vr.score, via: 'vector' as const }))
  const vectorCount = hits.length

  // Probes: each memory keeps its best cosine; new ids follow in probe order.
  let probeAdded = 0
  const usableProbes = query.probes.filter(p => p.embedding && p.embedding.embedding.length === embedding.embedding.length)
  if (usableProbes.length > 0) {
    const byId = new Map(hits.map(h => [h.id, h]))
    for (const probe of usableProbes) {
      for (const vr of await memoryIndex.search(characterId, probe.embedding!.embedding, indexSearch)) {
        const existing = byId.get(vr.id)
        if (!existing) probeAdded++
        if (!existing || vr.score > existing.score) {
          byId.set(vr.id, { id: vr.id, score: vr.score, via: existing ? existing.via : 'probe' })
        }
      }
    }
    hits.length = 0
    hits.push(...byId.values())
  }

  // Window-first: the period's rows, scored by the same index restricted to
  // them, join the pool before anything is cut. Gated on a window, so an
  // undated search is unchanged.
  let windowIds: number | null = null
  let windowAdded = 0
  let inWindow: ReadonlySet<string> | null = null
  if (query.window) {
    const ids = await repos.memories.findIdsInEventWindow(characterId, query.window, { hotOnly: !includeCold })
    windowIds = ids.length
    inWindow = new Set(ids.filter(id => !excluded?.has(id)))
    if (inWindow.size > 0) {
      const byId = new Map(hits.map(h => [h.id, h]))
      for (const vr of await memoryIndex.search(characterId, embedding.embedding, { ...indexSearch, includeIds: inWindow })) {
        const existing = byId.get(vr.id)
        if (!existing) {
          windowAdded++
          byId.set(vr.id, { id: vr.id, score: vr.score, via: 'window' })
        } else if (vr.score > existing.score) {
          byId.set(vr.id, { ...existing, score: vr.score })
        }
      }
      hits.length = 0
      hits.push(...byId.values())
    }
    logger.debug('[Memory] Window-first gather', { characterId, window: query.window, inWindow: ids.length, windowAdded })
  }

  // Literal hits: the whole query (tool path) and the turn's entity anchors.
  const literalPhrase = opts.literalPhrase ? getLiteralPhrase(query.text) : null
  const anchorPhrases: string[] = []
  if (literalPhrase) anchorPhrases.push(query.text.trim())
  const entityPhrases = cleanAnchors(query.anchors)
  let chosenAnchors: string[]
  if (opts.tuning?.specificAnchors) {
    // R4 — prefer the names that narrow the search over the first three.
    const counted: { phrase: string; count: number }[] = []
    for (const phrase of entityPhrases) {
      counted.push({ phrase, count: await repos.memories.countByContent(characterId, phrase, { hotOnly: !includeCold, excludeIds: excluded }) })
    }
    chosenAnchors = selectSpecificAnchors(counted, opts.presentParticipantNames ?? [], 3, {
      minHits: opts.tuning.anchorMinHits,
      order: opts.tuning.anchorOrder,
    })
    logger.debug('[Memory] Specific entity anchors chosen', { characterId, counted, chosen: chosenAnchors })
  } else {
    chosenAnchors = entityPhrases.slice(0, 3)
  }
  anchorPhrases.push(...chosenAnchors)

  const literalHitIds = new Set<string>()
  let anchorAdded = 0
  if (anchorPhrases.length > 0) {
    const scope = { hotOnly: !includeCold, excludeIds: excluded, aboutCharacterId: opts.aboutCharacterId, source: opts.source, minImportance: opts.minImportance }
    const inPool = new Set(hits.map(h => h.id))
    const joining = new Set<string>()
    for (const phrase of new Set(anchorPhrases)) {
      for (const id of await repos.memories.findIdsByContent(characterId, phrase, scope)) {
        literalHitIds.add(id)
        if (!inPool.has(id)) joining.add(id)
      }
    }
    // The period's rows first: a search that names one has little use for the others.
    const period = inWindow
    const groups = period
      ? [new Set([...joining].filter(id => period.has(id))), new Set([...joining].filter(id => !period.has(id)))]
      : [joining]
    let room = CONTENT_HITS_MAX
    for (const includeIds of groups) {
      if (includeIds.size === 0 || room <= 0) continue
      const scored = await memoryIndex.search(characterId, embedding.embedding, { ...indexSearch, limit: room, includeIds })
      room -= scored.length
      for (const { id, score } of scored) {
        // `score` drops what is below the floor, boosted or not. A window may relax the floor, so those rows stay.
        if (!query.window && (literalPhrase ? applyLiteralBoost(score) : score) < minScore) continue
        hits.push({ id, score, via: literalPhrase ? 'literal' : 'anchor' })
        anchorAdded++
      }
    }
    logger.debug('[Memory] Gathered hits by words', { characterId, phrases: anchorPhrases.length, matched: literalHitIds.size, outsidePool: joining.size, anchorAdded })
  }

  const gathered: Gathered = {
    strategy: 'vector',
    hits,
    minScore,
    provider: embedding.provider,
    literalPhrase,
    literalHitIds,
  }
  traceStage(trace, 'gather', {
    strategy: 'vector',
    vector: vectorCount,
    probes: usableProbes.length,
    probeAdded,
    ...(windowIds !== null ? { window: windowIds, windowAdded } : {}),
    anchors: chosenAnchors,
    anchorAdded,
    literal: !!literalPhrase,
    pool: hits.length,
  }, label)
  return gathered
}

/**
 * The text strategy: phrase hits for the query and each probe, word hits when
 * a phrase finds fewer than `limit`, and the anchors (which widen the pool but
 * still need a non-zero text score).
 */
async function gatherText(
  characterId: string,
  query: RecallQuery,
  opts: GatherOptions,
  trace: RecallTrace,
  label: string | undefined,
  reason: string,
): Promise<Gathered> {
  const repos = getRepositories()
  const probes = [query.text, ...query.probes.map(p => p.text)].filter(p => p.trim().length > 0)
  const pool = new Map<string, Memory>()
  const matching = (phrase: string) => repos.memories.findByContent(characterId, phrase, {
    hotOnly: !opts.includeCold,
    excludeIds: opts.excludeIds,
    aboutCharacterId: opts.aboutCharacterId,
    source: opts.source,
    minImportance: opts.minImportance,
    limit: CONTENT_HITS_MAX,
    periodFirst: query.window,
  })
  const addAll = (found: readonly Memory[]) => {
    for (const m of found) if (!pool.has(m.id)) pool.set(m.id, m)
  }
  for (const probe of probes) {
    const phraseHits = await matching(probe)
    addAll(phraseHits)
    if (phraseHits.length < opts.limit) {
      for (const word of significantQueryWords(probe)) {
        addAll(await matching(word))
      }
    }
  }
  const anchors = cleanAnchors(query.anchors).slice(0, 3)
  for (const phrase of anchors) {
    addAll(await matching(phrase))
  }

  const hits: RawHit[] = [...pool.values()].map(memory => ({
    id: memory.id,
    score: probes.length > 0 ? Math.max(...probes.map(probe => scoreTextMatch(memory, probe))) : 0,
    via: 'text' as const,
    memory,
  }))

  // Window-first: the period's newest rows join at their text score (maybe 0).
  let windowIds: number | null = null
  let windowAdded = 0
  if (query.window) {
    const ids = (await repos.memories.findIdsInEventWindow(characterId, query.window, { hotOnly: !opts.includeCold }))
      .filter(id => !pool.has(id) && !opts.excludeIds?.has(id))
    windowIds = ids.length
    if (ids.length > 0) {
      // The ids come newest first, so only the rows that join are read.
      const newest = ids.slice(0, opts.limit * 3)
      const rows = new Map((await repos.memories.findByIdsWithoutVectors(newest)).map(m => [m.id, m]))
      for (const id of newest) {
        const memory = rows.get(id)
        if (!memory) continue
        hits.push({
          id: memory.id,
          score: probes.length > 0 ? Math.max(...probes.map(probe => scoreTextMatch(memory, probe))) : 0,
          via: 'window',
          memory,
        })
        windowAdded++
      }
    }
  }

  traceStage(trace, 'gather', {
    strategy: 'text',
    reason,
    probes: probes.length,
    ...(windowIds !== null ? { window: windowIds, windowAdded } : {}),
    anchors,
    pool: hits.length,
  }, label)
  return {
    strategy: 'text',
    hits,
    minScore: 0,
    provider: null,
    literalPhrase: null,
    literalHitIds: new Set(),
  }
}
