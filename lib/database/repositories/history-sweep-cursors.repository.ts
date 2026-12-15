/**
 * Database Abstraction Layer - History Sweep Cursors Repository
 *
 * One row per (history, chat): the last message a history's sweep read in that
 * chat, with its timestamp as the fallback address when the message is later
 * deleted. A cursor moves only past messages that were read, and a close moves
 * it forward to its stretch's end; nothing moves it back (`setCursor` refuses
 * an earlier position in its own statement).
 *
 * Written only by `lib/history/` and `lib/scene-close/`. Reads throw on
 * failure: a failed read taken for "no cursor" would sweep a chat again from
 * `sweepFrom`.
 */

import { requireMainDb } from './main-db'
import {
  HistorySweepCursorSchema,
  type HistorySweepCursor,
} from '@/lib/schemas/history.types'
import { AbstractBaseRepository } from './base.repository'
import { logger } from '@/lib/logger'
import type { TypedQueryFilter } from '../interfaces'

/** The row id of a history's cursor in one chat. */
export function historySweepCursorId(historyId: string, chatId: string): string {
  return `${historyId}:${chatId}`
}

export class HistorySweepCursorsRepository extends AbstractBaseRepository<HistorySweepCursor> {
  constructor() {
    super('history_sweep_cursors', HistorySweepCursorSchema)
  }

  async create(
    data: Omit<HistorySweepCursor, 'id' | 'createdAt' | 'updatedAt'>,
    options?: import('./base.repository').CreateOptions,
  ): Promise<HistorySweepCursor> {
    return this._create(data, { ...options, id: options?.id ?? historySweepCursorId(data.historyId, data.chatId) })
  }

  // ============================================================================
  // Reads
  // ============================================================================

  /** One history's cursors, keyed by chat id; a failed read throws. */
  async findByHistoryId(historyId: string): Promise<Map<string, HistorySweepCursor>> {
    const rows = await this.findByFilterOrThrow({ historyId } as TypedQueryFilter<HistorySweepCursor>)
    logger.debug('[HistorySweepCursors] Read a history\'s cursors', { historyId, chats: rows.length })
    return new Map(rows.map(r => [r.chatId, r]))
  }

  /** Every history's cursor in one chat; a failed read throws. */
  async findByChatId(chatId: string): Promise<HistorySweepCursor[]> {
    return this.findByFilterOrThrow({ chatId } as TypedQueryFilter<HistorySweepCursor>)
  }

  /** Every cursor (backup); a failed read throws. */
  async findAllOrThrow(): Promise<HistorySweepCursor[]> {
    return this.findByFilterOrThrow({} as TypedQueryFilter<HistorySweepCursor>)
  }

  // ============================================================================
  // Writes
  // ============================================================================

  /**
   * Move a history's cursor in one chat forward (insert, or advance, in one
   * statement). The check against the live row is in the statement itself:
   * a sweep decides its cursor from a read taken when it started, and in the
   * job child its write is replayed by the parent later, so a close filed
   * meanwhile (which moved the cursor further) must not be undone. A cursor
   * at an earlier `lastMessageAt` than the stored one is left alone.
   */
  async setCursor(historyId: string, chatId: string, lastMessageId: string, lastMessageAt: string): Promise<void> {
    await this.safeQuery(
      async () => {
        await this.getCollection()
        const db = requireMainDb('History sweep cursor')
        const now = this.getCurrentTimestamp()
        const result = db.prepare(
          `INSERT INTO "history_sweep_cursors" ("id", "historyId", "chatId", "lastMessageId", "lastMessageAt", "createdAt", "updatedAt")
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT("id") DO UPDATE SET "lastMessageId" = excluded."lastMessageId",
             "lastMessageAt" = excluded."lastMessageAt", "updatedAt" = excluded."updatedAt"
           WHERE excluded."lastMessageAt" >= "history_sweep_cursors"."lastMessageAt"`,
        ).run(historySweepCursorId(historyId, chatId), historyId, chatId, lastMessageId, lastMessageAt, now, now)
        if (result.changes === 0) {
          logger.debug('[HistorySweepCursors] Cursor already further on; left alone', { historyId, chatId, lastMessageId, lastMessageAt })
        } else {
          logger.debug('[HistorySweepCursors] Cursor set', { historyId, chatId, lastMessageId })
        }
      },
      'Error setting history sweep cursor',
      { historyId, chatId },
    )
  }

  /** Forget every cursor in a chat (the chat is being deleted). */
  async deleteByChatId(chatId: string): Promise<number> {
    return this.safeQuery(
      async () => this.deleteMany({ chatId } as TypedQueryFilter<HistorySweepCursor>),
      'Error deleting history sweep cursors for chat',
      { chatId },
      0,
    )
  }

  /** Forget every cursor of a history (the history is being deleted). */
  async deleteByHistoryId(historyId: string): Promise<number> {
    return this.safeQuery(
      async () => this.deleteMany({ historyId } as TypedQueryFilter<HistorySweepCursor>),
      'Error deleting history sweep cursors for history',
      { historyId },
      0,
    )
  }
}
