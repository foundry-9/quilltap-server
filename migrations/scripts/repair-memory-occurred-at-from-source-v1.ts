/**
 * Migration: re-derive memory event time from the source message where the
 * 4.9 backfill fell back to the write time.
 *
 * `add-episodic-memory-fields-v1` gave every existing memory an `occurredAt`:
 * its source message's `createdAt` when that message still existed, else the
 * memory's own `createdAt`. Its first pass took the rows in batches of "the
 * first 2,000 still NULL", and a memory whose source message is gone stays
 * NULL; once 2,000 such memories filled the window the pass stopped, and the
 * fallback stamped every remaining memory with its write time, although its
 * source message was there (#739). That is the wrong date wherever a memory
 * was extracted, or re-extracted, well after the message it came from.
 *
 * The backfill is fixed for databases that have yet to run it. This pass
 * repairs the ones that already did: a memory whose `occurredAt` is exactly
 * its `createdAt` (what the fallback wrote; an event time current code
 * resolves is the turn's instant or a day's start, never the write time) and
 * whose source message still exists takes that message's `createdAt`.
 *
 * It runs once and is recorded, whatever it finds. Stored vectors are left
 * alone: these are rows embedded before anchors existed, and a legacy vector
 * carries no anchor line to disagree with the corrected date.
 *
 * Migration ID: repair-memory-occurred-at-from-source-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  sqliteColumnExists,
} from '../lib/database-utils';
import { redateMemoriesFromSource } from '../lib/row-repairs/memory-dates';

const MIGRATION_ID = 'repair-memory-occurred-at-from-source-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;
const BATCH_SIZE = 2000;

/** A memory the 4.9 fallback stamped although its source message exists, at a different time. */
const MISDATED =
  `mm.occurredAt = mm.createdAt
   AND mm.sourceMessageId IS NOT NULL
   AND EXISTS (
     SELECT 1 FROM chat_messages m
      WHERE m.id = mm.sourceMessageId
        AND m.createdAt IS NOT NULL
        AND m.createdAt != mm.createdAt
   )`;

export const repairMemoryOccurredAtFromSourceMigration: Migration = {
  id: MIGRATION_ID,
  description:
    'Re-derive memories.occurredAt from the source message where the 4.9 backfill fell back to the memory\'s write time',
  introducedInVersion: '4.20.0',
  carriedRows: { repair: redateMemoriesFromSource },
  dependsOn: ['add-episodic-memory-fields-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists('memories') || !sqliteTableExists('chat_messages')) return false;
    return (
      sqliteColumnExists('memories', 'occurredAt') &&
      sqliteColumnExists('memories', 'sourceMessageId') &&
      sqliteColumnExists('memories', 'createdAt')
    );
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    let itemsAffected = 0;

    try {
      const db = getSQLiteDatabase();
      const total = (
        db.prepare(`SELECT COUNT(*) AS n FROM memories mm WHERE ${MISDATED}`).get() as { n: number }
      ).n;
      logger.info('Re-dating memories the 4.9 backfill stamped with their write time', {
        context: LOG_CONTEXT,
        memories: total,
      });

      // Keyset-paginated by rowid: a repaired row no longer matches, but the
      // cursor moves on regardless, so the loop ends even if a row could not
      // be changed.
      const nextBatch = db.prepare(
        `SELECT mm.rowid AS rid FROM memories mm
          WHERE mm.rowid > ? AND ${MISDATED}
          ORDER BY mm.rowid LIMIT ${BATCH_SIZE}`,
      );
      const repair = db.prepare(
        `UPDATE memories
            SET occurredAt = (SELECT m.createdAt FROM chat_messages m WHERE m.id = memories.sourceMessageId)
          WHERE rowid = ?`,
      );
      const repairBatch = db.transaction((rowids: number[]) => {
        let changed = 0;
        for (const rid of rowids) changed += repair.run(rid).changes;
        return changed;
      });

      let cursor = -1;
      for (;;) {
        const rows = nextBatch.all(cursor) as Array<{ rid: number }>;
        if (rows.length === 0) break;
        cursor = rows[rows.length - 1].rid;
        itemsAffected += repairBatch(rows.map((r) => r.rid));
        reportProgress(Math.min(itemsAffected, total), total, 'memories');
      }

      logger.info('Re-dated memories from their source messages', {
        context: LOG_CONTEXT,
        repaired: itemsAffected,
      });

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected,
        message:
          itemsAffected > 0
            ? `Re-dated ${itemsAffected} memor${itemsAffected === 1 ? 'y' : 'ies'} from the source message`
            : 'No memory was dated by its write time while its source message exists',
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Re-dating memories from their source messages failed', {
        context: LOG_CONTEXT,
        error: errorMessage,
      });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected,
        message: `Re-dating memories failed: ${errorMessage}`,
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
