/**
 * Migration: Record which seat wrote a conversation annotation
 *
 * `conversation_annotations` named a note's writer only by `characterName`, and
 * its unique key was (`chatId`, `messageIndex`, `characterName`). Two seats
 * going by one name could not each have a note on a message, and a rename could
 * hand a note to another seat (#1017). This adds a nullable `participantId` and
 * replaces the key:
 *
 *   1. add the column;
 *   2. fill it in where the writer is certain (`migrations/lib/annotation-seats.ts`);
 *      every other note keeps NULL, and goes by its name as before;
 *   3. rebuild the table without the old key, since SQLite cannot drop a UNIQUE
 *      from a table in place, with two unique indexes in its stead: one note per
 *      seat and message, and, among notes with no seat, one per name and message.
 *
 * There is no foreign key to a seat (seats are JSON in `chats.participants`),
 * and nothing removes a note when its seat leaves. The rebuild is last, so a run
 * that stops before it is taken up again at the next start.
 *
 * Migration ID: add-annotation-participant-id-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import { addColumnIfMissing, getSQLiteDatabase, isSQLiteBackend, sqliteTableExists } from '../lib/database-utils';
import { indexStatement, judgeTable, rebuildTable, type FrozenTable } from '../lib/table-rebuild';
import { soleWriterSeats, type AnnotationToSeat } from '../lib/annotation-seats';
import { seatAnnotations } from '../lib/row-repairs/annotation-seats';

const MIGRATION_ID = 'add-annotation-participant-id-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;
const TABLE = 'conversation_annotations';
/** Made only by the rebuild, so its absence is what is left to do. */
const SEAT_INDEX = 'idx_conversation_annotations_seat';

/** Frozen: the table and its indexes as the 5.0.3 schema snapshot holds them. */
export const FROZEN_ANNOTATIONS_TABLE: FrozenTable = {
  table: TABLE,
  createTable:
    `CREATE TABLE "${TABLE}" (\n` +
    '  "id" TEXT PRIMARY KEY,\n' +
    '  "chatId" TEXT NOT NULL,\n' +
    '  "messageIndex" INTEGER NOT NULL,\n' +
    '  "sourceMessageId" TEXT,\n' +
    '  "participantId" TEXT,\n' +
    '  "characterName" TEXT NOT NULL,\n' +
    '  "content" TEXT NOT NULL,\n' +
    '  "createdAt" TEXT NOT NULL,\n' +
    '  "updatedAt" TEXT NOT NULL,\n' +
    '  FOREIGN KEY ("chatId") REFERENCES "chats"("id") ON DELETE CASCADE\n' +
    ')',
  indexes: [
    `CREATE INDEX "idx_conversation_annotations_chatId" ON "${TABLE}"("chatId")`,
    `CREATE INDEX "idx_conversation_annotations_createdAt" ON "${TABLE}" ("createdAt" DESC)`,
    `CREATE UNIQUE INDEX "${SEAT_INDEX}" ON "${TABLE}" ("chatId", "messageIndex", "participantId") WHERE "participantId" IS NOT NULL`,
    `CREATE UNIQUE INDEX "idx_conversation_annotations_unseated_name" ON "${TABLE}" ("chatId", "messageIndex", "characterName") WHERE "participantId" IS NULL`,
  ],
};

function parseSeats(participants: string | null): unknown {
  try {
    return JSON.parse(participants ?? '[]');
  } catch {
    return [];
  }
}

/** Fill in the seat of each note whose writer is certain. Answers how many. */
function fillInSeats(): { notes: number; seated: number } {
  const db = getSQLiteDatabase();
  if (!sqliteTableExists('chats')) return { notes: 0, seated: 0 };
  const chats = db
    .prepare(`SELECT "id", "participants" FROM "chats" WHERE "id" IN (SELECT "chatId" FROM "${TABLE}")`)
    .all() as Array<{ id: string; participants: string | null }>;
  const notesOf = db.prepare(
    `SELECT "id", "chatId", "messageIndex", "characterName", "participantId", "createdAt" FROM "${TABLE}" WHERE "chatId" = ?`,
  );
  // `updatedAt` stays: the note itself has not changed.
  const seat = db.prepare(`UPDATE "${TABLE}" SET "participantId" = ? WHERE "id" = ?`);
  let notes = 0;
  let seated = 0;
  chats.forEach((chat, index) => {
    const rows = notesOf.all(chat.id) as AnnotationToSeat[];
    const seats = soleWriterSeats(rows, new Map([[chat.id, parseSeats(chat.participants)]]));
    db.transaction(() => {
      for (const [noteId, seatId] of seats) seat.run(seatId, noteId);
    })();
    notes += rows.length;
    seated += seats.size;
    reportProgress(index + 1, chats.length, 'chats');
  });
  return { notes, seated };
}

export const addAnnotationParticipantIdMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Record the seat that wrote each conversation annotation, and key annotations by it',
  introducedInVersion: '5.0.3',
  carriedRows: { repair: seatAnnotations },
  dependsOn: ['sqlite-initial-schema-v1', 'create-conversation-tables-v1'],
  // Safe as resumable: each step can be repeated, and the last is one transaction.
  resumable: true,

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend() || !sqliteTableExists(TABLE)) return false;
    const pending = indexStatement(getSQLiteDatabase(), SEAT_INDEX) === null;
    logger.debug('Checking whether annotations are keyed by seat', { context: LOG_CONTEXT, pending });
    return pending;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    const finish = (fields: Pick<MigrationResult, 'success' | 'itemsAffected' | 'message' | 'error'>): MigrationResult => ({
      id: MIGRATION_ID,
      ...fields,
      durationMs: Date.now() - startTime,
      timestamp: new Date().toISOString(),
    });
    try {
      const db = getSQLiteDatabase();
      addColumnIfMissing(TABLE, 'participantId', 'TEXT');
      const { notes, seated } = fillInSeats();
      logger.debug('Filled in the seats of annotations whose writer is certain', { context: LOG_CONTEXT, notes, seated });

      const judgement = judgeTable(db, FROZEN_ANNOTATIONS_TABLE);
      if (judgement.verdict === 'other-columns') {
        throw new Error(`${TABLE} has columns this version does not know (${judgement.extra.join(', ') || 'none'}) or lacks some it needs (${judgement.missing.join(', ') || 'none'})`);
      }
      const outcome = rebuildTable(db, FROZEN_ANNOTATIONS_TABLE, MIGRATION_ID);
      if (outcome.outcome !== 'rebuilt') throw new Error(`${TABLE} could not be rebuilt: ${outcome.reason}`);

      logger.info('Annotations are keyed by the seat that wrote them', {
        context: LOG_CONTEXT,
        rows: outcome.rows,
        seated,
        rowsWithoutChat: outcome.orphanRows,
      });
      return finish({
        success: true,
        itemsAffected: outcome.rows,
        message: `Keyed ${outcome.rows} annotations by seat; the writer's seat was certain for ${seated}`,
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to key annotations by seat', { context: LOG_CONTEXT, error: errorMessage });
      return finish({
        success: false,
        itemsAffected: 0,
        message: `Failed to key annotations by seat: ${errorMessage}`,
        error: errorMessage,
      });
    }
  },
};
