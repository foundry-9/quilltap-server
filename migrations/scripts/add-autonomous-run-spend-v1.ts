/**
 * Migration: Add the autonomous-room run-spend counter
 *
 * Adds `runSpendUSD` to `chats`: the estimated USD spent in the current or
 * most recent autonomous-room run, priced from the run's logged model calls
 * after each turn. The run loop compares it to `budgetEstimatedSpendCapUSD`,
 * which was stored and shown but never enforced (issue #374).
 *
 * Reset to 0 at each run start, alongside the turn and token counters.
 * Existing rows get NULL, which the budget check reads as 0.
 *
 * `chats`:
 *  - runSpendUSD REAL DEFAULT NULL
 *
 * Migration ID: add-autonomous-run-spend-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  getSQLiteTableColumns,
} from '../lib/database-utils';

const MIGRATION_ID = 'add-autonomous-run-spend-v1';

export const addAutonomousRunSpendMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Add runSpendUSD column to chats so an autonomous room can enforce its spend cap',
  introducedInVersion: '4.15.0',
  dependsOn: ['sqlite-initial-schema-v1', 'add-autonomous-rooms-fields-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) {
      return false;
    }
    if (!sqliteTableExists('chats')) {
      return false;
    }
    return !getSQLiteTableColumns('chats').some((col) => col.name === 'runSpendUSD');
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    const ctx = { context: 'migration.' + MIGRATION_ID };
    let columnsAdded = 0;

    try {
      const db = getSQLiteDatabase();
      if (!getSQLiteTableColumns('chats').some((col) => col.name === 'runSpendUSD')) {
        db.exec('ALTER TABLE "chats" ADD COLUMN "runSpendUSD" REAL DEFAULT NULL');
        columnsAdded++;
        logger.info('Added runSpendUSD column to chats', ctx);
      } else {
        logger.debug('runSpendUSD column already present on chats; nothing to add', ctx);
      }

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: columnsAdded,
        message: 'Added ' + columnsAdded + ' column(s) to chats',
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to add runSpendUSD column to chats', { ...ctx, error: errorMessage });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: columnsAdded,
        message: 'Failed to add runSpendUSD column to chats',
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
