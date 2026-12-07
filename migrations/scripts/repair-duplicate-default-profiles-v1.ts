/**
 * Migration: One Default Profile per Kind (#512)
 *
 * Importing a `.qtap` bundle, or restoring a backup with Import as New Data,
 * wrote the bundle's `isDefault` back without clearing the instance's own, so
 * a user could end with two or more connection, image or embedding profiles
 * marked default. The import and restore paths no longer do that; this pass
 * repairs the doubles they left.
 *
 * For each of `connection_profiles`, `image_profiles` and `embedding_profiles`,
 * and for each `userId` holding more than one default, the row kept is the one
 * the server's `findDefault` returns today, so nothing in use changes
 * (spec decision 5). It is found by asking the very query `findDefault` runs:
 * `SELECT … WHERE "userId" = ? AND "isDefault" = 1 LIMIT 1`, with no ORDER BY.
 * Which row that is depends on the query planner, not on the rowid: on
 * `connection_profiles` the unique `(userId, lower(trim(name)))` index can be
 * chosen, and then the default whose name sorts first wins. So this pass runs
 * no ANALYZE and touches no statistics; it sees the plan the server sees.
 * Every other default of that user and kind is cleared.
 *
 * Idempotent: once each user has at most one default per kind, there is
 * nothing left to clear.
 *
 * Migration ID: repair-duplicate-default-profiles-v1
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  sqliteColumnExists,
} from '../lib/database-utils';

const MIGRATION_ID = 'repair-duplicate-default-profiles-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

/** The three profile tables, each with its own default. */
export const PROFILE_TABLES = ['connection_profiles', 'image_profiles', 'embedding_profiles'] as const;

function tablesWithDefaults(): Array<(typeof PROFILE_TABLES)[number]> {
  return PROFILE_TABLES.filter(
    (table) => sqliteTableExists(table) && sqliteColumnExists(table, 'userId') && sqliteColumnExists(table, 'isDefault'),
  );
}

/** Each user holding more than one default in `table`. */
function usersWithDoubledDefaults(db: DatabaseType, table: string): string[] {
  return (
    db
      .prepare(`SELECT "userId" FROM "${table}" WHERE "isDefault" = 1 GROUP BY "userId" HAVING COUNT(*) > 1`)
      .all() as Array<{ userId: string }>
  ).map((row) => row.userId);
}

export const repairDuplicateDefaultProfilesMigration: Migration = {
  id: MIGRATION_ID,
  description:
    'Keep one default connection, image and embedding profile per user: the one already in use; clear the rest (#512)',
  introducedInVersion: '4.17.0',
  // The unique name index changes which default the server's query returns,
  // so it must exist before this pass asks that query.
  dependsOn: ['sqlite-initial-schema-v1', 'add-connection-profile-unique-name-index-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    return tablesWithDefaults().length > 0;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    let cleared = 0;

    try {
      const db = getSQLiteDatabase();
      const tables = tablesWithDefaults();
      const perTable: Record<string, number> = {};

      for (let t = 0; t < tables.length; t++) {
        const table = tables[t];
        const users = usersWithDoubledDefaults(db, table);
        logger.debug('Users with more than one default profile', { context: LOG_CONTEXT, table, users: users.length });
        // The server's own default query (findDefault): same SQL, no ORDER BY.
        const findDefault = db.prepare(`SELECT * FROM "${table}" WHERE "userId" = ? AND "isDefault" = ? LIMIT 1`);
        const clearOthers = db.prepare(
          `UPDATE "${table}" SET "isDefault" = 0 WHERE "userId" = ? AND "isDefault" = 1 AND "id" != ?`,
        );
        perTable[table] = 0;

        for (let u = 0; u < users.length; u++) {
          const userId = users[u];
          const kept = findDefault.get(userId, 1) as { id: string } | undefined;
          if (kept) {
            const changes = clearOthers.run(userId, kept.id).changes;
            perTable[table] += changes;
            cleared += changes;
            logger.debug('Kept the default in use; cleared the others', {
              context: LOG_CONTEXT,
              table,
              userId,
              keptId: kept.id,
              cleared: changes,
            });
          }
          reportProgress([
            { current: t + 1, total: tables.length, unit: 'profile kinds' },
            { current: u + 1, total: users.length, unit: 'users' },
          ]);
        }
      }

      logger.info('Repaired doubled default profiles', { context: LOG_CONTEXT, cleared, perTable });
      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: cleared,
        message: `Cleared the default flag on ${cleared} profile(s) that were not the default in use`,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to repair doubled default profiles', { context: LOG_CONTEXT, error: errorMessage });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: cleared,
        message: `Failed to repair doubled default profiles: ${errorMessage}`,
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
