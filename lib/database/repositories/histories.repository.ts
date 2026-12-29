/**
 * Database Abstraction Layer - Histories Repository
 *
 * One row per owner at most (a project, a group, or Quilltap General): the
 * running history that owner keeps, with the sweep's settings. The folder
 * `Knowledge/History/` in the owner's store holds the documents; this row and
 * the filings are the record.
 *
 * Written only by `lib/history/` (a grep-test holds it). Method names follow
 * the job child's proxy rules: reads start with `find`, writes with
 * `create` / `update` / `delete` / `mark` / `upsert`.
 */

import {
  type History,
  type HistoryOwnerKind,
} from '@/lib/schemas/history.types'
import { AbstractBaseRepository } from './base.repository'
import { logger } from '@/lib/logger'
import type { TypedQueryFilter } from '../interfaces'
import { histories } from '../tables/memory'

export class HistoriesRepository extends AbstractBaseRepository<History> {
  constructor() {
    super(histories)
  }

  // ============================================================================
  // Reads
  // ============================================================================

  /** The owner's history, or null when it keeps none; a failed read throws. */
  async findByOwner(ownerKind: HistoryOwnerKind, ownerId: string | null): Promise<History | null> {
    const row = await this.findOneByFilterOrThrow(
      { ownerKind, ownerId: ownerKind === 'general' ? null : ownerId } as TypedQueryFilter<History>,
    )
    logger.debug('[Histories] Read an owner\'s history', { ownerKind, ownerId, found: row !== null })
    return row
  }

  /** The histories the daily sweep may run; a failed read throws. */
  async findSweepEnabled(): Promise<History[]> {
    const rows = await this.findByFilterOrThrow({ sweepEnabled: true } as TypedQueryFilter<History>)
    return rows.filter(h => h.ownerKind !== 'general')
  }

  /** Every history (backup, reach lookups); a failed read throws. */
  async findAllOrThrow(): Promise<History[]> {
    return this.findByFilterOrThrow({} as TypedQueryFilter<History>)
  }

  // ============================================================================
  // Writes
  // ============================================================================

  /**
   * Start the owner's history, or return the one it already keeps. A unique
   * index on (ownerKind, COALESCE(ownerId, '')) backs the key.
   */
  async upsertForOwner(
    ownerKind: HistoryOwnerKind,
    ownerId: string | null,
    create: () => Omit<History, 'id' | 'createdAt' | 'updatedAt'>,
  ): Promise<{ row: History; created: boolean }> {
    const key = { ownerKind, ownerId: ownerKind === 'general' ? null : ownerId }
    return this.upsertByKey({
      key,
      create,
      find: () => this.findByOwner(ownerKind, key.ownerId),
    })
  }

  /** Record that a sweep finished. */
  async markSwept(id: string, at: string): Promise<void> {
    await this.update(id, { lastSweptAt: at })
    logger.debug('[Histories] Marked swept', { id, at })
  }

  /** Delete the owner's history row (a project or group being deleted). */
  async deleteByOwner(ownerKind: HistoryOwnerKind, ownerId: string): Promise<number> {
    return this.safeQuery(
      async () => this.deleteMany({ ownerKind, ownerId } as TypedQueryFilter<History>),
      'Error deleting history by owner',
      { ownerKind, ownerId },
      0,
    )
  }
}
