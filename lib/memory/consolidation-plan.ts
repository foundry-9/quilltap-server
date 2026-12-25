/**
 * Consolidation write planning — pure.
 *
 * The run reads the corpus once, so it computes *everything* first — this
 * module — and only then hands the plan to the parent-side writer
 * (`admission/consolidation-writes.ts`), which re-reads the rows under
 * admission's per-character lock and applies the plan as **deltas** (A9):
 * counts, links and digest members are what this run adds, never an absolute
 * value from the snapshot, so whatever admission wrote between the read and
 * the write survives. Keeping the planner pure is also what makes the write
 * rules testable without a database:
 *
 *   - **New digest** (`source: 'CONSOLIDATED'`): `consolidatedFrom` = its
 *     members; `reinforcementCount` = Σ member counts, capped at
 *     {@link DIGEST_REINFORCEMENT_CAP}; `importance` = the model's value clamped
 *     to `[min, max]` of the members' `reinforcedImportance`;
 *     `reinforcedImportance` by the gate's formula; `relatedMemoryIds` = the
 *     union of the members' links that point *outside* the cluster (re-aimed at
 *     a digest when they pointed at a row folded elsewhere in the same run);
 *     `occurredAt` = the earliest member event time for an episode digest, null
 *     for a standing fact; `chatId` / `projectId` only when every member shares
 *     one; keywords end with the three targeting tags.
 *   - **Existing digest** (the cluster formed around it): updated in place —
 *     the model's first digest is its revision (`patch`), and it is
 *     re-embedded. Its count grows by the new members' counts (`countDelta`),
 *     `consolidatedFrom` by them (`addMembers`), `lastReinforcedAt` moves
 *     forward to now (`reinforcedAt`); `projected` is what those deltas leave
 *     on the row as read, for the corpus and the dry-run report. When the
 *     model says no note belongs with it (`revisesExisting: false`, #905) it
 *     is left alone and every digest is new.
 *   - **Members** go cold with `supersededById` = their digest and
 *     `consolidatedAt` = now.
 *   - **Contradictions**: the older row goes cold, superseded by the digest
 *     carrying the newer fact (or by the newer row itself when that row stands
 *     alone). A contradiction whose newer row stands alone and is already
 *     cold, or that is part of a cycle, is dropped: the older row stays hot,
 *     so a fact always keeps a hot row (#906).
 *   - **Inbound links**: any surviving row that pointed at a superseded row now
 *     points at its digest, de-duplicated.
 *   - **Standalones** stay hot and only get `consolidatedAt`.
 *
 * @module memory/consolidation-plan
 */

import type { Memory } from '@/lib/schemas/types'
import type { MemoryCreateInput } from '@/lib/database/repositories/memories.repository'
import { calculateReinforcedImportance } from './scoring'
import { parseTargetingTags, RESOLVED_KEYWORD } from './recall/tags'
import type { ConsolidationContradiction, ConsolidationDigestOutput } from './cheap-llm-tasks/consolidation-tasks'
import { DEFAULT_TARGETING, normaliseTargeting, splitTargetingKeywords, targetingKeywords } from './candidate'

/** Ceiling on a digest's `reinforcementCount`. */
export const DIGEST_REINFORCEMENT_CAP = 50

/** The model's importance is first held to this band (spec: 0.2–1.0). */
const IMPORTANCE_FLOOR = 0.2

/** Bounds on the unions a digest inherits from its members. */
const MAX_DIGEST_ENTITIES = 12
const MAX_FREE_KEYWORDS = 8

/** One cluster's validated outcome, mapped from handles back to memory ids. */
export interface ResolvedClusterOutcome {
  /** `aboutCharacterId` the digests carry (holder id for self, null for the null bucket). */
  aboutCharacterId: string | null
  clusterKind: 'semantic' | 'episodic'
  /** The digest the cluster formed around, if any. */
  existingDigest: Memory | null
  /**
   * False when the model said its first digest does not revise
   * {@link existingDigest}: that row is then left as it is. Absent means true.
   */
  revisesExisting?: boolean
  /** Non-digest members, as loaded. */
  members: Memory[]
  /** Model digests, `memberIds` already mapped to memory ids. */
  digests: ConsolidationDigestOutput[]
  /** Member ids the model kept standalone (unlisted included). */
  keepStandalone: string[]
  /** Contradictions in id space. */
  contradictions: ConsolidationContradiction[]
  /**
   * Member ids recording a hurt that a repair in this cluster settles
   * (prompt-trust-the-probation.md §9.6). Absent means none.
   */
  resolvedIds?: string[]
  /** One embedding per digest, same order; null entries in a dry run. */
  embeddings: Array<Float32Array | null>
}

/** A digest as the plan (and the dry-run report) describes it. */
export interface PlannedDigest {
  id: string
  action: 'create' | 'update'
  clusterIndex: number
  content: string
  summary: string
  keywords: string[]
  importance: number
  reinforcedImportance: number
  reinforcementCount: number
  kind: 'semantic' | 'episodic'
  occurredAt: string | null
  narrativeTime: string | null
  entities: string[]
  /** Members this digest replaces in this run. */
  memberIds: string[]
  aboutCharacterId: string | null
  embedding: Float32Array | null
}

export interface PlannedDigestCreate extends PlannedDigest {
  action: 'create'
  data: MemoryCreateInput
}

export interface PlannedDigestUpdate extends PlannedDigest {
  action: 'update'
  /**
   * The revision's absolute fields (text, keywords, importance, anchors).
   * Never the count, `reinforcedImportance`, `lastReinforcedAt`, links or
   * members — those are deltas below, applied against the row at write time.
   */
  patch: Partial<Memory>
  /** The digest's content as the run read it; the writer refuses a revision of text that changed since (A9). */
  baseContent: string
  /** Members to add to `consolidatedFrom`. */
  addMembers: string[]
  /** Observations the new members bring (their counts summed), before the cap is applied at write time. */
  countDelta: number
  /** `lastReinforcedAt` moves forward to this, never back. */
  reinforcedAt: string
  /** What the deltas leave on the row as read: for the corpus and the report, never written. */
  projected: Pick<Memory, 'reinforcementCount' | 'reinforcedImportance' | 'lastReinforcedAt' | 'relatedMemoryIds' | 'consolidatedFrom'>
}

/** A contradiction the planner did not act on, and why (#906). */
export interface DroppedContradiction {
  clusterIndex: number
  olderId: string
  newerId: string
  /** The newer row stands alone and is cold, or the contradictions lead back to the older row. */
  reason: 'superseder-cold' | 'cycle'
}

export interface ConsolidationWritePlan {
  creates: PlannedDigestCreate[]
  updates: PlannedDigestUpdate[]
  /**
   * Rows to send cold, grouped by the cluster they came from and the row that
   * supersedes them. The writer applies one cluster's moves with its digests.
   */
  tierMoves: Array<{ supersededById: string; ids: string[]; clusterIndex: number }>
  /** Standalone rows that stay hot and only get `consolidatedAt`. */
  considered: string[]
  /** {@link considered}, per input cluster (a cluster the writer skips keeps its rows unconsidered). */
  consideredByCluster: string[][]
  /** Surviving rows whose links are re-aimed at digests. */
  linkRewrites: Array<{ id: string; relatedMemoryIds: string[] }>
  /**
   * Rows whose hurt a repair settles, with their keywords gaining
   * {@link RESOLVED_KEYWORD}; recall ranks them down (recall/tags.ts).
   */
  resolvedMarks: Array<{ id: string; keywords: string[]; clusterIndex: number }>
  /** Every superseded row → the row that supersedes it. */
  supersededBy: Map<string, string>
  /** Contradictions left alone because acting on them would leave the fact with no hot row. */
  droppedContradictions: DroppedContradiction[]
  /** Planned digests per input cluster, in cluster order (for the report). */
  digestsByCluster: PlannedDigest[][]
}

/** The minimal row view inbound-link rewiring needs. */
export interface LinkIndexRow {
  id: string
  relatedMemoryIds: readonly string[]
}

export interface PlanInput {
  characterId: string
  clusters: readonly ResolvedClusterOutcome[]
  /** Every row the character holds (both tiers), for inbound-link rewiring. */
  rowIndex: ReadonlyMap<string, LinkIndexRow>
  nowIso: string
  /** Id factory for new digests. */
  newId: () => string
}

// ============================================================================
// Field helpers (exported for tests)
// ============================================================================

function eventTimeIso(row: Memory): string {
  return row.occurredAt ?? row.createdAt
}

function referenceTimeIso(row: Memory): string {
  const created = Date.parse(row.createdAt)
  const reinforced = row.lastReinforcedAt ? Date.parse(row.lastReinforcedAt) : 0
  return reinforced > created ? (row.lastReinforcedAt as string) : row.createdAt
}

/** The value every row shares, or null when they disagree or any is empty. */
export function sharedValue(values: ReadonlyArray<string | null | undefined>): string | null {
  if (values.length === 0) return null
  const first = values[0] ?? null
  if (!first) return null
  return values.every((v) => (v ?? null) === first) ? first : null
}

/**
 * A digest's witnessed context: the members' shared value; otherwise
 * `'user_present'` when the user witnessed any of it; otherwise null.
 */
export function deriveWitnessedContext(
  values: ReadonlyArray<Memory['witnessedContext']>,
): Memory['witnessedContext'] {
  const normalized = values.map((v) => v ?? null)
  const first = normalized[0] ?? null
  if (first && normalized.every((v) => v === first)) return first
  if (normalized.includes('user_present')) return 'user_present'
  return null
}

/** Clamp the model's importance to 0.2–1.0, then to `[min, max]` of the members' reinforced importance. */
export function clampDigestImportance(modelImportance: number, rows: readonly Memory[]): number {
  const banded = Math.min(1, Math.max(IMPORTANCE_FLOOR, modelImportance))
  const values = rows.map((r) => r.reinforcedImportance ?? r.importance)
  if (values.length === 0) return banded
  const lo = Math.min(...values)
  const hi = Math.max(...values)
  return Math.min(hi, Math.max(lo, banded))
}

function majority<T extends string>(values: readonly T[], fallback: T): T {
  const counts = new Map<T, number>()
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1)
  let best = fallback
  let bestCount = 0
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value
      bestCount = count
    }
  }
  return best
}

/**
 * A digest's keywords: the model's free words (vocabulary words stripped,
 * de-duplicated, capped) followed by exactly one value per targeting axis —
 * the model's when it gave one, else the members' majority (episode digests
 * default `temporal` to `past`). Same materialization as the extractor:
 * `temporal` and `context` bare, `scope` as `scope: <value>`, at the end.
 */
export function normalizeDigestKeywords(
  modelKeywords: readonly string[],
  memberKeywords: ReadonlyArray<readonly string[]>,
  kind: 'semantic' | 'episodic',
): string[] {
  // The one targeting split / normaliser (`lib/memory/candidate.ts`).
  const split = splitTargetingKeywords(modelKeywords)
  const free: string[] = []
  for (const word of split.free) {
    const kw = word.toLowerCase()
    if (!free.includes(kw)) free.push(kw)
  }

  const memberTags = memberKeywords.map((k) => parseTargetingTags(k))
  const targeting = normaliseTargeting(split.targeting, {
    temporal: kind === 'episodic' ? 'past' : majority(memberTags.map((t) => t.temporal), DEFAULT_TARGETING.temporal),
    scope: majority(memberTags.map((t) => t.scope), DEFAULT_TARGETING.scope),
    context: majority(memberTags.map((t) => t.context), DEFAULT_TARGETING.context),
  })

  return [...free.slice(0, MAX_FREE_KEYWORDS), ...targetingKeywords(targeting)]
}

function union(lists: ReadonlyArray<readonly string[] | null | undefined>, cap?: number): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const list of lists) {
    for (const v of list ?? []) {
      const key = v.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push(v)
      if (cap !== undefined && out.length >= cap) return out
    }
  }
  return out
}

/**
 * Follow a supersession map to the row that finally stands. The planner leaves
 * no cycle in the map; the visited set only bounds a map that has one.
 */
export function supersessionResolver(supersededBy: ReadonlyMap<string, string>): (id: string) => string {
  return (id) => {
    const visited = new Set<string>([id])
    let current = id
    for (;;) {
      const next = supersededBy.get(current)
      if (!next || visited.has(next)) return current
      visited.add(next)
      current = next
    }
  }
}

// ============================================================================
// The planner
// ============================================================================

/**
 * Plan every write for one run. Pure: the same input always yields the same
 * plan (given a deterministic `newId`).
 */
export function planConsolidationWrites(input: PlanInput): ConsolidationWritePlan {
  const { characterId, clusters, rowIndex, nowIso, newId } = input

  // ── Pass 1: give every digest an id and record who it supersedes. ────────
  const digestIds: string[][] = []
  const supersededBy = new Map<string, string>()
  const digestOfMember = new Map<string, string>()
  const plannedDigestIds = new Set<string>()
  const clusterOfSuperseded = new Map<string, number>()
  // The digest each cluster's first answer revises, if it revises one (#905).
  const revisedDigests = clusters.map((cluster) =>
    cluster.revisesExisting === false ? null : cluster.existingDigest,
  )
  clusters.forEach((cluster, c) => {
    const ids = cluster.digests.map((_, k) => (k === 0 ? revisedDigests[c]?.id : undefined) ?? newId())
    digestIds[c] = ids
    cluster.digests.forEach((digest, k) => {
      plannedDigestIds.add(ids[k])
      for (const memberId of digest.memberIds) {
        supersededBy.set(memberId, ids[k])
        digestOfMember.set(memberId, ids[k])
        clusterOfSuperseded.set(memberId, c)
      }
    })
  })

  // Contradictions: the older row goes cold under whatever carries the newer
  // fact, provided that chain ends in a hot row (#906). A planned digest is hot
  // and ends every chain; a newer row standing alone must itself be hot, and an
  // answer that leads back to the older row says nothing about which is newer.
  const droppedContradictions: DroppedContradiction[] = []
  const contradictedBy = new Map<string, { target: string; clusterIndex: number }>()
  const hotEdges: Array<Omit<DroppedContradiction, 'reason'>> = []
  clusters.forEach((cluster, clusterIndex) => {
    const coldIds = new Set(cluster.members.filter((m) => m.tier === 'cold').map((m) => m.id))
    for (const { olderId, newerId } of cluster.contradictions) {
      const digestId = digestOfMember.get(newerId)
      if (!digestId && coldIds.has(newerId)) {
        droppedContradictions.push({ clusterIndex, olderId, newerId, reason: 'superseder-cold' })
        continue
      }
      contradictedBy.set(olderId, { target: digestId ?? newerId, clusterIndex })
      hotEdges.push({ clusterIndex, olderId, newerId })
    }
  })
  const leadsBack = (olderId: string): boolean => {
    const visited = new Set<string>()
    let current = contradictedBy.get(olderId)?.target
    while (current !== undefined && !visited.has(current)) {
      if (current === olderId) return true
      visited.add(current)
      current = contradictedBy.get(current)?.target
    }
    return false
  }
  const cyclic = new Set(Array.from(contradictedBy.keys()).filter(leadsBack))
  for (const edge of hotEdges) {
    if (cyclic.has(edge.olderId)) droppedContradictions.push({ ...edge, reason: 'cycle' })
  }
  for (const [olderId, { target, clusterIndex }] of contradictedBy) {
    // A dropped row keeps the digest that took it in, if one did.
    if (cyclic.has(olderId)) continue
    supersededBy.set(olderId, target)
    clusterOfSuperseded.set(olderId, clusterIndex)
  }

  const remap = supersessionResolver(supersededBy)

  const linkTargetExists = (id: string): boolean => rowIndex.has(id) || plannedDigestIds.has(id)

  // ── Pass 2: build each digest. ───────────────────────────────────────────
  const creates: PlannedDigestCreate[] = []
  const updates: PlannedDigestUpdate[] = []
  const digestsByCluster: PlannedDigest[][] = []

  clusters.forEach((cluster, c) => {
    const membersById = new Map(cluster.members.map((m) => [m.id, m]))
    const planned: PlannedDigest[] = []

    cluster.digests.forEach((digest, k) => {
      const id = digestIds[c][k]
      const existing = k === 0 ? revisedDigests[c] : null
      const isUpdate = existing !== null
      const memberRows = digest.memberIds
        .map((mid) => membersById.get(mid))
        .filter((m): m is Memory => m !== undefined)
      const rows = existing ? [existing, ...memberRows] : memberRows

      const kind: 'semantic' | 'episodic' = cluster.clusterKind === 'episodic' ? 'episodic' : digest.kind
      const importance = clampDigestImportance(digest.importance, rows)
      const reinforcementCount = Math.min(
        DIGEST_REINFORCEMENT_CAP,
        Math.max(1, rows.reduce((sum, r) => sum + (r.reinforcementCount ?? 1), 0)),
      )
      const reinforcedImportance = calculateReinforcedImportance(importance, reinforcementCount)

      // "Outside the cluster" = outside this digest's own membership: a link
      // between two of its members remaps to the digest itself and drops; a
      // link to a sibling kept standalone, or to a row folded elsewhere this
      // run (re-aimed at that digest), survives.
      const relatedMemoryIds = union([
        rows
          .flatMap((r) => r.relatedMemoryIds ?? [])
          .map(remap)
          .filter((rid) => rid !== id && linkTargetExists(rid)),
      ])

      const earliestRow = [...rows].sort((a, b) => eventTimeIso(a).localeCompare(eventTimeIso(b)))[0]
      const occurredAt = kind === 'episodic' && earliestRow ? eventTimeIso(earliestRow) : null
      const narrativeTime = kind === 'episodic' ? earliestRow?.narrativeTime ?? null : null
      const keywords = normalizeDigestKeywords(digest.keywords, rows.map((r) => r.keywords ?? []), kind)
      const entities = union(rows.map((r) => r.entities ?? []), MAX_DIGEST_ENTITIES)
      const tags = union(rows.map((r) => r.tags ?? []))
      const chatId = sharedValue(rows.map((r) => r.chatId))
      const projectId = sharedValue(rows.map((r) => r.projectId))
      const witnessedContext = deriveWitnessedContext(rows.map((r) => r.witnessedContext))
      const consolidatedFrom = union([existing?.consolidatedFrom ?? [], digest.memberIds])
      const lastReinforcedAt = isUpdate
        ? [existing?.lastReinforcedAt ?? '', nowIso].sort().at(-1) as string
        : memberRows.map(referenceTimeIso).sort().at(-1) ?? nowIso

      const base: PlannedDigest = {
        id,
        action: isUpdate ? 'update' : 'create',
        clusterIndex: c,
        content: digest.content,
        summary: digest.summary,
        keywords,
        importance,
        reinforcedImportance,
        reinforcementCount,
        kind,
        occurredAt,
        narrativeTime,
        entities,
        memberIds: [...digest.memberIds],
        aboutCharacterId: cluster.aboutCharacterId,
        embedding: cluster.embeddings[k] ?? null,
      }
      planned.push(base)

      if (isUpdate && existing) {
        const priorMembers = new Set(existing.consolidatedFrom ?? [])
        updates.push({
          ...base,
          action: 'update',
          baseContent: existing.content,
          addMembers: digest.memberIds.filter((mid) => !priorMembers.has(mid)),
          countDelta: memberRows.reduce((sum, r) => sum + (r.reinforcementCount ?? 1), 0),
          reinforcedAt: nowIso,
          projected: { reinforcementCount, reinforcedImportance, lastReinforcedAt, relatedMemoryIds, consolidatedFrom },
          patch: {
            content: digest.content,
            summary: digest.summary,
            keywords,
            tags,
            importance,
            consolidatedAt: nowIso,
            occurredAt,
            narrativeTime,
            entities,
            chatId,
            projectId,
            witnessedContext,
          },
        })
      } else {
        creates.push({
          ...base,
          action: 'create',
          data: {
            characterId,
            aboutCharacterId: cluster.aboutCharacterId,
            chatId,
            projectId,
            content: digest.content,
            summary: digest.summary,
            keywords,
            tags,
            importance,
            source: 'CONSOLIDATED',
            witnessedContext,
            occurredAt,
            narrativeTime,
            entities,
            kind,
            sourceMessageId: null,
            lastAccessedAt: null,
            reinforcementCount,
            lastReinforcedAt,
            relatedMemoryIds,
            reinforcedImportance,
            tier: 'hot',
            supersededById: null,
            consolidatedFrom,
            consolidatedAt: nowIso,
          },
        })
      }
    })
    digestsByCluster.push(planned)
  })

  // ── Pass 3: tier moves, standalones, inbound links. ──────────────────────
  const moves = new Map<string, { supersededById: string; ids: string[]; clusterIndex: number }>()
  for (const [rowId, target] of supersededBy) {
    if (plannedDigestIds.has(rowId)) continue // a digest never goes cold here
    const finalTarget = remap(target)
    const clusterIndex = clusterOfSuperseded.get(rowId) ?? 0
    const key = `${clusterIndex}\u0000${finalTarget}`
    const move = moves.get(key) ?? { supersededById: finalTarget, ids: [], clusterIndex }
    move.ids.push(rowId)
    moves.set(key, move)
  }
  const tierMoves = Array.from(moves.values())

  const consideredByCluster = clusters.map((cluster) =>
    union([cluster.keepStandalone.filter((id) => !supersededBy.has(id))]),
  )
  const considered = union(consideredByCluster)

  const linkRewrites: Array<{ id: string; relatedMemoryIds: string[] }> = []
  for (const row of rowIndex.values()) {
    if (supersededBy.has(row.id) || plannedDigestIds.has(row.id)) continue
    const links = row.relatedMemoryIds ?? []
    if (!links.some((l) => supersededBy.has(l))) continue
    const rewired = union([links.map(remap).filter((l) => l !== row.id)])
    linkRewrites.push({ id: row.id, relatedMemoryIds: rewired })
  }

  // Resolved grievances: keep the row (history stays), mark it so recall ranks
  // it below the repair. Only this cluster's own members, never a digest.
  const resolvedMarks: Array<{ id: string; keywords: string[]; clusterIndex: number }> = []
  const marked = new Set<string>()
  for (const [clusterIndex, cluster] of clusters.entries()) {
    const membersById = new Map(cluster.members.map((m) => [m.id, m]))
    for (const id of cluster.resolvedIds ?? []) {
      const member = membersById.get(id)
      if (!member || marked.has(id) || plannedDigestIds.has(id)) continue
      marked.add(id)
      const keywords = member.keywords ?? []
      if (keywords.includes(RESOLVED_KEYWORD)) continue
      resolvedMarks.push({ id, keywords: [...keywords, RESOLVED_KEYWORD], clusterIndex })
    }
  }

  return {
    creates,
    updates,
    tierMoves,
    considered,
    consideredByCluster,
    linkRewrites,
    resolvedMarks,
    supersededBy,
    droppedContradictions,
    digestsByCluster,
  }
}
