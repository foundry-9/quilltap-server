/**
 * Database Abstraction Layer - Chat Scene Closes Repository
 *
 * The ledger of scene closes: one row per close of a stretch of one chat,
 * `filed` or `dismissed`, in `seq` order. The `record` column is the
 * all-seeing account of a filed stretch, kept in no document store, so no
 * character's document tools can reach it.
 *
 * Written only by `lib/scene-close/` (a grep-test holds it): file a close,
 * dismiss a stretch, remove the latest close.
 */

import {
  type ChatSceneClose,
} from '@/lib/schemas/history.types'
import { AbstractBaseRepository } from './base.repository'
import type { EveryRow } from './every-row'
import { logger } from '@/lib/logger'
import type { TypedQueryFilter } from '../interfaces'
import { chatSceneCloses } from '../tables/chats'

export class ChatSceneClosesRepository extends AbstractBaseRepository<ChatSceneClose> {
  constructor() {
    super(chatSceneCloses)
  }

  // ============================================================================
  // Reads
  // ============================================================================

  /** A chat's closes in `seq` order; a failed read throws. */
  async findByChatId(chatId: string): Promise<ChatSceneClose[]> {
    const rows = await this.findByFilterOrThrow({ chatId } as TypedQueryFilter<ChatSceneClose>)
    logger.debug('[SceneCloses] Read a chat\'s closes', { chatId, count: rows.length })
    return rows.sort((a, b) => a.seq - b.seq)
  }

  /**
   * A chat's closes in `seq` order, and the ones that had to be left out.
   *
   * @throws RepositoryReadError
   */
  async readEveryOfChat(chatId: string): Promise<EveryRow<ChatSceneClose>> {
    return this.readEveryWhere({ chatId } as TypedQueryFilter<ChatSceneClose>, { sort: { seq: 1 } })
  }

  /** A chat's latest close, or null. */
  async findLatestByChatId(chatId: string): Promise<ChatSceneClose | null> {
    const rows = await this.findByChatId(chatId)
    return rows[rows.length - 1] ?? null
  }

  /** Every close (backup); a failed read throws. */
  async findAllOrThrow(): Promise<ChatSceneClose[]> {
    return this.findByFilterOrThrow({} as TypedQueryFilter<ChatSceneClose>)
  }

  // ============================================================================
  // Writes
  // ============================================================================

  /** Delete every close of a chat (the chat is being deleted). */
  async deleteByChatId(chatId: string): Promise<number> {
    return this.safeQuery(
      async () => this.deleteMany({ chatId } as TypedQueryFilter<ChatSceneClose>),
      'Error deleting scene closes for chat',
      { chatId },
      0,
    )
  }
}
