/**
 * Database Abstraction Layer - Memory Extraction Cursors Repository
 *
 * One row per (chat, fold-grain extraction pass): the last message that pass
 * has read (memory refactor §3.7). The passes read and advance cursors only
 * through `lib/memory/extraction/cursors.ts`; bundles carry them through
 * `lib/memory/extraction/cursor-bundle.ts`.
 *
 * Reads throw on failure rather than answering "no cursor": a pass that took a
 * failed read for an empty cursor would re-read history it has covered, and the
 * catch-up sweep would enqueue a job for every idle chat (review of PR 94).
 * They go through the base's strict finders (`findByFilterOrThrow`,
 * `findOneByFilterOrThrow`): the ordinary ones swallow a failed read and
 * answer empty, so a wrapper around them could never throw (#413).
 *
 * Method names follow the job child's proxy rules: reads start with `find`,
 * writes with `set` / `clear` (see
 * `lib/background-jobs/child/child-repositories-proxy.ts`), so a cursor written
 * here inside a job is buffered and committed with the job's other writes. A
 * fold pass's advance must not wait for that, and goes to the parent instead
 * (`advanceFoldCursor` in `cursors.ts`, #1119).
 */

import { requireMainDb } from './main-db'
import {
  MemoryExtractionCursorSchema,
  extractionCursorId,
  type ExtractionCursorMap,
  type ExtractionCursorPass,
  type MemoryExtractionCursor,
} from '@/lib/schemas/memory-extraction-cursor.types'
import { AbstractBaseRepository } from './base.repository'
import { logger } from '@/lib/logger'
import type { TypedQueryFilter } from '../interfaces'

export class MemoryExtractionCursorsRepository extends AbstractBaseRepository<MemoryExtractionCursor> {
  constructor() {
    super('memory_extraction_cursors', MemoryExtractionCursorSchema)
  }

  async create(
    data: Omit<MemoryExtractionCursor, 'id' | 'createdAt' | 'updatedAt'>,
    options?: import('./base.repository').CreateOptions,
  ): Promise<MemoryExtractionCursor> {
    return this._create(data, { ...options, id: options?.id ?? extractionCursorId(data.chatId, data.pass) })
  }

  // ============================================================================
  // Reads
  // ============================================================================

  /** A chat's cursors, keyed by pass. Empty when no pass has read the chat; a failed read throws. */
  async findByChatId(chatId: string): Promise<ExtractionCursorMap> {
    const map = toMap(await this.findByFilterOrThrow({ chatId } as TypedQueryFilter<MemoryExtractionCursor>))
    logger.debug('[ExtractionCursors] Read a chat\'s cursors', { chatId, passes: Object.keys(map).length })
    return map
  }

  /** One pass's cursor for a chat, or null when the pass has not read it; a failed read throws. */
  async findCursor(chatId: string, pass: ExtractionCursorPass): Promise<string | null> {
    const row = await this.findOneByFilterOrThrow({ id: extractionCursorId(chatId, pass) } as TypedQueryFilter<MemoryExtractionCursor>)
    logger.debug('[ExtractionCursors] Read a cursor', { chatId, pass, found: row !== null })
    return row?.messageId ?? null
  }

  /** Every chat's cursors (the daily catch-up sweep reads them in one pass); a failed read throws. */
  async findAllByChat(): Promise<Map<string, ExtractionCursorMap>> {
    const byChat = new Map<string, ExtractionCursorMap>()
    for (const row of await this.findByFilterOrThrow({} as TypedQueryFilter<MemoryExtractionCursor>)) {
      const map = byChat.get(row.chatId) ?? {}
      map[row.pass] = row.messageId
      byChat.set(row.chatId, map)
    }
    logger.debug('[ExtractionCursors] Read every chat\'s cursors', { chats: byChat.size })
    return byChat
  }

  // ============================================================================
  // Writes
  // ============================================================================

  /**
   * Move a chat's cursor for one pass to `messageId` (insert or replace). An
   * upsert in one statement, so two jobs advancing the same cursor cannot
   * collide on the primary key.
   */
  async setCursor(chatId: string, pass: ExtractionCursorPass, messageId: string): Promise<void> {
    await this.safeQuery(
      async () => {
        // Ensures the table exists (and validates the shape) before the raw write.
        await this.getCollection()
        const db = requireMainDb('Extraction cursor')
        const now = this.getCurrentTimestamp()
        db.prepare(
          `INSERT INTO "memory_extraction_cursors" ("id", "chatId", "pass", "messageId", "createdAt", "updatedAt")
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT("id") DO UPDATE SET "messageId" = excluded."messageId", "updatedAt" = excluded."updatedAt"`,
        ).run(extractionCursorId(chatId, pass), chatId, pass, messageId, now, now)
        logger.debug('[ExtractionCursors] Cursor set', { chatId, pass, messageId })
      },
      'Error setting extraction cursor',
      { chatId, pass },
    )
  }

  /** Forget one pass's cursor for a chat: the pass reads the chat from the start again. */
  async clearCursor(chatId: string, pass: ExtractionCursorPass): Promise<boolean> {
    return this.safeQuery(
      async () => {
        const removed = await this.deleteMany({ id: extractionCursorId(chatId, pass) } as TypedQueryFilter<MemoryExtractionCursor>)
        logger.debug('[ExtractionCursors] Cursor cleared', { chatId, pass, removed })
        return removed > 0
      },
      'Error clearing extraction cursor',
      { chatId, pass },
      false,
    )
  }

  /** Forget every cursor of a chat. */
  async clearForChat(chatId: string): Promise<number> {
    return this.safeQuery(
      async () => this.deleteMany({ chatId } as TypedQueryFilter<MemoryExtractionCursor>),
      'Error clearing extraction cursors for chat',
      { chatId },
      0,
    )
  }
}

function toMap(rows: MemoryExtractionCursor[]): ExtractionCursorMap {
  const map: ExtractionCursorMap = {}
  for (const row of rows) map[row.pass] = row.messageId
  return map
}
