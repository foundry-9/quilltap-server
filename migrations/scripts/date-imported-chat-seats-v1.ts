/**
 * Migration: chats imported before 5.1 get the dates of their own lines.
 *
 * A SillyTavern import dated its seats at the moment of the import, so no
 * character could read the conversation that came in, and every import wrote
 * its own clock into `lastMessageAt`. Imports are right since 5.1; this mends
 * the chats that are already here. The rule, and how it knows an import, is
 * `migrations/lib/chat-dates.ts`; restores and `.qtap` imports run the same one.
 *
 * It writes `chats.participants` (the `createdAt` of the earliest seats) and
 * `chats.lastMessageAt`, and nothing else. `createdAt` and `updatedAt` of the
 * chat keep the import's clock: what the file said is not recorded anywhere.
 *
 * It reads the chats a page at a time, with one query for the lines of a page,
 * and writes each page in one transaction. A chat that is right is not written,
 * so a run that was cut short is simply made again.
 *
 * Migration ID: date-imported-chat-seats-v1
 */

import type { Migration, MigrationResult } from '../types';
import { yieldToEventLoop } from '@/lib/utils/sleep';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import { ChatDates, type LineToDateBy } from '../lib/chat-dates';
import { dateImportedChatSeats } from '../lib/row-repairs/chat-dates';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  getSQLiteTableColumns,
} from '../lib/database-utils';

const MIGRATION_ID = 'date-imported-chat-seats-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

const CHATS_PER_PAGE = 200;

const CHAT_COLUMNS = ['id', 'participants', 'createdAt', 'lastMessageAt'];
const LINE_COLUMNS = ['chatId', 'type', 'role', 'systemSender', 'systemKind', 'customAnnouncer', 'participantId', 'createdAt'];

interface ChatRow {
  rowid: number;
  id: string;
  participants: unknown;
  createdAt: unknown;
  lastMessageAt: unknown;
  sillyTavernMetadata: unknown;
}

const hasColumns = (table: string, wanted: string[]): boolean => {
  if (!sqliteTableExists(table)) return false;
  const present = new Set(getSQLiteTableColumns(table).map((column) => column.name));
  return wanted.every((name) => present.has(name));
};

/** The stored cast, or null when the column does not hold one. */
function castOf(stored: unknown): unknown {
  if (typeof stored !== 'string') return null;
  try {
    return JSON.parse(stored);
  } catch {
    return null;
  }
}

export const dateImportedChatSeatsMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Date the seats and the last activity of imported chats by their own messages',
  introducedInVersion: '5.1.0',
  carriedRows: { repair: dateImportedChatSeats },
  dependsOn: ['sqlite-initial-schema-v1'],
  // The rows are valid as they are, and shouldRun does not depend on how far a failed pass came.
  resumable: true,

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!hasColumns('chats', [...CHAT_COLUMNS, 'sillyTavernMetadata']) || !hasColumns('chat_messages', LINE_COLUMNS)) return false;
    const pending = getSQLiteDatabase().prepare('SELECT 1 FROM "chats" LIMIT 1').get() !== undefined;
    logger.debug('Checked for chats whose dates can be judged', { context: LOG_CONTEXT, pending });
    return pending;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    const counts = { chats: 0, changed: 0, seatsDated: 0, lastMessageAtMoved: 0, unreadable: 0 };
    const finish = (fields: Pick<MigrationResult, 'success' | 'message' | 'error'>): MigrationResult => ({
      id: MIGRATION_ID,
      itemsAffected: counts.changed,
      ...fields,
      durationMs: Date.now() - startTime,
      timestamp: new Date().toISOString(),
    });

    try {
      const db = getSQLiteDatabase();
      const total = (db.prepare('SELECT COUNT(*) AS n FROM "chats"').get() as { n: number }).n;
      const nextChats = db.prepare(
        `SELECT rowid AS "rowid", ${CHAT_COLUMNS.map((name) => `"${name}"`).join(', ')}, substr("sillyTavernMetadata", 1, 5) AS "sillyTavernMetadata" FROM "chats" WHERE rowid > ? ORDER BY rowid LIMIT ${CHATS_PER_PAGE}`,
      );
      const linesOf = db.prepare(
        `SELECT ${LINE_COLUMNS.map((name) => `"${name}"`).join(', ')} FROM "chat_messages" WHERE "chatId" IN (SELECT value FROM json_each(?))`,
      );
      const setSeats = db.prepare('UPDATE "chats" SET "participants" = ? WHERE "id" = ?');
      const setLastMessageAt = db.prepare('UPDATE "chats" SET "lastMessageAt" = ? WHERE "id" = ?');

      const mendPage = db.transaction((page: ChatRow[]): typeof counts => {
        const mended = { chats: page.length, changed: 0, seatsDated: 0, lastMessageAtMoved: 0, unreadable: 0 };
        const judged = new Map(page.map((chat) => [chat.id, new ChatDates({ ...chat, participants: castOf(chat.participants) })]));
        // Row by row: a page can hold many thousands of lines.
        for (const line of linesOf.iterate(JSON.stringify([...judged.keys()])) as Iterable<LineToDateBy & { chatId: string }>) {
          judged.get(line.chatId)?.read(line);
        }
        for (const [chatId, dates] of judged) {
          const { participants, lastMessageAt, unreadable } = dates.changes();
          if (participants) {
            setSeats.run(JSON.stringify(participants), chatId);
            mended.seatsDated += 1;
          }
          if (lastMessageAt) {
            setLastMessageAt.run(lastMessageAt, chatId);
            mended.lastMessageAtMoved += 1;
          }
          if (participants || lastMessageAt) mended.changed += 1;
          if (unreadable) mended.unreadable += 1;
        }
        return mended;
      });

      for (let after = 0; ;) {
        const page = nextChats.all(after) as ChatRow[];
        if (page.length === 0) break;
        // Counted once the page is stored: a page that fails is rolled back.
        const mended = mendPage(page);
        for (const key of Object.keys(counts) as Array<keyof typeof counts>) counts[key] += mended[key];
        after = page[page.length - 1].rowid;
        logger.debug('Judged the dates of a page of chats', { context: LOG_CONTEXT, ...counts });
        reportProgress(counts.chats, total, 'chats');
        await yieldToEventLoop();
      }

      logger.info('Dated imported chats by their own messages', { context: LOG_CONTEXT, ...counts });
      return finish({
        success: true,
        message: `Looked at ${counts.chats} chats: dated the seats of ${counts.seatsDated} and moved the last activity of ${counts.lastMessageAtMoved}`,
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to date imported chats by their own messages', { context: LOG_CONTEXT, ...counts, error: errorMessage });
      return finish({
        success: false,
        message: `Failed to date imported chats by their own messages: ${errorMessage}`,
        error: errorMessage,
      });
    }
  },
};
