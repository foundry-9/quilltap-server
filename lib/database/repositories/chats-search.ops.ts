/**
 * Chat Search & Replace Operations
 *
 * Handles text search and replace within chat messages:
 * count matches, search across chats, and bulk replace.
 */

import { ChatEventSchema } from '@/lib/schemas/types';
import { QueryFilter } from '../interfaces';
import { logger } from '@/lib/logger';
import { rawQuery } from '../manager';
import { chatMessageFtsEligibilitySql } from '../backends/sqlite/chat-message-fts';
import { buildFtsMatchExpression } from './fts-query';
import { escapeLikeLiteral } from './like-escape';
import type { ChatOpsContext } from './chats-ops-context';
import { sqlInList } from '../backends/sqlite/in-list';
import { ChatMessagesOps } from './chats-messages.ops';
import { safeQuery } from './safe-query';

/** Maximum allowed search query length to prevent excessive memory usage */
export const MAX_SEARCH_QUERY_LENGTH = 1000;

/** One row of a global message search, before it is shaped for the caller. */
interface GlobalSearchRow {
  id: string;
  chatId: string;
  role: string;
  participantId: string | null;
  createdAt: string;
  content: string | null;
}

/** One hit of {@link ChatSearchReplaceOps.searchMessagesGlobal}. */
export interface GlobalMessageSearchHit {
  messageId: string;
  content: string;
  chatId: string;
  role: string;
  /** The seat that spoke the line (resolve with `resolveSpeakerNames`). */
  participantId: string | null;
  createdAt: string;
}

/**
 * Wrap a matching-ids query so the message text is decoded ONLY for the rows
 * that survive `ORDER BY … LIMIT`.
 *
 * This is not cosmetic. SQLite puts a query's output columns into the sorter
 * record, so a `qt_text("content")` in the outer SELECT list is evaluated for
 * every match before the limit is applied. On 142,000 rows, a query for a word
 * that appears in most messages took 1.2 s that way and 86 ms this way —
 * identical results — because only 100 rows are ever decompressed. A rare term
 * (the normal case) costs a tenth of a millisecond either way.
 *
 * The inner query therefore carries nothing but the id and the sort key.
 */
function deferTextDecode(matchingIdsSql: string): string {
  return `
    SELECT m."id" AS id, m."chatId" AS chatId, m."role" AS role,
           m."participantId" AS participantId,
           s."ca" AS createdAt, qt_text(m."content") AS content
      FROM (${matchingIdsSql}) s
      JOIN "chat_messages" m ON m."id" = s."mid"
     ORDER BY s."ca" DESC
  `;
}

/**
 * The indexed path: probe the FTS5 index, then join back for the columns the
 * caller wants.
 *
 * The eligibility filter is repeated against the joined row so that an index
 * built under an older, looser rule (#121: Staff whispers were indexed) can
 * never surface a row the current rule excludes, even before it is rebuilt.
 *
 * The `chatId IN …` list is built by `sqlInList`: ordinary placeholders for
 * a short list, and one JSON parameter for a long one, so a caller's list of
 * every chat in the instance never runs into SQLite's bound-variable cap.
 */
function buildFtsSearchSql(chatIdList: string): string {
  return deferTextDecode(`
      SELECT x."messageId" AS mid, mm."createdAt" AS ca
        FROM "chat_messages_fts" f
        JOIN "chat_messages_fts_map" x ON x."ftsId" = f.rowid
        JOIN "chat_messages" mm        ON mm."id" = x."messageId"
       WHERE "chat_messages_fts" MATCH ?
         AND ${chatMessageFtsEligibilitySql('mm')}
         AND mm."chatId" IN ${chatIdList}
       ORDER BY mm."createdAt" DESC
       LIMIT ?
  `);
}

/**
 * The fallback path: an exact substring scan, for queries FTS cannot answer
 * (all tokens under two characters, or no tokens at all).
 *
 * Slow, correct and rare — and slower still now that the column is compressed,
 * since every row must be decompressed to be compared. That cost is the reason
 * the fallback is reserved for queries the index genuinely cannot serve.
 *
 * Built as a direct `LIKE … ESCAPE` rather than through the repository's
 * `$contains` filter because the content column is compressed and must be
 * read through `qt_text()`, which the filter layer does not do.
 */
function buildLikeSearchSql(chatIdList: string): string {
  return deferTextDecode(`
      SELECT mm."id" AS mid, mm."createdAt" AS ca
        FROM "chat_messages" mm
       WHERE ${chatMessageFtsEligibilitySql('mm')}
         AND mm."chatId" IN ${chatIdList}
         AND qt_text(mm."content") LIKE ? ESCAPE '\\'
       ORDER BY mm."createdAt" DESC
       LIMIT ?
  `);
}

export class ChatSearchReplaceOps {
  constructor(
    private readonly ctx: ChatOpsContext,
    private readonly messagesOps: ChatMessagesOps
  ) {}

  /**
   * Count messages containing specific text in a chat
   * @param chatId The chat ID
   * @param searchText Text to search for
   * @returns Number of messages containing the text
   */
  async countMessagesWithText(chatId: string, searchText: string): Promise<number> {
    return safeQuery(async () => {
      if (searchText.length > MAX_SEARCH_QUERY_LENGTH) {
        logger.warn('Search text exceeds maximum length', {
          chatId,
          queryLength: searchText.length,
          maxLength: MAX_SEARCH_QUERY_LENGTH,
        });
        return 0;
      }
      const messages = await this.messagesOps.getMessages(chatId);
      let count = 0;

      for (const msg of messages) {
        if (msg.type === 'message' && msg.content.includes(searchText)) {
          count++;
        }
      }
      return count;
    }, 'Failed to count messages with text', { chatId }, 0);
  }

  /**
   * Search messages globally across multiple chats
   * @param chatIds Array of chat IDs to search within
   * @param searchText Text to search for (case-insensitive)
   * @param limit Maximum number of results to return (default 100)
   * @returns Array of matching messages with their metadata
   */
  async searchMessagesGlobal(
    chatIds: string[],
    searchText: string,
    limit = 100
  ): Promise<GlobalMessageSearchHit[]> {
    return safeQuery(async () => {
      if (searchText.length > MAX_SEARCH_QUERY_LENGTH) {
        logger.warn('Global search text exceeds maximum length', {
          queryLength: searchText.length,
          maxLength: MAX_SEARCH_QUERY_LENGTH,
        });
        return [];
      }

      if (chatIds.length === 0) {
        return [];
      }

      const plan = buildFtsMatchExpression(searchText);
      const chatIdList = sqlInList(chatIds);
      logger.debug('Global message search plan', {
        path: plan.kind,
        tokens: plan.tokens.length,
        chatCount: chatIds.length,
        ...(plan.kind === 'fallback' ? { reason: plan.reason } : {}),
      });

      let rows: GlobalSearchRow[] | null = null;

      if (plan.kind === 'fts') {
        try {
          rows = await rawQuery<GlobalSearchRow[]>(buildFtsSearchSql(chatIdList.sql), [
            plan.match,
            ...chatIdList.params,
            limit,
          ]);
        } catch (ftsError) {
          // The index is created by `create-chat-message-fts-v1` and healed
          // at every boot, so this should not happen — but a search bar that
          // returns nothing is a worse failure than a slow one.
          logger.warn('FTS message search failed; falling back to an exact scan', {
            error: ftsError instanceof Error ? ftsError.message : String(ftsError),
          });
          rows = null;
        }
      }

      if (rows === null) {
        const likePattern =
          plan.kind === 'fallback' ? plan.likePattern : `%${escapeLikeLiteral(searchText)}%`;
        rows = await rawQuery<GlobalSearchRow[]>(buildLikeSearchSql(chatIdList.sql), [
          ...chatIdList.params,
          likePattern,
          limit,
        ]);
      }

      return rows.map(row => ({
        messageId: row.id,
        content: row.content ?? '',
        chatId: row.chatId,
        role: row.role,
        participantId: row.participantId ?? null,
        createdAt: row.createdAt,
      }));
    }, 'Failed to search messages globally', { chatCount: chatIds.length }, []);
  }

  /**
   * Replace text in all messages of a chat
   * @param chatId The chat ID
   * @param searchText Text to find
   * @param replaceText Text to replace with
   * @returns Number of messages updated
   */
  async replaceInMessages(
    chatId: string,
    searchText: string,
    replaceText: string
  ): Promise<number> {
    return safeQuery(async () => {
      const messages = await this.messagesOps.getMessages(chatId);
      let updatedCount = 0;

      const messagesCollection = await this.ctx.getMessagesCollection();
      for (const msg of messages) {
        if (msg.type === 'message' && msg.content.includes(searchText)) {
          const newContent = msg.content.split(searchText).join(replaceText);
          if (newContent !== msg.content) {
            ChatEventSchema.parse({ ...msg, content: newContent });
            await messagesCollection.updateOne(
              { id: msg.id } as QueryFilter,
              { $set: { content: newContent } }
            );
            updatedCount++;
          }
        }
      }

      if (updatedCount === 0) {
        return 0;
      }

      // Note: We intentionally don't update chat.updatedAt here since message edits
      // are not considered "new messages" for sorting purposes

      // But it IS a transcript change, and this is the one message-writing path
      // that doesn't go through the add/update/delete funnel. Without this, an
      // open Salon tab would go on being told "unchanged" while every line it
      // is displaying had its text rewritten underneath it.
      await this.messagesOps.announceTranscriptChange(chatId);

      logger.info('Replaced text in messages', { chatId, updatedCount });
      return updatedCount;
    }, 'Failed to replace text in messages', { chatId });
  }
}
