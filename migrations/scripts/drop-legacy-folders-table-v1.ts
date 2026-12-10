/**
 * Migration: Drop the Legacy `folders` Table
 *
 * The `folders` table belonged to the file-tree UI that the Scriptorium
 * replaced. By 4.17 it was written by two find-or-create calls (the files
 * watcher on a directory arriving, and the story-background job for a
 * project's `story-backgrounds/` folder) and read by nothing but export,
 * backup and delete-all. Document-store folders live in `doc_mount_folders`
 * in the mount-index database and are untouched
 * (refactor-4-17-file-identity-and-library §5.12).
 *
 * SQLite drops a table's indexes with it: the three from
 * `sqlite-initial-schema-v1`, the unique `(userId, COALESCE(projectId,''),
 * path)` index from `collapse-duplicate-folders-v1` and the `createdAt` index
 * the repository layer added. No trigger or view names the table, and no
 * other table references `folders.id`. Nothing at start-up creates the table
 * or its indexes again: the initial schema runs once, before this migration,
 * and the collapse migration's `shouldRun` answers false without the table.
 *
 * The rows are not kept: they named only paths, which every file row and
 * every store link still carries.
 *
 * Idempotent: once the table is gone `shouldRun` answers false.
 *
 * Migration ID: drop-legacy-folders-table-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import { isSQLiteBackend, getSQLiteDatabase, sqliteTableExists } from '../lib/database-utils';

const MIGRATION_ID = 'drop-legacy-folders-table-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;
const TABLE = 'folders';

export const dropLegacyFoldersTableMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Drop the legacy folders table, which nothing reads',
  introducedInVersion: '4.17.0',
  dependsOn: [
    'sqlite-initial-schema-v1',
    'collapse-duplicate-folders-v1',
    'rehome-retired-user-rows-v1',
  ],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    return sqliteTableExists(TABLE);
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    let rowCount = 0;

    try {
      const db = getSQLiteDatabase();

      if (!sqliteTableExists(TABLE)) {
        logger.debug('The legacy folders table is already gone', { context: LOG_CONTEXT });
        return {
          id: MIGRATION_ID,
          success: true,
          itemsAffected: 0,
          message: 'The legacy folders table was already gone',
          durationMs: Date.now() - startTime,
          timestamp: new Date().toISOString(),
        };
      }

      rowCount = (db.prepare(`SELECT COUNT(*) AS n FROM "${TABLE}"`).get() as { n: number }).n;
      logger.debug('Dropping the legacy folders table', { context: LOG_CONTEXT, rowCount });

      db.exec(`DROP TABLE IF EXISTS "${TABLE}"`);
      reportProgress(1, 1, 'tables');

      const durationMs = Date.now() - startTime;
      logger.info('Dropped the legacy folders table', { context: LOG_CONTEXT, rowCount, durationMs });

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: rowCount,
        message: `Dropped the legacy folders table (${rowCount} row(s))`,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to drop the legacy folders table', { context: LOG_CONTEXT, error: errorMessage });

      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'Failed to drop the legacy folders table',
        error: errorMessage,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
