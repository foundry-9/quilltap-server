/**
 * The writes of maintenance's demote and retire phases, by rule.
 *
 * A run reads the corpus once and plans from that copy, minutes before it
 * writes. In that time a person marks a memory as a keystone, a turn counts one
 * again, or admission brings an archived one back. So a plan names the rows,
 * and here the rule that picked them is asked again of the rows as they stand.
 * A row it no longer fits is left alone, and the next run judges it afresh.
 *
 * Parent only, under admission's per-character lock, so that a memory is never
 * archived or deleted halfway through being counted again. From the job child
 * each is one call to the parent (`demoteUnderCap`, `retireExpired`), and it
 * commits at once: a job that fails later leaves rows that were rightly moved,
 * and the next run plans from them (the job itself has one attempt).
 *
 * "Counted again" is told by the count and not by `lastReinforcedAt`, which is
 * the date of the line the observation came from and may lie before the run.
 *
 * @module memory/maintenance/apply-tiers
 */

import { getRepositories } from '@/lib/repositories/factory'
import type { PlannedTierRow } from '@/lib/database/repositories/memories.repository'
import { logger } from '@/lib/logger'
import { publishRealtime } from '@/lib/realtime/bus'
import { isJobChild } from '@/lib/process/runtime'
import { callParent } from '@/lib/process/parent-call'
import { withAdmissionLock } from '../admission/admit'
import { memoryIndex } from '../index-store'
import { dropChildMemoryIndex } from '../index-store/child-cache'
import { invalidateFrozenArchive } from '../recall/archive'
import { retireMemories } from '../retire'
import { isExpired } from './demote'

const log = logger.child({ module: 'memory:maintenance:apply-tiers' })

/** What the child sends for a demotion. Structured-clone safe. */
export interface DemoteUnderCapRequest {
  characterId: string
  /** The rows the cap has no room for, as the plan read them, least protected first. */
  rows: PlannedTierRow[]
}

/** What the child sends for a retirement. Structured-clone safe. */
export interface RetireExpiredRequest {
  characterId: string
  rows: PlannedTierRow[]
  retentionDays: number
  /** The moment the window is measured from. */
  plannedAt: string
}

function requireParent(what: string): void {
  if (isJobChild()) throw new Error(`${what} runs in the parent; the job child asks for it through callParent`)
}

/** Send the planned rows cold that may still go. Answers their ids, in the plan's order. */
export async function demoteUnderCapOnHost({ characterId, rows }: DemoteUnderCapRequest): Promise<string[]> {
  requireParent('demoteUnderCapOnHost')
  if (rows.length === 0) return []
  const moved = new Set(await withAdmissionLock(characterId, () => memoryIndex.demote(characterId, rows)))
  if (moved.size > 0) {
    invalidateFrozenArchive(characterId)
    publishRealtime('memories')
    dropChildMemoryIndex(characterId)
  }
  log.debug('Demoted what is over the cap', { characterId, planned: rows.length, demoted: moved.size })
  return rows.map((row) => row.id).filter((id) => moved.has(id))
}

/** Delete the planned rows that are still past the retention window. Answers their ids. */
export async function retireExpiredOnHost(request: RetireExpiredRequest): Promise<string[]> {
  requireParent('retireExpiredOnHost')
  const { characterId, rows, retentionDays, plannedAt } = request
  if (rows.length === 0) return []
  return withAdmissionLock(characterId, async () => {
    const planned = new Map(rows.map((row) => [row.id, row.reinforcementCount]))
    const now = await getRepositories().memories.findTierRowsByIds(characterId, [...planned.keys()])
    const expired = now
      .filter((row) => isExpired(row, retentionDays, Date.parse(plannedAt)))
      .filter((row) => (row.reinforcementCount ?? 1) <= (planned.get(row.id) ?? 0))
      .map((row) => row.id)
    log.debug('Retiring what is past the retention window', { characterId, planned: rows.length, stillExpired: expired.length })
    if (expired.length === 0) return []
    // Retention never takes a digest with its last member.
    return (await retireMemories(expired, { reason: 'retention' })).retiredIds
  })
}

/** {@link demoteUnderCapOnHost} from either process. */
export async function demoteUnderCap(request: DemoteUnderCapRequest): Promise<string[]> {
  return isJobChild() ? callParent<string[]>('demoteUnderCap', request) : demoteUnderCapOnHost(request)
}

/** {@link retireExpiredOnHost} from either process. */
export async function retireExpired(request: RetireExpiredRequest): Promise<string[]> {
  return isJobChild() ? callParent<string[]>('retireExpired', request) : retireExpiredOnHost(request)
}
