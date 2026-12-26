/**
 * Anchor Gate Probe — measurement only (memory-recall-and-housekeeping-fixes F2)
 *
 * Since the episodic spine, gate and stored embeddings carry an anchor line
 * (dates, entities). Hypothesis: two tellings of one fact on different days,
 * with different entity sets, now embed below the REINFORCE band, so
 * restatements land as INSERT / INSERT_RELATED rows instead of reinforcing.
 *
 * This probe takes a character's most recent rows (each one survived the gate
 * as a new row), and for each:
 *
 * - **anchored**: embeds it the way the gate did (summary + content + anchor
 *   line) and scores it against the anchored embeddings of OLDER rows — the
 *   ones the gate could have seen when this row was written.
 * - **anchor-free**: embeds it without the anchor line and scores it against
 *   anchor-free embeddings of the same older neighbours (the union of both
 *   searches' top-K, re-embedded on the fly).
 *
 * For each side it asks admission's own decider (`decideAdmission`, with the
 * thresholds admission itself uses for the profile's provider —
 * `admissionThresholdsForProvider`) what it would do with the row against
 * those neighbours, and reports how many rows would fold (reinforce, absorb or
 * promote) and how many would be absorbed as near-duplicates. If anchor-free
 * folds are materially higher, admission should compare on anchor-free text.
 * Nothing is written: no rows, no vectors, no access stamps.
 *
 * Caveats: content may have gained `[+]` footnotes since the row was written,
 * and the store holds the row's CURRENT vector, so the anchored side is an
 * approximation of what the gate saw — the anchor-free side is computed the
 * same way, so the comparison between them is like for like.
 */

import type { Memory } from '@/lib/schemas/types'
import { getRepositories } from '@/lib/repositories/factory'
import { memoryIndex, embeddingTextFor, lexicalEmbeddingTextFor } from './index-store'
import { isLexicalEmbeddingProvider } from '@/lib/embedding/cosine-scale'
import { generateEmbeddingForUser, cosineSimilarity } from '@/lib/embedding/embedding-service'
import { createServiceLogger } from '@/lib/logging/create-logger'
import { refreshMemoryTimeZone } from './time/calendar-refresh'
import { admissionThresholdsForProvider } from './settings'
import {
  admissionReinforced,
  decideAdmission,
  isNearDuplicateDecision,
  type AdmissionAction,
  type AdmissionDecision,
  type AdmissionNeighbour,
} from './admission'
import { getErrorMessage } from '@/lib/error-utils'

const logger = createServiceLogger('AnchorGateProbe')

/** Neighbours pulled from each search when looking for a row's best match. */
const PROBE_TOP_K = 5

export interface AnchorGateProbeRow {
  memoryId: string
  summary: string
  createdAt: string
  hasAnchorLine: boolean
  /** Best cosine against older rows, anchored text vs. anchored vectors. */
  anchoredBest: number | null
  anchoredBestId: string | null
  /** What admission would do with the row, anchored. */
  anchoredAction: AdmissionAction['kind'] | null
  /** Best cosine against older rows, anchor-free text on both sides. */
  anchorFreeBest: number | null
  anchorFreeBestId: string | null
  /** What admission would do with the row, anchor-free. */
  anchorFreeAction: AdmissionAction['kind'] | null
}

export interface AnchorGateProbeBand {
  /** Rows admission would fold into an older row (reinforce, absorb or promote). */
  reinforce: number
  /** Rows whose fold target is a near-duplicate (absorbed, or a cold row promoted and absorbed). */
  nearDuplicate: number
}

export interface AnchorGateProbeResult {
  characterId: string
  sampled: number
  /** Rows that actually carry an anchor line (only these can differ). */
  anchoredRows: number
  thresholds: { reinforce: number; nearDuplicate: number }
  anchored: AnchorGateProbeBand
  anchorFree: AnchorGateProbeBand
  /** Rows admission would insert anchored but fold anchor-free. */
  crossedOnlyWithoutAnchors: number
  embeddingsGenerated: number
  /**
   * True when the profile is lexical (Built-in TF-IDF), which never embeds the
   * anchor line: both sides then embed the same text and the comparison
   * measures nothing. The decisions still say what admission would do.
   */
  lexicalProfile: boolean
  /** Why the anchored/anchor-free comparison is not meaningful, when it is not. */
  note: string | null
  rows: AnchorGateProbeRow[]
}

export interface RunAnchorGateProbeInput {
  characterId: string
  userId: string
  /** How many of the character's most recent rows to probe (default 50, max 200). */
  limit?: number
  embeddingProfileId?: string
}

function hasAnchors(memory: Memory, timeZone: string): boolean {
  return (
    embeddingTextFor(memory, timeZone) !==
    embeddingTextFor({ summary: memory.summary, content: memory.content })
  )
}

export async function runAnchorGateProbe(input: RunAnchorGateProbeInput): Promise<AnchorGateProbeResult> {
  const limit = Math.min(200, Math.max(1, input.limit ?? 50))
  const repos = getRepositories()
  const sample = await repos.memories.findRecent(input.characterId, limit)
  // Set from the first embedding's provider: the scale admission would use.
  let thresholds = admissionThresholdsForProvider(null)
  let provider: string | null = null
  // Anchor dates render on the instance's memory calendar, as the gate's do.
  const memoryTimeZone = await refreshMemoryTimeZone()

  // Neighbours are looked up by id across the whole corpus; createdAt decides
  // which ones the gate could have seen.
  const createdAtById = new Map<string, number>()
  const memoryCache = new Map<string, Memory>()
  for (const m of sample) {
    createdAtById.set(m.id, Date.parse(m.createdAt))
    memoryCache.set(m.id, m)
  }

  let embeddingsGenerated = 0
  // `lexicalText` mirrors admission: a lexical profile embeds that instead.
  const embed = async (text: string, lexicalText?: string): Promise<Float32Array> => {
    embeddingsGenerated++
    const result = await generateEmbeddingForUser(text, input.embeddingProfileId, {
      priority: 'background',
      ...(lexicalText !== undefined ? { lexicalText } : {}),
    })
    if (provider === null) {
      provider = result.provider ?? null
      thresholds = admissionThresholdsForProvider(provider)
    }
    return result.embedding
  }

  const anchorFreeCache = new Map<string, Float32Array>()
  const anchorFreeEmbedding = async (memory: Memory): Promise<Float32Array> => {
    const cached = anchorFreeCache.get(memory.id)
    if (cached) return cached
    const vec = await embed(embeddingTextFor({ summary: memory.summary, content: memory.content }))
    anchorFreeCache.set(memory.id, vec)
    return vec
  }

  const loadMemories = async (ids: string[]): Promise<Map<string, Memory>> => {
    const missing = ids.filter(id => !memoryCache.has(id))
    if (missing.length > 0) {
      for (const m of await repos.memories.findByIds(missing)) {
        memoryCache.set(m.id, m)
        createdAtById.set(m.id, Date.parse(m.createdAt))
      }
    }
    return memoryCache
  }

  // Admission's own decision for a row against scored older neighbours.
  // (The probe does not follow superseded members to their digests; it
  // measures text against text.)
  const decide = (memory: Memory, scored: Array<{ id: string; cosine: number }>): AdmissionDecision => {
    const neighbours: AdmissionNeighbour[] = scored
      .map(({ id, cosine }) => ({ memory: memoryCache.get(id), cosine }))
      .filter((n): n is AdmissionNeighbour => n.memory !== undefined)
    return decideAdmission({
      candidate: {
        holderId: memory.characterId,
        aboutId: memory.aboutCharacterId,
        kind: memory.kind,
        source: memory.source,
        occurredAt: memory.occurredAt,
        content: memory.content,
        entities: memory.entities,
        narrativeTime: memory.narrativeTime,
        keywords: memory.keywords,
        sourceMessageId: memory.sourceMessageId,
        sceneCloseId: memory.sceneCloseId,
      },
      neighbours,
      thresholds,
    })
  }
  const folds = (decision: AdmissionDecision | null): boolean => !!decision && admissionReinforced(decision)
  const nearDuplicate = (decision: AdmissionDecision | null): boolean =>
    !!decision && isNearDuplicateDecision(decision, thresholds)
  // Each row's decisions, for the band counts (the rows carry only the kinds).
  const decisions = new Map<AnchorGateProbeRow, { anchored: AdmissionDecision | null; anchorFree: AdmissionDecision | null }>()

  const rows: AnchorGateProbeRow[] = []
  for (const memory of sample) {
    const createdMs = Date.parse(memory.createdAt)
    const anchored = hasAnchors(memory, memoryTimeZone)
    const row: AnchorGateProbeRow = {
      memoryId: memory.id,
      summary: memory.summary,
      createdAt: memory.createdAt,
      hasAnchorLine: anchored,
      anchoredBest: null,
      anchoredBestId: null,
      anchorFreeBest: null,
      anchorFreeBestId: null,
      anchorFreeAction: null,
      anchoredAction: null,
    }

    try {
      const anchoredVec = await embed(embeddingTextFor(memory, memoryTimeZone), lexicalEmbeddingTextFor(memory))
      const shape = await memoryIndex.shape(input.characterId, anchoredVec.length)
      if (shape.size > 0 && shape.matching === 0) {
        logger.warn('Probe embedding dimension does not match the store; skipping row', {
          memoryId: memory.id,
          probe: anchoredVec.length,
          store: shape.dominantDimensions,
        })
        rows.push(row)
        continue
      }
      const freeVec = anchored ? await anchorFreeEmbedding(memory) : anchoredVec

      // Over-fetch so filtering out self and newer rows still leaves K.
      const fetchK = PROBE_TOP_K * 4
      const anchoredHits = await memoryIndex.search(input.characterId, anchoredVec, { limit: fetchK, hotOnly: false })
      const freeHits = anchored
        ? await memoryIndex.search(input.characterId, freeVec, { limit: fetchK, hotOnly: false })
        : anchoredHits
      await loadMemories([...anchoredHits, ...freeHits].map(h => h.id))

      const isOlder = (id: string): boolean => {
        if (id === memory.id) return false
        const t = createdAtById.get(id)
        return t !== undefined && Number.isFinite(t) && t < createdMs
      }

      const olderAnchored = anchoredHits.filter(h => isOlder(h.id)).slice(0, PROBE_TOP_K)
      if (olderAnchored.length > 0) {
        row.anchoredBest = olderAnchored[0].score
        row.anchoredBestId = olderAnchored[0].id
      }
      const anchoredDecision = decide(memory, olderAnchored.map(h => ({ id: h.id, cosine: h.score })))
      row.anchoredAction = anchoredDecision.action.kind
      decisions.set(row, { anchored: anchoredDecision, anchorFree: null })

      // Anchor-free side: re-embed the union of both searches' older
      // neighbours without their anchor lines and score like for like.
      const neighbourIds = Array.from(
        new Set([...olderAnchored, ...freeHits.filter(h => isOlder(h.id)).slice(0, PROBE_TOP_K)].map(h => h.id)),
      )
      const anchorFreeScores: Array<{ id: string; cosine: number }> = []
      for (const id of neighbourIds) {
        const neighbour = memoryCache.get(id)
        if (!neighbour) continue
        const neighbourVec = hasAnchors(neighbour, memoryTimeZone)
          ? await anchorFreeEmbedding(neighbour)
          : neighbour.embedding && neighbour.embedding.length === freeVec.length
            ? neighbour.embedding
            : await anchorFreeEmbedding(neighbour)
        const score = cosineSimilarity(freeVec, neighbourVec)
        anchorFreeScores.push({ id, cosine: score })
        if (row.anchorFreeBest === null || score > row.anchorFreeBest) {
          row.anchorFreeBest = score
          row.anchorFreeBestId = id
        }
      }
      const anchorFreeDecision = decide(memory, anchorFreeScores)
      row.anchorFreeAction = anchorFreeDecision.action.kind
      decisions.set(row, { anchored: decisions.get(row)?.anchored ?? null, anchorFree: anchorFreeDecision })
    } catch (error) {
      logger.warn('Probe failed for row; continuing', {
        memoryId: memory.id,
        error: getErrorMessage(error),
      })
    }
    rows.push(row)
  }

  const side = (which: 'anchored' | 'anchorFree') => (r: AnchorGateProbeRow) => decisions.get(r)?.[which] ?? null
  const band = (pick: (r: AnchorGateProbeRow) => AdmissionDecision | null): AnchorGateProbeBand => ({
    reinforce: rows.filter(r => folds(pick(r))).length,
    nearDuplicate: rows.filter(r => nearDuplicate(pick(r))).length,
  })

  const result: AnchorGateProbeResult = {
    characterId: input.characterId,
    sampled: sample.length,
    anchoredRows: rows.filter(r => r.hasAnchorLine).length,
    thresholds: { reinforce: thresholds.reinforce, nearDuplicate: thresholds.nearDuplicate },
    anchored: band(side('anchored')),
    anchorFree: band(side('anchorFree')),
    crossedOnlyWithoutAnchors: rows.filter(r => !folds(side('anchored')(r)) && folds(side('anchorFree')(r))).length,
    embeddingsGenerated,
    lexicalProfile: isLexicalEmbeddingProvider(provider),
    note: isLexicalEmbeddingProvider(provider)
      ? 'Built-in (TF-IDF) profile: anchor lines are never embedded, so both sides embed the same text; the comparison is not measurable here. Decisions show what admission would do.'
      : null,
    rows,
  }

  logger.info('Anchor gate probe complete', {
    characterId: input.characterId,
    sampled: result.sampled,
    anchoredRows: result.anchoredRows,
    anchored: result.anchored,
    anchorFree: result.anchorFree,
    crossedOnlyWithoutAnchors: result.crossedOnlyWithoutAnchors,
    embeddingsGenerated,
  })
  return result
}
