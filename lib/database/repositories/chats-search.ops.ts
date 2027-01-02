/**
 * Chat Search & Replace Operations
 *
 * Handles text search and replace within chat messages:
 * count matches, search across chats, and bulk replace.
 */

import { ChatEventSchema, type ChatEvent, type ChatMetadata } from '@/lib/schemas/types';
import { CHAT_TYPES_OUTSIDE_GLOBAL_SEARCH, type ChatType } from '@/lib/schemas/chat.types';
import { QueryFilter } from '../interfaces';
import { logger } from '@/lib/logger';
import { rawQuery } from '../manager';
import { chatMessageFtsEligibilitySql } from '../backends/sqlite/chat-message-fts';
import { buildFtsMatchExpression } from './fts-query';
import { escapeLikeLiteral } from './like-escape';
import { withStrictRepositoryFailures } from './strict-failures';
import type { ChatOpsContext } from './chats-ops-context';
import { sqlInList } from '../backends/sqlite/in-list';
import { ChatMessagesOps } from './chats-messages.ops';
import { safeQuery, safeWrite } from './safe-query';
import { requireMainDb } from './main-db';
import { selectSoundRows } from './select-columns';
import { chats as chatsTable } from '../tables/chats';
import { createTextMatcher, EXACT_MATCH, type TextMatchOptions } from '@/lib/search-replace/text-matcher';
import {
  emptyMessageReplaceCounts,
  planMessageReplacement,
  PartialMessageReplaceError,
  MESSAGE_REPLACE_CLASSES,
  MESSAGES_PER_TURN,
  type MessageReplaceClass,
  type MessageReplaceCounts,
  type MessageReplacement,
} from '@/lib/search-replace/message-plan';
import { getErrorMessage } from '@/lib/error-utils';
import { chunkArray } from '@/lib/utils/chunk';
import { forEachRow } from '@/lib/utils/for-each-row';
import { yieldToEventLoop } from '@/lib/utils/sleep';

/** Maximum allowed search query length to prevent excessive memory usage */
export const MAX_SEARCH_QUERY_LENGTH = 1000;

/**
 * How many chats one text-scanning statement reads at a time: one statement
 * decompresses every message of its chats, and nothing else is answered until
 * it ends.
 */
const CHATS_PER_TEXT_SCAN = 20;

/** What global search needs of a chat: its title, who is seated in it, and what a result shows. */
const GLOBAL_SEARCH_CHAT_COLUMNS = ['id', 'title', 'participants', 'messageCount', 'createdAt', 'updatedAt'] as const;
export type GlobalSearchChat = Pick<ChatMetadata, (typeof GLOBAL_SEARCH_CHAT_COLUMNS)[number]>;

/** The chats of any type but these, a chat with no type included, as SQL over the alias `t`. */
export function exceptChatTypesSql(types: readonly ChatType[]): { sql: string; params: unknown[] } {
  const except = sqlInList(types);
  return { sql: `t."chatType" IS NULL OR t."chatType" NOT IN ${except.sql}`, params: except.params };
}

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
  /**
   * Which end of the matches the limit keeps, and the order they come back
   * in (#638): `'newest'` (the default) or `'oldest'`, so "the first time X
   * was said" is one query. The window and seats still apply first.
   */
  order?: GlobalMessageSearchOrder;
}

/** The order a global message search returns its hits in. */
export type GlobalMessageSearchOrder = 'newest' | 'oldest';

/** The SQL sort direction for an order. */
function sortDirection(order: GlobalMessageSearchOrder | undefined): 'ASC' | 'DESC' {
  return order === 'oldest' ? 'ASC' : 'DESC';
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
function deferTextDecode(matchingIdsSql: string, direction: 'ASC' | 'DESC'): string {
  return `
    SELECT m."id" AS id, m."chatId" AS chatId, m."role" AS role,
           m."participantId" AS participantId,
           s."ca" AS createdAt, qt_text(m."content") AS content
      FROM (${matchingIdsSql}) s
      JOIN "chat_messages" m ON m."id" = s."mid"
     ORDER BY s."ca" ${direction}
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
function buildFtsSearchSql(chatIdList: string, filterSql: string, direction: 'ASC' | 'DESC'): string {
  return deferTextDecode(`
      SELECT x."messageId" AS mid, mm."createdAt" AS ca
        FROM "chat_messages_fts" f
        JOIN "chat_messages_fts_map" x ON x."ftsId" = f.rowid
        JOIN "chat_messages" mm        ON mm."id" = x."messageId"
       WHERE "chat_messages_fts" MATCH ?
         AND ${chatMessageFtsEligibilitySql('mm')}
         AND mm."chatId" IN ${chatIdList}${filterSql}
       ORDER BY mm."createdAt" ${direction}
       LIMIT ?
  `, direction);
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
function buildLikeSearchSql(
  chatIdList: string,
  filterSql: string,
  direction: 'ASC' | 'DESC',
  patternCount = 1
): string {
  // Several patterns are ANDed: a message must hold every one (#637).
  const likes = Array.from({ length: patternCount }, () => `qt_text(mm."content") LIKE ? ESCAPE '\\'`).join(' AND ');
  return deferTextDecode(`
      SELECT mm."id" AS mid, mm."createdAt" AS ca
        FROM "chat_messages" mm
       WHERE ${chatMessageFtsEligibilitySql('mm')}
         AND mm."chatId" IN ${chatIdList}${filterSql}
         AND ${likes}
       ORDER BY mm."createdAt" ${direction}
       LIMIT ?
  `, direction);
}

/**
 * Scripts written without spaces. The index takes a whole run of their letters
 * for one word, so a phrase that begins inside a run is not found in it.
 */
const UNSPACED_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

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
   * Every chat global search lists, holding only what the search needs: a chat
   * row's stored prompts, scene and state are neither read nor decoded. The
   * caller matches the titles, because SQLite folds only the letters A to Z.
   * A row that does not validate is left out with a warning.
   *
   * @throws whatever the underlying query threw
   */
  async listForGlobalSearch(): Promise<GlobalSearchChat[]> {
    return safeQuery(async () => {
      await this.ctx.getCollection();
      const { rows: chats } = selectSoundRows<ChatMetadata, (typeof GLOBAL_SEARCH_CHAT_COLUMNS)[number]>(
        chatsTable,
        requireMainDb('Global search'),
        GLOBAL_SEARCH_CHAT_COLUMNS,
        { chatType: { $nin: CHAT_TYPES_OUTSIDE_GLOBAL_SEARCH } },
      );
      logger.debug('Listed chats for global search', { found: chats.length });
      return chats;
    }, 'Failed to list chats for global search', {});
  }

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

      for (const [i, msg] of messages.entries()) {
        if (i > 0 && i % MESSAGES_PER_TURN === 0) await yieldToEventLoop();
        if (planMessageReplacement(msg, matcher, classes)) count++;
      }
      return count;
    }, 'Failed to count messages with text', { chatId }, 0);
  }

  /**
   * Scan compressed message text across `chatIds` for those holding a message
   * that meets `condition` (SQL over the alias `mm`), 20 chats at a time,
   * giving the event loop its turns between statements.
   */
  private async scanChatIdsByMessageSql(
    chatIds: readonly string[],
    condition: string,
    params: readonly unknown[]
  ): Promise<string[]> {
    const found = new Set<string>();
    await forEachRow(chunkArray(chatIds, CHATS_PER_TEXT_SCAN), async (group) => {
      const scope = sqlInList(group);
      const rows = await rawQuery<Array<{ chatId: string }>>(
        `SELECT DISTINCT mm."chatId" AS chatId
           FROM "chat_messages" mm
          WHERE mm."chatId" IN ${scope.sql}
            AND (${condition})`,
        [...scope.params, ...params]
      );
      for (const row of rows) found.add(row.chatId);
    });
    return [...found];
  }

  /**
   * A person's search for which of `chatIds` hold `text` in what was said
   * (such as a character's Conversations tab). Distinct from
   * {@link findChatIdsWithMessageText}, which serves Search & Replace and must
   * scan substrings and staff lines: this method asks the FTS5 message index by
   * whole words (with the last word as a prefix), over spoken messages only (no
   * staff post, announcement, tool result or system note), and reads message
   * text only for what the index cannot serve (single letters, punctuation
   * alone, or any term containing a letter of a script written without spaces),
   * 20 chats at a time.
   *
   * Throws on a failed read: a search that could not be read must never look
   * like "no conversations found".
   */
  async findChatIdsMatching(text: string, chatIds: readonly string[]): Promise<string[]> {
    if (chatIds.length === 0 || text.trim().length === 0) {
      return [];
    }
    if (text.length > MAX_SEARCH_QUERY_LENGTH) {
      logger.warn('Chat message search text exceeds maximum length', {
        queryLength: text.length,
        maxLength: MAX_SEARCH_QUERY_LENGTH,
      });
      return [];
    }
    const plan = buildFtsMatchExpression(text);
    return safeQuery(async () => {
      if (plan.kind === 'fts' && !UNSPACED_SCRIPT.test(text)) {
        const scope = sqlInList(chatIds);
        const rows = await rawQuery<Array<{ chatId: string }>>(
          `SELECT DISTINCT mm."chatId" AS chatId
             FROM "chat_messages_fts" f
             JOIN "chat_messages_fts_map" x ON x."ftsId" = f.rowid
             JOIN "chat_messages" mm        ON mm."id" = x."messageId"
            WHERE "chat_messages_fts" MATCH ?
              AND ${chatMessageFtsEligibilitySql('mm')}
              AND mm."chatId" IN ${scope.sql}`,
          [plan.match, ...scope.params]
        );
        const found = rows.map((row) => row.chatId);
        logger.debug('Matched chats by message text', {
          chatsAsked: chatIds.length,
          found: found.length,
          via: 'index',
        });
        return found;
      }

      const pattern = plan.kind === 'fallback' ? plan.likePattern : `%${escapeLikeLiteral(text)}%`;
      const found = await this.scanChatIdsByMessageSql(
        chatIds,
        `${chatMessageFtsEligibilitySql('mm')} AND qt_text(mm."content") LIKE ? ESCAPE '\\'`,
        [pattern]
      );
      logger.debug('Matched chats by message text', {
        chatsAsked: chatIds.length,
        found: found.length,
        via: 'messages',
      });
      return found;
    }, 'Failed to find chats matching message text', { chatsAsked: chatIds.length });
  }

  /**
   * The Search & Replace substring scan: which of `chatIds` hold `likeText` in
   * a USER or ASSISTANT message's `content` or `opaqueContent` (staff posts
   * included), scanned 20 chats at a time. Distinct from
   * {@link findChatIdsMatching}, which serves a person's search through the
   * whole-word index over spoken lines only: a replace must find part of a word
   * and both texts of a staff post. The scan folds ASCII letter case only, so
   * hand it a matcher's `prefilterText`, never a raw search term.
   *
   * Throws on a failed read: a failed scan must not look like "no chat holds
   * the term", which would end a replace having silently skipped every message.
   */
  async findChatIdsWithMessageText(
    likeText: string,
    chatIds: readonly string[]
  ): Promise<string[]> {
    return safeQuery(async () => {
      if (chatIds.length === 0) {
        logger.debug('Found chats holding message text', { chatsAsked: 0, found: 0 });
        return [];
      }
      const pattern = `%${escapeLikeLiteral(likeText)}%`;
      const found = await this.scanChatIdsByMessageSql(
        chatIds,
        `mm."type" = 'message'
            AND mm."role" IN ('USER','ASSISTANT')
            AND (qt_text(mm."content") LIKE ? ESCAPE '\\'
                 OR qt_text(mm."opaqueContent") LIKE ? ESCAPE '\\')`,
        [pattern, pattern]
      );
      logger.debug('Found chats holding message text', {
        chatsAsked: chatIds.length,
        found: found.length,
      });
      return found;
    }, 'Failed to find chats holding message text', { chatsAsked: chatIds.length });
  }

  /**
   * The messages of these chats that may hold `phrase`, by the message index:
   * the candidates for a caller that then looks at the text itself. The index
   * folds accents and does not see punctuation, so it finds more than the
   * phrase. It holds what was said, not what Quilltap's staff posted and not an
   * inserted announcement, and a phrase has to begin where a word does.
   *
   * No text is read. `null` when the index cannot serve the phrase (no word of
   * two letters, or a script written without spaces), which is not "none".
   *
   * @throws whatever the underlying query threw
   */
  async findMessageIdsByPhrase(chatIds: readonly string[], phrase: string): Promise<string[] | null> {
    const plan = buildFtsMatchExpression(phrase);
    if (plan.kind === 'fallback' || UNSPACED_SCRIPT.test(phrase)) {
      logger.debug('The message index cannot serve this phrase', { tokens: plan.tokens.length });
      return null;
    }
    if (chatIds.length === 0) return [];
    return safeQuery(async () => {
      const scope = sqlInList(chatIds);
      const rows = await rawQuery<Array<{ id: string }>>(
        `SELECT mm."id" AS id
           FROM "chat_messages_fts" f
           JOIN "chat_messages_fts_map" x ON x."ftsId" = f.rowid
           JOIN "chat_messages" mm        ON mm."id" = x."messageId"
          WHERE "chat_messages_fts" MATCH ? AND mm."chatId" IN ${scope.sql}`,
        [plan.match, ...scope.params],
      );
      logger.debug('Found messages by phrase', { chatCount: chatIds.length, messages: rows.length });
      return rows.map((row) => row.id);
    }, 'Failed to find messages by phrase', { chatCount: chatIds.length });
  }

  /**
   * Search messages globally across multiple chats
   * @param chatIds Array of chat IDs to search within
   * @param searchText Text to search for (case-insensitive)
   * @param limit Maximum number of results to return (default 100)
   * @param filters A time window and a set of seats, applied in the query
   *   before the limit (#596), and which end of the matches to keep (#638)
   * @returns Array of matching messages with their metadata
   */
  async searchMessagesGlobal(
    chatIds: string[],
    searchText: string,
    limit = 100,
    filters: GlobalMessageSearchFilters = {}
  ): Promise<GlobalMessageSearchHit[]> {
    if (searchText.length > MAX_SEARCH_QUERY_LENGTH) {
      logger.warn('Global search text exceeds maximum length', {
        queryLength: searchText.length,
        maxLength: MAX_SEARCH_QUERY_LENGTH,
      });
      return [];
    }
    const plan = buildFtsMatchExpression(searchText);
    return this.runGlobalSearch(chatIds, limit, filters, {
      match: plan.kind === 'fts' ? plan.match : null,
      likePatterns: [plan.kind === 'fallback' ? plan.likePattern : `%${escapeLikeLiteral(searchText)}%`],
      describe: { path: plan.kind, tokens: plan.tokens.length, ...(plan.kind === 'fallback' ? { reason: plan.reason } : {}) },
    });
  }

  /**
   * Search messages globally for those holding every one of `terms`, in any
   * order (#637). The test is in the query, so `limit` counts only messages
   * that hold every term: the old way (search the longest term, keep the
   * hits that hold the rest) read only that term's newest `limit` hits and
   * missed older messages that held them all.
   *
   * Each term matches as the message index matches a query (a phrase, the
   * last word as a prefix); the index ANDs them. When any term is one the
   * index cannot serve (no word of two letters), every term is matched as a
   * substring of the stored text instead, ANDed.
   *
   * @param terms the words or quoted phrases; fewer than one finds nothing
   */
  async searchMessagesGlobalEveryWord(
    chatIds: string[],
    terms: readonly string[],
    limit = 100,
    filters: GlobalMessageSearchFilters = {}
  ): Promise<GlobalMessageSearchHit[]> {
    const usable = terms.filter(t => t.trim().length > 0);
    if (usable.length === 0) return [];
    if (usable.join(' ').length > MAX_SEARCH_QUERY_LENGTH) {
      logger.warn('Global every-word search exceeds maximum length', { termCount: usable.length });
      return [];
    }
    const plans = usable.map(term => buildFtsMatchExpression(term));
    const allIndexed = plans.every(p => p.kind === 'fts');
    return this.runGlobalSearch(chatIds, limit, filters, {
      match: allIndexed ? plans.map(p => (p.kind === 'fts' ? p.match : '')).join(' AND ') : null,
      likePatterns: usable.map(term => `%${escapeLikeLiteral(term)}%`),
      describe: { path: allIndexed ? 'fts-every-word' : 'like-every-word', terms: usable.length },
    });
  }

  /**
   * The shared body of the global searches: the index when `match` is set
   * (falling back to the scan if the index query fails), else the scan with
   * every one of `likePatterns` ANDed. Filters and the limit apply in the query.
   */
  private async runGlobalSearch(
    chatIds: string[],
    limit: number,
    filters: GlobalMessageSearchFilters,
    query: { match: string | null; likePatterns: string[]; describe: Record<string, unknown> }
  ): Promise<GlobalMessageSearchHit[]> {
    return safeQuery(async () => {
      if (chatIds.length === 0) {
        return [];
      }

      if (filters.participantIds && filters.participantIds.length === 0) {
        logger.debug('Global message search given no seats to match; nothing to search');
        return [];
      }

      const chatIdList = sqlInList(chatIds);
      const filter = buildFilterSql(filters);
      const direction = sortDirection(filters.order);
      logger.debug('Global message search plan', {
        ...query.describe,
        chatCount: chatIds.length,
        windowed: !!filters.window,
        seatCount: filters.participantIds?.length,
        order: filters.order ?? 'newest',
      });

      let rows: GlobalSearchRow[] | null = null;

      if (query.match !== null) {
        try {
          rows = await rawQuery<GlobalSearchRow[]>(buildFtsSearchSql(chatIdList.sql, filter.sql, direction), [
            query.match,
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
        rows = await rawQuery<GlobalSearchRow[]>(
          buildLikeSearchSql(chatIdList.sql, filter.sql, direction, query.likePatterns.length),
          [...chatIdList.params, ...filter.params, ...query.likePatterns, limit]
        );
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
   * The event loop gets a turn every {@link MESSAGES_PER_TURN} messages, so
   * another request can edit or delete a message while this runs. Each row is
   * therefore read again and re-planned immediately before it is written: an
   * edit made meanwhile keeps its words, with the term replaced in them. (The
   * first read of the chat is still one synchronous query and parse.)
   *
   * @param chatId The chat ID
   * @param searchText Text to find
   * @param replaceText Text to replace with
   * @returns Per class, the messages updated and the occurrences replaced
   * @throws PartialMessageReplaceError when it fails after rows were written:
   *   it carries their counts, so the caller can still render and count them.
   *   A failure before the first write is thrown as it is.
   */
  async replaceInMessages(
    chatId: string,
    searchText: string,
    replaceText: string,
    options: MessageReplaceOptions = {}
  ): Promise<MessageReplaceCounts> {
    return safeWrite(async () => {
      const matcher = createTextMatcher(searchText, replaceText, options.match ?? EXACT_MATCH);
      const classes = options.classes ?? MESSAGE_REPLACE_CLASSES;
      // Strict: messages that cannot be read are not messages without the text.
      const messages = await withStrictRepositoryFailures(() => this.messagesOps.getMessages(chatId));
      const counts = emptyMessageReplaceCounts();
      let updatedCount = 0;
      let skippedCount = 0;

      // Every rewrite is checked before any is written: a row that would not
      // validate fails the chat whole, rather than leaving it half rewritten
      // with no archive render.
      const plannedIds: string[] = [];
      for (const [i, msg] of messages.entries()) {
        if (i > 0 && i % MESSAGES_PER_TURN === 0) await yieldToEventLoop();
        const plan = planMessageReplacement(msg, matcher, classes);
        if (!plan) continue;
        ChatEventSchema.parse({ ...msg, ...plan.patch });
        plannedIds.push(plan.messageId);
      }

      const messagesCollection = await this.ctx.getMessagesCollection();
      let failure: { error: unknown } | null = null;
      try {
        for (const [i, messageId] of plannedIds.entries()) {
          if (i > 0 && i % MESSAGES_PER_TURN === 0) await yieldToEventLoop();
          // Nothing may yield between this read and the write below it. The
          // old text cannot be the write's filter instead: the text columns
          // are compressed, and a filter does not read through the codec.
          const plan = this.planStoredRow(
            chatId,
            messageId,
            await messagesCollection.findOne({ id: messageId, chatId } as QueryFilter),
            (row) => planMessageReplacement(row, matcher, classes)
          );
          if (!plan) {
            skippedCount++;
            continue;
          }
          const written = await messagesCollection.updateOne(
            { id: messageId, chatId } as QueryFilter,
            { $set: plan.patch }
          );
          if (written.matchedCount === 0) {
            skippedCount++;
            continue;
          }
          counts[plan.class].messages++;
          counts[plan.class].occurrences += plan.occurrences;
          updatedCount++;
        }
      } catch (error) {
        failure = { error };
      }

      if (updatedCount > 0) {
        // Note: We intentionally don't update chat.updatedAt here since message edits
        // are not considered "new messages" for sorting purposes

        // But it IS a transcript change, and this is the one message-writing path
        // that doesn't go through the add/update/delete funnel. Without this, an
        // open Salon tab would go on being told "unchanged" while every line it
        // is displaying had its text rewritten underneath it. A write that fails
        // partway has still changed the rows before it, so it announces too.
        try {
          await this.messagesOps.announceTranscriptChange(chatId);
        } catch (error) {
          logger.warn('Could not announce the messages whose text was replaced', {
            chatId,
            updatedCount,
            error: getErrorMessage(error),
          });
          // The write's own error is the one to report when both failed.
          failure ??= { error };
        }
      }

      if (failure) {
        if (updatedCount === 0) throw failure.error;
        logger.debug('Replacing text failed after some messages were written', {
          chatId,
          updatedCount,
          planned: plannedIds.length,
        });
        throw new PartialMessageReplaceError(failure.error, counts);
      }

      if (skippedCount > 0) {
        logger.debug('Left messages alone that changed while text was being replaced', { chatId, skippedCount });
      }
      if (updatedCount === 0) {
        return counts;
      }

      logger.info('Replaced text in messages', { chatId, updatedCount, counts });
      return counts;
    }, 'Failed to replace text in messages', { chatId });
  }

  /**
   * The rewrite of one message as it is stored now, or null when there is
   * nothing to write any more: it was deleted or edited since the chat was
   * read, or what is stored would not validate.
   */
  private planStoredRow(
    chatId: string,
    messageId: string,
    stored: unknown,
    planRow: (row: ChatEvent) => MessageReplacement | null
  ): MessageReplacement | null {
    if (!stored) return null;
    const row = ChatEventSchema.safeParse(stored);
    if (row.success) {
      const plan = planRow(row.data);
      if (!plan || ChatEventSchema.safeParse({ ...row.data, ...plan.patch }).success) return plan;
    }
    logger.warn('Skipping a message that no longer validates while replacing text', { chatId, messageId });
    return null;
  }
}
