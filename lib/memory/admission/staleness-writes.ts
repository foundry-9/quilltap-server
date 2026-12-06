/**
 * Superseding a memory a newer one has overtaken — the writes behind the
 * save-time staleness review (`lib/memory/extraction/staleness.ts`).
 *
 * The review is a model's judgement that one note describes a state of
 * affairs another note shows has ended ("Tobias does not know about the job
 * offer" beside "told Tobias about the job offer at dinner"). Acting on it is a tier
 * move: the stale row goes cold with `supersededById` naming the row that
 * overtook it, exactly as consolidation retires the older side of a
 * contradiction. Nothing is deleted: the row stays searchable as "(archived)",
 * and recall, which reads hot rows only, stops offering it.
 *
 * Parent only, under admission's per-character lock, so a move never
 * interleaves with an admission folding into the same row. From the job child
 * it is one host-RPC call (`supersedeStaleMemories`). Every move is re-checked
 * against the rows as they stand: the stale row must still be the holder's,
 * hot, extracted (AUTO) and not a keystone; its superseder must still exist and
 * be hot. Inbound links to a row that goes cold are re-aimed at its superseder,
 * as consolidation does.
 *
 * @module memory/admission/staleness-writes
 */

import type { Memory } from '@/lib/schemas/types'
import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
import { publishRealtime } from '@/lib/realtime/bus'
import { memoryIndex } from '../index-store'
import { invalidateFrozenArchive } from '../recall/archive'
import { withAdmissionLock } from './admit'
import { linkBothWays } from './links'

const log = logger.child({ module: 'memory:admission:staleness' })

/** One judgement: `staleId` is out of date, overtaken by `supersededById`. */
export interface StaleMove {
  staleId: string
  supersededById: string
  /** The model's short reason, for the log. */
  why?: string
}

/** What the child hands the parent over host-RPC (`supersedeStaleMemories`). Structured-clone safe. */
export interface SupersedeStaleRequest {
  characterId: string
  moves: StaleMove[]
}

/** Why a move was not made. */
export type StaleMoveSkip =
  | 'missing'
  | 'other-holder'
  | 'already-cold'
  | 'not-extracted'
  | 'keystone'
  | 'superseder-missing'
  | 'superseder-cold'
  | 'self'

export interface SupersedeStaleResult {
  /** Rows moved cold. */
  superseded: string[]
  skipped: Array<{ staleId: string; reason: StaleMoveSkip }>
}

function isJobChild(): boolean {
  return process.env.QUILLTAP_JOB_CHILD === '1'
}

/** Why `stale` may not go cold under `by`, or null when it may. */
export function staleMoveSkipReason(
  characterId: string,
  staleId: string,
  stale: Memory | undefined,
  by: Memory | undefined,
): StaleMoveSkip | null {
  if (!stale) return 'missing'
  if (stale.characterId !== characterId) return 'other-holder'
  if ((stale.tier ?? 'hot') !== 'hot') return 'already-cold'
  // A hand-written memory is the operator's word, a digest stands for many
  // notes, and a keystone is a standing fact: none is a model's to retire here.
  if ((stale.source ?? 'AUTO') !== 'AUTO') return 'not-extracted'
  if (stale.keystone) return 'keystone'
  if (!by || by.characterId !== characterId) return 'superseder-missing'
  if ((by.tier ?? 'hot') !== 'hot') return 'superseder-cold'
  if (by.id === staleId) return 'self'
  return null
}

/**
 * Apply the moves in the parent. Never throws for a move the rows no longer
 * allow (it is skipped and logged); a write that throws propagates, and the
 * moves before it stand, as with every parent-side writer.
 */
export async function supersedeStaleMemoriesOnHost(request: SupersedeStaleRequest): Promise<SupersedeStaleResult> {
  if (isJobChild()) {
    throw new Error('supersedeStaleMemoriesOnHost runs in the parent; the job child asks over host-RPC (supersedeStaleMemories)')
  }
  const { characterId, moves } = request
  const result: SupersedeStaleResult = { superseded: [], skipped: [] }
  if (moves.length === 0) return result

  await withAdmissionLock(characterId, async () => {
    const repos = getRepositories()
    const ids = Array.from(new Set(moves.flatMap((m) => [m.staleId, m.supersededById])))
    const rows = new Map((await repos.memories.findByIds(ids)).map((m) => [m.id, m]))
    const goingCold = new Set<string>()

    for (const move of moves) {
      if (goingCold.has(move.staleId)) continue
      const stale = rows.get(move.staleId)
      const by = rows.get(move.supersededById)
      const reason = goingCold.has(move.supersededById)
        ? 'superseder-cold'
        : staleMoveSkipReason(characterId, move.staleId, stale, by)
      if (reason) {
        result.skipped.push({ staleId: move.staleId, reason })
        log.debug('Stale-memory move skipped', { characterId, staleId: move.staleId, supersededById: move.supersededById, reason })
        continue
      }
      await memoryIndex.setTier(characterId, [move.staleId], 'cold', { supersededById: move.supersededById })
      goingCold.add(move.staleId)
      result.superseded.push(move.staleId)
      log.info('Superseded a memory a newer one overtook', {
        characterId,
        staleId: move.staleId,
        staleSummary: stale?.summary,
        supersededById: move.supersededById,
        supersededBySummary: by?.summary,
        why: move.why,
      })
    }

    // Inbound links to a row that went cold are re-aimed at what overtook it.
    if (goingCold.size > 0) {
      const target = new Map(moves.filter((m) => goingCold.has(m.staleId)).map((m) => [m.staleId, m.supersededById]))
      for (const row of await repos.memories.findIdsLinkingTo(characterId, [...goingCold])) {
        if (goingCold.has(row.id)) continue
        const stale = row.relatedMemoryIds.filter((id) => goingCold.has(id))
        if (stale.length === 0) continue
        await repos.memories.removeRelatedMemoryIds(characterId, row.id, stale)
        const aim = Array.from(new Set(stale.map((id) => target.get(id)).filter((id): id is string => !!id && id !== row.id)))
        if (aim.length > 0) await linkBothWays(characterId, row.id, aim)
      }
    }
  })

  if (result.superseded.length > 0) {
    // The archive may hold the stale row; the next turn rebuilds it.
    invalidateFrozenArchive(characterId)
    publishRealtime('memories')
    try {
      const { notifyChild } = await import('@/lib/background-jobs/host/processor-host')
      notifyChild('vectorStore', characterId)
    } catch (error) {
      log.debug('Could not tell the job child to drop its memory index cache', {
        characterId,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return result
}

/** {@link supersedeStaleMemoriesOnHost} from either process: over host-RPC from the job child. */
export async function supersedeStaleMemories(request: SupersedeStaleRequest): Promise<SupersedeStaleResult> {
  if (!isJobChild()) return supersedeStaleMemoriesOnHost(request)
  const { callHost } = await import('@/lib/background-jobs/child/host-rpc-client')
  return callHost<SupersedeStaleResult>('supersedeStaleMemories', request)
}
