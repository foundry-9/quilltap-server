/**
 * Migration: Drop a wardrobe_items table that came back after its drop
 *
 * `drop-wardrobe-items-table-v1` (4.7) drops `wardrobe_items`. Releases 4.7
 * through 4.9 still carried a vestigial wardrobe-items repository, and its
 * lazy table ensure (`ensureCollection`) re-created the table, empty, with
 * the generated `idx_wardrobe_items_createdAt` index, the next time anything
 * touched it. The repository went in 4.10, but the drop was already in the
 * ledger, so it never ran again and the empty table stayed (#766).
 *
 * The table also stalls `remove-wardrobe-items-snapshot-v1`, which waits
 * until `wardrobe_items` is gone; it runs after this one.
 *
 * This waits for the original drop to be recorded (while it waits on its own
 * interlock, the table is the real one and is not touched here). Then it
 * drops the table when it is empty. A table that holds rows is left alone:
 * nothing has written to it since 4.7, so rows there are not this bug, and
 * no data is thrown away to tidy up.
 *
 * Migration ID: drop-resurrected-wardrobe-items-table-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { isSQLiteBackend, getSQLiteDatabase, sqliteTableExists } from '../lib/database-utils';
import { isMigrationRecordedIn } from '../lib/ledger-read';

const MIGRATION_ID = 'drop-resurrected-wardrobe-items-table-v1';
const ORIGINAL_DROP_ID = 'drop-wardrobe-items-table-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

function result(
  startTime: number,
  fields: Pick<MigrationResult, 'success' | 'itemsAffected' | 'message'> & { error?: string },
): MigrationResult {
  return {
    id: MIGRATION_ID,
    ...fields,
    durationMs: Date.now() - startTime,
    timestamp: new Date().toISOString(),
  };
}

export const dropResurrectedWardrobeItemsTableMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Drop an empty wardrobe_items table that a lazy table ensure re-created after it was dropped',
  introducedInVersion: '4.20.0',
  dependsOn: [ORIGINAL_DROP_ID],
  // A false while the original drop is unrecorded is "not yet": that drop
  // waits on start-up tasks. The runner keeps asking.
  skipMeansNotYet: true,
  // A failed drop waits for the next start rather than stopping this one.
  resumable: true,

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    const recorded = isMigrationRecordedIn(getSQLiteDatabase(), ORIGINAL_DROP_ID);
    logger.debug('Checking for a wardrobe_items table that came back after its drop', {
      context: LOG_CONTEXT,
      originalDropRecorded: recorded,
    });
    return recorded;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    try {
      if (!sqliteTableExists('wardrobe_items')) {
        logger.debug('wardrobe_items is absent; nothing to drop', { context: LOG_CONTEXT });
        return result(startTime, { success: true, itemsAffected: 0, message: 'wardrobe_items table absent' });
      }

      const db = getSQLiteDatabase();
      const dropped = db.transaction((): { dropped: boolean; rows: number } => {
        const { n } = db.prepare(`SELECT COUNT(*) AS n FROM "wardrobe_items"`).get() as { n: number };
        if (n > 0) return { dropped: false, rows: n };
        // Dropping the table drops its autoindex and every index on it.
        db.exec(`DROP TABLE "wardrobe_items"`);
        return { dropped: true, rows: 0 };
      })();

      if (!dropped.dropped) {
        logger.warn('wardrobe_items came back holding rows; leaving it alone', {
          context: LOG_CONTEXT,
          rows: dropped.rows,
        });
        return result(startTime, {
          success: true,
          itemsAffected: 0,
          message: `Left wardrobe_items in place: it holds ${dropped.rows} row(s)`,
        });
      }

      logger.info('Dropped the empty wardrobe_items table that came back after its drop', {
        context: LOG_CONTEXT,
      });
      return result(startTime, {
        success: true,
        itemsAffected: 1,
        message: 'Dropped the empty wardrobe_items table',
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to drop the re-created wardrobe_items table', { context: LOG_CONTEXT, error: errorMessage });
      return result(startTime, {
        success: false,
        itemsAffected: 0,
        message: 'Failed to drop the re-created wardrobe_items table',
        error: errorMessage,
      });
    }
  },
};
