/**
 * What a consolidation run reports: its buckets, its clusters, its digests and
 * its counts. Apart from `consolidation.ts`, which re-exports them, so that a
 * browser type import does not reach the engine behind them.
 *
 * Client-safe.
 *
 * @module lib/memory/consolidation.types
 */

import type { MemoryConsolidationSettings } from '@/lib/schemas/settings.types'

/** Which subject bucket a cluster belongs to. */
export interface ConsolidationBucketRef {
  /** 'self' = about the holder; 'other' = about another character; 'none' = no subject. */
  kind: 'self' | 'other' | 'none'
  /** The subject's character id (the holder's for self; null for none). */
  subjectCharacterId: string | null
  subjectName: string
}

/** One digest as reported. */
export interface ConsolidationDigestReport {
  /** Planned id — the new row's id, or the existing digest's id for an update. */
  id: string
  action: 'create' | 'update'
  content: string
  summary: string
  keywords: string[]
  importance: number
  reinforcedImportance: number
  reinforcementCount: number
  kind: 'semantic' | 'episodic'
  occurredAt: string | null
  memberIds: string[]
}

/** Two members that disagree, by id (`ConsolidationContradictionSchema`, `cheap-llm-tasks/consolidation-tasks.ts`). */
export interface ReportedContradiction {
  olderId: string
  newerId: string
  note: string
}

/** One attempted (or dry-run) cluster, or one set aside because its digest is too long to revise. */
export interface ConsolidationClusterReport {
  bucket: ConsolidationBucketRef
  clusterKind: 'semantic' | 'episodic'
  /** Non-digest member ids, oldest first. */
  memberIds: string[]
  /** Member contents, same order as `memberIds`. */
  memberContents: string[]
  /** The digest this cluster formed around, if any. */
  existingDigestId: string | null
  existingDigestContent: string | null
  digests: ConsolidationDigestReport[]
  keepStandalone: string[]
  contradictions: ReportedContradiction[]
  /**
   * 'planned' (dry run), 'written', 'failed' (the call failed or timed
   * out, or the existing digest is too long to revise and no call was made),
   * 'invalid' (the answer failed the schema or membership rules),
   * 'embedding-failed' (a digest could not be embedded — nothing written),
   * 'changed' (its rows changed between the read and the write — nothing
   * written; the next run takes it up again).
   */
  status: 'planned' | 'written' | 'failed' | 'invalid' | 'embedding-failed' | 'changed'
  error?: string
}

export interface ConsolidationStats {
  rowsLoaded: number
  candidates: number
  /** Candidates that were cold — demoted by housekeeping, never superseded (bug 211). */
  demotedCandidates: number
  digestsLoaded: number
  immatureSkipped: number
  noEmbeddingSkipped: number
  bucketsScanned: number
  bucketRowsCapped: number
  clustersFound: number
  /** Selected, deferred, and set aside for a digest too long to revise. */
  clustersQualified: number
  clustersSelected: number
  clustersDeferred: number
  clustersBelowMin: number
  clustersStale: number
  /** Clusters taken to the model; one set aside for its digest is not among them. */
  clustersAttempted: number
  clustersSucceeded: number
  /** Attempted clusters that came to nothing, plus those set aside for a digest too long to revise. */
  clustersFailed: number
  clustersLostToTimeout: number
  /** Clusters planned but not written: their rows changed before the write (A9). */
  clustersChangedBeforeWrite: number
  digestsCreated: number
  digestsUpdated: number
  membersSuperseded: number
  contradictionsApplied: number
  rowsMarkedConsidered: number
  linksRewired: number
  /** True when the run stopped issuing calls because its time budget ran out. */
  budgetExhausted: boolean
  durationMs: number
}

export interface ConsolidationReport {
  characterId: string
  characterName: string | null
  dryRun: boolean
  trigger: 'scheduled' | 'watermark' | 'manual'
  startedAt: string
  finishedAt: string
  /** The settings the run actually used (stored settings + overrides). */
  settings: MemoryConsolidationSettings
  clusters: ConsolidationClusterReport[]
  stats: ConsolidationStats
  /** Set when the run did nothing at all, and why: no model to ask, or a damaged setting that chooses it. */
  skippedReason?: 'no-llm' | 'setting-damaged'
}
