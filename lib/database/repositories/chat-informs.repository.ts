/**
 * Database Abstraction Layer - Chat Informs Repository
 *
 * Backend-agnostic repository for the Salon's **Inform** rows: an
 * out-of-character passage the operator hands to one or more LLM-controlled
 * seats, delivered verbatim as its own system block on each target's next
 * generation.
 *
 * A **standing** row (`permanent: true`) is never retired by consumption: it is
 * in force for every generation its seat makes in this chat until the operator
 * withdraws it. `consumedAt` / `consumedByMessageId` on such a row record only
 * its first delivery. `isInformInForce` is the one definition of "still owed".
 *
 * A batch is named by its chat and its `batchId` together, never by the id
 * alone: imports made before 5.1 gave a copied chat the original's batch ids.
 *
 * One row per (batch × target). Because the body is duplicated per target,
 * consumption is a single-row write — there is no shared array for a buffered
 * job-child write to clobber when two seats consume in the same batch.
 *
 * Method names are chosen so the background-job child proxy classifies them
 * correctly without an override: reads start with `find`, writes with
 * `create` / `mark` / `delete`
 * (see `lib/background-jobs/child/child-repositories-proxy.ts`).
 */

import { randomUUID } from 'node:crypto';
import {
  ChatInform,
  isInformInForce,
  type PendingInformBatch,
} from '@/lib/schemas/chat-inform.types';
import { AbstractBaseRepository } from './base.repository';
import type { EveryRow } from './every-row';
import { logger } from '@/lib/logger';
import { TypedQueryFilter } from '../interfaces';
import { chatInforms } from '../tables/chats';

/** Posting order: oldest first, `id` breaking a same-millisecond tie. */
function byPostingOrder(a: ChatInform, b: ChatInform): number {
  const delta = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
  return delta !== 0 ? delta : a.id.localeCompare(b.id);
}

/**
 * Delivery order: standing rows first, then one-shot rows, each in posting
 * order. Standing passages are the same turn after turn, so putting them ahead
 * of the one-shots keeps the front of the block stable for providers that
 * cache by prefix.
 */
function byDeliveryOrder(a: ChatInform, b: ChatInform): number {
  if (Boolean(a.permanent) !== Boolean(b.permanent)) return a.permanent ? -1 : 1;
  return byPostingOrder(a, b);
}

export class ChatInformsRepository extends AbstractBaseRepository<ChatInform> {
  constructor() {
    super(chatInforms);
  }

  // ============================================================================
  // Reads
  // ============================================================================

  /**
   * Every row still in force for one seat, in delivery order: standing rows
   * (whether or not they have been delivered before), then unconsumed one-shot
   * rows, each oldest first. This is what the prompt path delivers; `id`
   * breaks a createdAt tie so stacking order is stable across the two rows a
   * single post can mint in the same millisecond.
   */
  async findPendingForParticipant(chatId: string, participantId: string): Promise<ChatInform[]> {
    return this.safeQuery(
      async () => {
        const rows = await this.findByFilter({
          chatId,
          participantId,
        } as TypedQueryFilter<ChatInform>);
        return rows.filter(isInformInForce).sort(byDeliveryOrder);
      },
      'Error finding pending informs for participant',
      { chatId, participantId },
      []
    );
  }

  /**
   * Rows a seat already consumed on any of `messageIds` — the swipe re-apply
   * set. A swipe of a message re-rolls the line that message was, so it must
   * see exactly the informs that generation saw, and no others.
   */
  async findConsumedByMessages(
    chatId: string,
    participantId: string,
    messageIds: string[],
  ): Promise<ChatInform[]> {
    if (messageIds.length === 0) return [];
    return this.safeQuery(
      async () => {
        const wanted = new Set(messageIds);
        const rows = await this.findByFilter({
          chatId,
          participantId,
        } as TypedQueryFilter<ChatInform>);
        return rows
          .filter(r => r.consumedByMessageId && wanted.has(r.consumedByMessageId))
          .sort(byDeliveryOrder);
      },
      'Error finding informs consumed by messages',
      { chatId, participantId, messageCount: messageIds.length },
      []
    );
  }

  /**
   * Rows still in force for a chat, folded back into the batches they were
   * posted as — one entry per post, carrying the seats still owed it (every
   * target, for a standing batch). Drives the composer's pending chip.
   */
  async findPendingBatches(chatId: string): Promise<PendingInformBatch[]> {
    return this.safeQuery(
      async () => {
        const rows = await this.findByFilter({ chatId } as TypedQueryFilter<ChatInform>);
        const pending = rows.filter(isInformInForce).sort(byPostingOrder);

        const batches = new Map<string, PendingInformBatch>();
        for (const row of pending) {
          const existing = batches.get(row.batchId);
          if (existing) {
            existing.pendingParticipantIds.push(row.participantId);
            continue;
          }
          batches.set(row.batchId, {
            batchId: row.batchId,
            contentMarkdown: row.contentMarkdown,
            createdAt: row.createdAt,
            recordMessageId: row.recordMessageId ?? null,
            permanent: Boolean(row.permanent),
            pendingParticipantIds: [row.participantId],
          });
        }
        return [...batches.values()];
      },
      'Error finding pending inform batches',
      { chatId },
      []
    );
  }

  /**
   * Every inform of a chat, consumed ones too, and the ones that had to be left out.
   *
   * @throws RepositoryReadError
   */
  async readEveryOfChat(chatId: string): Promise<EveryRow<ChatInform>> {
    return this.readEveryWhere({ chatId } as TypedQueryFilter<ChatInform>);
  }

  /** Every row for a chat, consumed included. */
  async findByChatId(chatId: string): Promise<ChatInform[]> {
    return this.safeQuery(
      async () => this.findByFilter({ chatId } as TypedQueryFilter<ChatInform>),
      'Error finding informs by chat ID',
      { chatId },
      []
    );
  }

  /** Every row of one batch of a chat, consumed included. */
  async findByBatchId(chatId: string, batchId: string): Promise<ChatInform[]> {
    return this.safeQuery(
      async () => this.findByFilter({ chatId, batchId } as TypedQueryFilter<ChatInform>),
      'Error finding informs by batch ID',
      { chatId, batchId },
      []
    );
  }

  // ============================================================================
  // Writes
  // ============================================================================

  /**
   * Mint one batch: a fresh `batchId` and one row per target, all carrying the
   * same body. `permanent` makes it a standing inform for this chat. Every row
   * is validated first and all are written in one transaction, so a batch is
   * stored whole or not at all. Returns the created rows.
   */
  async createBatch(params: {
    chatId: string;
    contentMarkdown: string;
    participantIds: string[];
    recordMessageId?: string | null;
    permanent?: boolean;
  }): Promise<ChatInform[]> {
    const permanent = params.permanent === true;
    const batchId = randomUUID();
    return this.safeWrite(
      async () => {
        const now = this.getCurrentTimestamp();
        const rows = params.participantIds.map((participantId) => this.validate({
          id: this.generateId(),
          chatId: params.chatId,
          batchId,
          participantId,
          contentMarkdown: params.contentMarkdown,
          recordMessageId: params.recordMessageId ?? null,
          permanent,
          createdAt: now,
          updatedAt: now,
          consumedAt: null,
          consumedByMessageId: null,
        }));

        const collection = await this.getCollection();
        await collection.insertMany(rows);

        logger.debug('Inform batch created', {
          collection: 'chat_informs',
          chatId: params.chatId,
          batchId,
          targetCount: rows.length,
          recordMessageId: params.recordMessageId ?? null,
          permanent,
        });

        return rows;
      },
      'Error creating inform batch',
      { chatId: params.chatId, batchId, targetCount: params.participantIds.length },
    );
  }

  /**
   * The batch's record could not be posted: its rows name no message, rather
   * than one that is not there. Returns how many rows were changed.
   */
  async clearRecordMessage(chatId: string, batchId: string): Promise<number> {
    const count = await this.updateMany({ chatId, batchId } as TypedQueryFilter<ChatInform>, { recordMessageId: null });
    logger.debug('Inform batch left without a record message', {
      collection: 'chat_informs',
      chatId,
      batchId,
      count,
    });
    return count;
  }

  /**
   * Mark exactly these rows consumed by `messageId`. Called once a generation
   * has produced a *persisted* assistant message — never from context building,
   * so a provider failure that saves nothing leaves the rows pending for the
   * seat's next attempt. On a standing row this stamps its first delivery and
   * leaves it in force; `buildInformBlock` only hands over rows not yet
   * stamped, so a later turn never moves the stamp.
   */
  async markConsumed(ids: string[], messageId: string): Promise<number> {
    if (ids.length === 0) return 0;
    return this.safeQuery(
      async () => {
        const now = this.getCurrentTimestamp();
        let count = 0;
        for (const id of ids) {
          const updated = await this.update(id, {
            consumedAt: now,
            consumedByMessageId: messageId,
          });
          if (updated) count++;
        }
        logger.debug('Informs marked consumed', {
          collection: 'chat_informs',
          ids,
          messageId,
          count,
        });
        return count;
      },
      'Error marking informs consumed',
      { ids, messageId },
      0
    );
  }

  /**
   * Cancel: drop every row still in force — the one-shot rows nobody has had
   * yet, and every row of a standing batch (withdrawing it is the only way it
   * ends). A seat that already consumed a one-shot passage keeps its row, so a
   * later swipe of that turn still re-applies it.
   */
  async deletePendingByBatch(chatId: string, batchId: string): Promise<number> {
    return this.safeQuery(
      async () => {
        const rows = await this.findByBatchId(chatId, batchId);
        let count = 0;
        for (const row of rows) {
          if (!isInformInForce(row)) continue;
          if (await this.delete(row.id)) count++;
        }
        logger.debug('Pending informs deleted by batch', {
          collection: 'chat_informs',
          chatId,
          batchId,
          count,
        });
        return count;
      },
      'Error deleting pending informs by batch',
      { chatId, batchId },
      0
    );
  }

  /** A seat has left the chat: it can never collect what it was owed, standing or not. */
  async deletePendingForParticipant(chatId: string, participantId: string): Promise<number> {
    return this.safeQuery(
      async () => {
        const pending = await this.findPendingForParticipant(chatId, participantId);
        let count = 0;
        for (const row of pending) {
          if (await this.delete(row.id)) count++;
        }
        logger.debug('Pending informs deleted for participant', {
          collection: 'chat_informs',
          chatId,
          participantId,
          count,
        });
        return count;
      },
      'Error deleting pending informs for participant',
      { chatId, participantId },
      0
    );
  }
}
