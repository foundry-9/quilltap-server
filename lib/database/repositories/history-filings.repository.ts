/**
 * Database Abstraction Layer - History Filings Repository
 *
 * One row per entry written to a history and one per proposed change to its
 * standing facts. The rows, not the files, say what was filed and whether the
 * operator has reviewed it: the files are free to be edited, moved or deleted.
 *
 * Written only by `lib/history/` and `lib/scene-close/`.
 */

import {
  type HistoryFiling,
} from '@/lib/schemas/history.types'
import { AbstractBaseRepository } from './base.repository'
import { logger } from '@/lib/logger'
import type { TypedQueryFilter } from '../interfaces'
import { historyFilings } from '../tables/memory'

export class HistoryFilingsRepository extends AbstractBaseRepository<HistoryFiling> {
  constructor() {
    super(historyFilings)
  }

  // ============================================================================
  // Reads
  // ============================================================================

  /** A history's filings, newest first; a failed read throws. */
  async findByHistoryId(historyId: string): Promise<HistoryFiling[]> {
    const rows = await this.findByFilterOrThrow({ historyId } as TypedQueryFilter<HistoryFiling>)
    return rows.sort(byNewestFiled)
  }

  /** Filings that want the operator's attention: unreviewed entries and pending proposals. */
  async findWantingAttention(historyId: string): Promise<HistoryFiling[]> {
    const rows = await this.findByHistoryId(historyId)
    return rows.filter(r => r.status === 'unreviewed' || r.status === 'pending')
  }

  /** The history's pending standing-facts proposal, if any. */
  async findPendingProposal(historyId: string): Promise<HistoryFiling | null> {
    const rows = await this.findByFilterOrThrow({
      historyId,
      kind: 'standing-proposal',
      status: 'pending',
    } as TypedQueryFilter<HistoryFiling>)
    return rows.sort(byNewestFiled)[0] ?? null
  }

  /**
   * The newest entries across the given histories, newest first by `filedAt`.
   * An entry the operator deleted or cleared (`discarded`) is not one.
   */
  async findRecentEntries(historyIds: readonly string[], limit: number): Promise<HistoryFiling[]> {
    if (historyIds.length === 0 || limit <= 0) return []
    const rows = await this.findByFilterOrThrow({
      historyId: { $in: [...historyIds] },
      kind: 'entry',
    } as unknown as TypedQueryFilter<HistoryFiling>)
    const live = rows.filter(r => r.status !== 'discarded')
    logger.debug('[HistoryFilings] Read recent entries', { histories: historyIds.length, entries: live.length, discarded: rows.length - live.length })
    return live.sort(byNewestFiled).slice(0, limit * 4)
  }

  /** Filings a close made; a failed read throws. */
  async findBySceneCloseId(sceneCloseId: string): Promise<HistoryFiling[]> {
    return this.findByFilterOrThrow({ sceneCloseId } as TypedQueryFilter<HistoryFiling>)
  }

  /** Every filing (backup); a failed read throws. */
  async findAllOrThrow(): Promise<HistoryFiling[]> {
    return this.findByFilterOrThrow({} as TypedQueryFilter<HistoryFiling>)
  }

  // ============================================================================
  // Writes
  // ============================================================================

  /** Settle a filing: an entry reviewed, a proposal accepted or discarded. */
  async markSettled(id: string, status: HistoryFiling['status'], at: string): Promise<void> {
    await this.update(id, { status, settledAt: at })
    logger.debug('[HistoryFilings] Settled', { id, status })
  }

  /** Delete every filing of a history (the history is being deleted). */
  async deleteByHistoryId(historyId: string): Promise<number> {
    return this.safeQuery(
      async () => this.deleteMany({ historyId } as TypedQueryFilter<HistoryFiling>),
      'Error deleting history filings for history',
      { historyId },
      0,
    )
  }
}

function byNewestFiled(a: HistoryFiling, b: HistoryFiling): number {
  const delta = Date.parse(b.filedAt) - Date.parse(a.filedAt)
  return delta !== 0 ? delta : b.id.localeCompare(a.id)
}
