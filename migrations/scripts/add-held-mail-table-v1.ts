/**
 * Migration: Add Held Mail Table
 *
 * Creates `held_mail`: letters addressed to a disguise nobody is wearing,
 * waiting for someone to put it on. No rows are seeded. See
 * docs/developer/features/complete/disguises.md ("The post").
 *
 * The DDL is shared with the repository tests through
 * `lib/database/backends/sqlite/held-mail-ddl.ts`.
 *
 * Migration ID: add-held-mail-table-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
} from '../lib/database-utils';
import {
  HELD_MAIL_DDL,
  HELD_MAIL_TABLE,
} from '@/lib/database/backends/sqlite/held-mail-ddl';

const MIGRATION_ID = 'add-held-mail-table-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

export const addHeldMailTableMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Create held_mail table: letters waiting for a disguise nobody is wearing',
  introducedInVersion: '4.16.0',
  dependsOn: ['sqlite-initial-schema-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    return !sqliteTableExists(HELD_MAIL_TABLE);
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();

    try {
      const db = getSQLiteDatabase();
      for (const statement of HELD_MAIL_DDL) {
        db.exec(statement);
      }

      logger.info('Created held_mail table', { context: LOG_CONTEXT });

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: 1,
        message: 'Created held_mail table',
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to create held_mail table', {
        context: LOG_CONTEXT,
        error: errorMessage,
      });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'Failed to create held_mail table',
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
