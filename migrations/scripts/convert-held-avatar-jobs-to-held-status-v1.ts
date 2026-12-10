/**
 * Migration: Give Held Avatar Refreshes the HELD Status (#598)
 *
 * An automatic avatar refresh waits for its chat's next turn. Until 4.17 that
 * wait was stored as a `PENDING` job whose `scheduledAt` was the far-future
 * sentinel `9999-12-31T23:59:59.999Z`, with `payload.awaitingTurn` true, so
 * every reader of the queue had to know the trick. The hold is now a status of
 * its own, `HELD`, which the claimer never takes. This pass converts the rows
 * already stored in the old shape: `status` becomes `HELD` and `scheduledAt`
 * becomes the row's `createdAt` (an ordinary time). `payload` is left as it
 * is; the handler still reads `awaitingTurn` when the job is released.
 *
 * One transaction over the matching rows, with `reportProgress` per row.
 * Idempotent: once no row has the old shape, `shouldRun` answers false.
 *
 * Migration ID: convert-held-avatar-jobs-to-held-status-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import { isSQLiteBackend, getSQLiteDatabase, sqliteTableExists } from '../lib/database-utils';

const MIGRATION_ID = 'convert-held-avatar-jobs-to-held-status-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

/**
 * A row held the old way: PENDING, scheduled at or past the retired sentinel,
 * with `awaitingTurn` true in its payload. A payload that is not valid JSON
 * is never a held job, and must not make the query throw.
 */
const WHERE_OLD_HELD_SHAPE = `"status" = 'PENDING'
  AND "scheduledAt" >= '9999-12-31'
  AND (CASE WHEN json_valid("payload") THEN json_extract("payload", '$.awaitingTurn') END) = 1`;

export const convertHeldAvatarJobsToHeldStatusMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Give avatar refreshes held for the next turn the HELD status instead of a year-9999 scheduledAt',
  introducedInVersion: '4.17.0',
  dependsOn: ['sqlite-initial-schema-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists('background_jobs')) return false;
    const found = getSQLiteDatabase()
      .prepare(`SELECT 1 FROM "background_jobs" WHERE ${WHERE_OLD_HELD_SHAPE} LIMIT 1`)
      .get();
    logger.debug('Checked for jobs held the old way', { context: LOG_CONTEXT, found: !!found });
    return !!found;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();

    try {
      const db = getSQLiteDatabase();
      const now = new Date().toISOString();
      const converted = db.transaction((): number => {
        const rows = db
          .prepare(`SELECT "id" FROM "background_jobs" WHERE ${WHERE_OLD_HELD_SHAPE} ORDER BY "createdAt"`)
          .all() as Array<{ id: string }>;
        logger.debug('Read the jobs held the old way', { context: LOG_CONTEXT, count: rows.length });

        // The WHERE is repeated on the update, so a row is only ever changed
        // from the old shape.
        const update = db.prepare(
          `UPDATE "background_jobs"
              SET "status" = 'HELD', "scheduledAt" = "createdAt", "updatedAt" = ?
            WHERE "id" = ? AND ${WHERE_OLD_HELD_SHAPE}`,
        );
        let changed = 0;
        for (let i = 0; i < rows.length; i++) {
          changed += update.run(now, rows[i].id).changes;
          reportProgress(i + 1, rows.length, 'held jobs');
        }
        return changed;
      })();

      const durationMs = Date.now() - startTime;
      logger.info('Converted the held avatar refreshes to the HELD status', {
        context: LOG_CONTEXT,
        converted,
        durationMs,
      });

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: converted,
        message: `Converted ${converted} held job(s) to the HELD status`,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to convert the held avatar refreshes', { context: LOG_CONTEXT, error: errorMessage });

      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'Failed to convert the held avatar refreshes to the HELD status',
        error: errorMessage,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
