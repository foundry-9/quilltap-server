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
import { createTextMatcher, EXACT_MATCH, type TextMatchOptions } from '@/lib/search-replace/text-matcher';
import {
  emptyMessageReplaceCounts,
  planMessageReplacement,
  MESSAGE_REPLACE_CLASSES,
  type MessageReplaceClass,
  type MessageReplaceCounts,
} from '@/lib/search-replace/message-plan';
import { getErrorMessage } from '@/lib/error-utils';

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
  /** The seat that spoke the line (resolve with `loadSpeakerNames`). */
  participantId: string | null;
  createdAt: string;
}

/**
 * Narrows {@link ChatSearchReplaceOps.searchMessagesGlobal} in the query
 * itself, before the limit, so a capped search counts only rows that pass.
 */
export interface GlobalMessageSearchFilters {
  /**
   * Only messages written inside this window, both ends inclusive. The bounds
   * are compared with the stored `createdAt` strings (ISO timestamps), so pass
   * ISO timestamps.
   */
  window?: { from: string; to: string };
  /** Only messages spoken from these seats (`participantId`). An empty list matches nothing. */
  participantIds?: readonly string[];
}

/** The filters as `AND …` clauses on the message alias `mm`, with their parameters. */
function buildFilterSql(filters: GlobalMessageSearchFilters): { sql: string; params: unknown[] } {
  let sql = '';
  const params: unknown[] = [];
  if (filters.window) {
    sql += ' AND mm."createdAt" >= ? AND mm."createdAt" <= ?';
    params.push(filters.window.from, filters.window.to);
  }
  if (filters.participantIds) {
    const seats = sqlInList(filters.participantIds);
    sql += ` AND mm."participantId" IN ${seats.sql}`;
    params.push(...seats.params);
  }
  return { sql, params };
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
function buildFtsSearchSql(chatIdList: string, filterSql: string): string {
  return deferTextDecode(`
      SELECT x."messageId" AS mid, mm."createdAt" AS ca
        FROM "chat_messages_fts" f
        JOIN "chat_messages_fts_map" x ON x."ftsId" = f.rowid
        JOIN "chat_messages" mm        ON mm."id" = x."messageId"
       WHERE "chat_messages_fts" MATCH ?
         AND ${chatMessageFtsEligibilitySql('mm')}
         AND mm."chatId" IN ${chatIdList}${filterSql}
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
function buildLikeSearchSql(chatIdList: string, filterSql: string): string {
  return deferTextDecode(`
      SELECT mm."id" AS mid, mm."createdAt" AS ca
        FROM "chat_messages" mm
       WHERE ${chatMessageFtsEligibilitySql('mm')}
         AND mm."chatId" IN ${chatIdList}${filterSql}
         AND qt_text(mm."content") LIKE ? ESCAPE '\\'
       ORDER BY mm."createdAt" DESC
       LIMIT ?
  `);
}

/** Narrows {@link ChatSearchReplaceOps.findChatIdsWithMessageText}. */
export interface FindChatIdsWithMessageTextOptions {
  /** Scan only these chats. Omitted: every chat. */
  chatIds?: readonly string[];
}

/** How a replace over a chat's messages matches, and which classes of row it rewrites. */
export interface MessageReplaceOptions {
  /** Defaults to an exact, case-sensitive substring match. */
  match?: TextMatchOptions;
  /** Defaults to both classes: what was spoken, and the staff's lines. */
  classes?: readonly MessageReplaceClass[];
}

export class ChatSearchReplaceOps {
  constructor(
    private readonly ctx: ChatOpsContext,
    private readonly messagesOps: ChatMessagesOps
  ) {}

  /**
   * Count the messages in a chat that a replace would rewrite. Which rows
   * count is `planMessageReplacement`'s rule, the same one
   * {@link replaceInMessages} writes by.
   * @param chatId The chat ID
   * @param searchText Text to search for
   * @returns Number of messages containing the text
   */
  async countMessagesWithText(
    chatId: string,
    searchText: string,
    options: MessageReplaceOptions = {}
  ): Promise<number> {
    return safeQuery(async () => {
      if (searchText.length > MAX_SEARCH_QUERY_LENGTH) {
        logger.warn('Search text exceeds maximum length', {
          chatId,
          queryLength: searchText.length,
          maxLength: MAX_SEARCH_QUERY_LENGTH,
        });
        return 0;
      }
      const matcher = createTextMatcher(searchText, '', options.match ?? EXACT_MATCH);
      const classes = options.classes ?? MESSAGE_REPLACE_CLASSES;
      const messages = await this.messagesOps.getMessages(chatId);
      let count = 0;

      for (const msg of messages) {
        if (planMessageReplacement(msg, matcher, classes)) count++;
      }
      return count;
    }, 'Failed to count messages with text', { chatId }, 0);
  }

  /**
   * The chats that hold `likeText` in a message's text, as a case-folding
   * substring scan: the candidates a replace across every chat needs to look
   * at, so it does not read every conversation in the instance. The scan
   * folds ASCII letter case only, so hand it a matcher's `prefilterText`,
   * never a raw search term.
   *
   * `options.chatIds` narrows the scan to those chats (a character's
   * Conversations tab searches only its own); an empty list answers `[]`
   * without a query. Omitted, every chat in the instance is scanned.
   *
   * Rethrows: a failed scan must not look like "no chat holds the term",
   * which would end a replace having silently skipped every message.
   */
  async findChatIdsWithMessageText(
    likeText: string,
    options: FindChatIdsWithMessageTextOptions = {}
  ): Promise<string[]> {
    return safeQuery(async () => {
      const { chatIds } = options;
      if (chatIds && chatIds.length === 0) {
        logger.debug('No chats to scan for message text');
        return [];
      }
      const pattern = `%${escapeLikeLiteral(likeText)}%`;
      const scope = chatIds ? sqlInList(chatIds) : null;
      const rows = await rawQuery<Array<{ chatId: string }>>(
        `SELECT DISTINCT mm."chatId" AS chatId
           FROM "chat_messages" mm
          WHERE mm."type" = 'message'
            AND mm."role" IN ('USER','ASSISTANT')${scope ? `
            AND mm."chatId" IN ${scope.sql}` : ''}
            AND (qt_text(mm."content") LIKE ? ESCAPE '\\'
                 OR qt_text(mm."opaqueContent") LIKE ? ESCAPE '\\')`,
        [...(scope ? scope.params : []), pattern, pattern]
      );
      logger.debug('Found chats holding message text', {
        chats: rows.length,
        scopedTo: chatIds ? chatIds.length : 'all',
      });
      return rows.map(row => row.chatId);
    }, 'Failed to find chats holding message text');
  }

  /**
   * Search messages globally across multiple chats
   * @param chatIds Array of chat IDs to search within
   * @param searchText Text to search for (case-insensitive)
   * @param limit Maximum number of results to return (default 100)
   * @param filters A time window and a set of seats, applied in the query
   *   before the limit (#596)
   * @returns Array of matching messages with their metadata
   */
  async searchMessagesGlobal(
    chatIds: string[],
    searchText: string,
    limit = 100,
    filters: GlobalMessageSearchFilters = {}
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

      if (filters.participantIds && filters.participantIds.length === 0) {
        logger.debug('Global message search given no seats to match; nothing to search');
        return [];
      }

      const plan = buildFtsMatchExpression(searchText);
      const chatIdList = sqlInList(chatIds);
      const filter = buildFilterSql(filters);
      logger.debug('Global message search plan', {
        path: plan.kind,
        tokens: plan.tokens.length,
        chatCount: chatIds.length,
        windowed: !!filters.window,
        seatCount: filters.participantIds?.length,
        ...(plan.kind === 'fallback' ? { reason: plan.reason } : {}),
      });

      let rows: GlobalSearchRow[] | null = null;

      if (plan.kind === 'fts') {
        try {
          rows = await rawQuery<GlobalSearchRow[]>(buildFtsSearchSql(chatIdList.sql, filter.sql), [
            plan.match,
            ...chatIdList.params,
            ...filter.params,
            limit,
          ]);
        } catch (ftsError) {
          // The index is created by `create-chat-message-fts-v1` and healed
          // at every boot, so this should not happen — but a search bar that
          // returns nothing is a worse failure than a slow one.
          logger.warn('FTS message search failed; falling back to an exact scan', {
            error: getErrorMessage(ftsError),
          });
          rows = null;
        }
      }

      if (rows === null) {
        const likePattern =
          plan.kind === 'fallback' ? plan.likePattern : `%${escapeLikeLiteral(searchText)}%`;
        rows = await rawQuery<GlobalSearchRow[]>(buildLikeSearchSql(chatIdList.sql, filter.sql), [
          ...chatIdList.params,
          ...filter.params,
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
   * Replace text in a chat's messages.
   *
   * Which rows are rewritten, and how, is `planMessageReplacement`'s rule
   * (`lib/search-replace/message-plan.ts`): messages spoken as USER or
   * ASSISTANT, with a staff line's `opaqueContent` twin rewritten beside its
   * `content`. TOOL rows hold JSON records and are never touched.
   *
   * @param chatId The chat ID
   * @param searchText Text to find
   * @param replaceText Text to replace with
   * @returns Per class, the messages updated and the occurrences replaced
   */
  async replaceInMessages(
    chatId: string,
    searchText: string,
    replaceText: string,
    options: MessageReplaceOptions = {}
  ): Promise<MessageReplaceCounts> {
    return safeQuery(async () => {
      const matcher = createTextMatcher(searchText, replaceText, options.match ?? EXACT_MATCH);
      const classes = options.classes ?? MESSAGE_REPLACE_CLASSES;
      const messages = await this.messagesOps.getMessages(chatId);
      const counts = emptyMessageReplaceCounts();
      let updatedCount = 0;

      // Every rewrite is checked before any is written: a row that would not
      // validate fails the chat whole, rather than leaving it half rewritten
      // with no transcript announcement and no archive render.
      const planned = [];
      for (const msg of messages) {
        const plan = planMessageReplacement(msg, matcher, classes);
        if (!plan) continue;
        ChatEventSchema.parse({ ...msg, ...plan.patch });
        planned.push({ msg, plan });
      }

      const messagesCollection = await this.ctx.getMessagesCollection();
      for (const { msg, plan } of planned) {
        await messagesCollection.updateOne(
          { id: msg.id } as QueryFilter,
          { $set: plan.patch }
        );
        counts[plan.class].messages++;
        counts[plan.class].occurrences += plan.occurrences;
        updatedCount++;
      }

      if (updatedCount === 0) {
        return counts;
      }

      // Note: We intentionally don't update chat.updatedAt here since message edits
      // are not considered "new messages" for sorting purposes

      // But it IS a transcript change, and this is the one message-writing path
      // that doesn't go through the add/update/delete funnel. Without this, an
      // open Salon tab would go on being told "unchanged" while every line it
      // is displaying had its text rewritten underneath it.
      await this.messagesOps.announceTranscriptChange(chatId);

      logger.info('Replaced text in messages', { chatId, updatedCount, counts });
      return counts;
    }, 'Failed to replace text in messages', { chatId });
  }
}
