/**
 * Migration: Drop the Authentication Columns from `users`
 *
 * Quilltap has had no login since 2.8.0. `remove-auth-tables-v1` dropped the
 * accounts and sessions tables then, but left six columns on `users` in place
 * because SQLite could not drop a column easily at the time: `emailVerified`,
 * `passwordHash`, `totp`, `backupCodes`, `totpAttempts` and `trustedDevices`.
 * Nothing reads them; the single-user service stopped writing `passwordHash`
 * in 4.17 and `UserSchema` no longer declares them
 * (refactor-4-17-data-model-leftovers §5.3).
 *
 * Each column that exists is dropped with its own `ALTER TABLE … DROP COLUMN`.
 * No index, trigger or view names any of them (the `users` indexes are on
 * `email`, `username` and `createdAt`). `users` is in neither exports nor
 * backups.
 *
 * Idempotent: a column already gone is skipped, and once none is left
 * `shouldRun` answers false. A pass that fails part-way leaves the remaining
 * columns for the next start.
 *
 * Migration ID: drop-users-auth-columns-v1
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

const MIGRATION_ID = 'drop-users-auth-columns-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;
const TABLE = 'users';

/** The authentication columns `sqlite-initial-schema-v1` created on `users`. */
export const RETIRED_USERS_AUTH_COLUMNS = [
  'emailVerified',
  'passwordHash',
  'totp',
  'backupCodes',
  'totpAttempts',
  'trustedDevices',
] as const;

function presentColumns(): string[] {
  return RETIRED_USERS_AUTH_COLUMNS.filter((column) => sqliteColumnExists(TABLE, column));
}

export const dropUsersAuthColumnsMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Drop the unused authentication columns from users',
  introducedInVersion: '4.17.0',
  dependsOn: ['sqlite-initial-schema-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists(TABLE)) return false;
    return presentColumns().length > 0;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    const dropped: string[] = [];

    try {
      const db = getSQLiteDatabase();
      const columns = presentColumns();
      logger.debug('Dropping the authentication columns from users', {
        context: LOG_CONTEXT,
        columns,
      });

      for (let i = 0; i < columns.length; i++) {
        const column = columns[i];
        db.exec(`ALTER TABLE "${TABLE}" DROP COLUMN "${column}"`);
        dropped.push(column);
        logger.debug('Dropped an authentication column from users', { context: LOG_CONTEXT, column });
        reportProgress(i + 1, columns.length, 'columns');
      }

      const durationMs = Date.now() - startTime;
      logger.info('Dropped the authentication columns from users', {
        context: LOG_CONTEXT,
        dropped,
        durationMs,
      });

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: dropped.length,
        message: `Dropped ${dropped.length} column(s) from users: ${dropped.join(', ')}`,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to drop the authentication columns from users', {
        context: LOG_CONTEXT,
        dropped,
        error: errorMessage,
      });

      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: dropped.length,
        message: 'Failed to drop the authentication columns from users',
        error: errorMessage,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
