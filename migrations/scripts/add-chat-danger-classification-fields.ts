/**
 * Migration: Add Chat Danger Classification Fields
 *
 * This migration adds chat-level danger classification fields to the chats table:
 * - isDangerousChat (INTEGER, nullable) - Whether chat has been classified as dangerous
 * - dangerScore (REAL, nullable) - Overall danger score (0-1)
 * - dangerCategories (TEXT, default '[]') - JSON array of category strings
 * - dangerClassifiedAt (TEXT, nullable) - When classification last ran
 * - dangerClassifiedAtMessageCount (INTEGER, nullable) - Message count at classification time
 *
 * These fields support background chat-level danger classification using the
 * compressed context summary, with results surfaced in the quick-hide system.
 *
 * Migration ID: add-chat-danger-classification-fields-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  getSQLiteTableColumns,
} from '../lib/database-utils';

const LOG_CONTEXT = 'migration.add-chat-danger-classification-fields';

/** Every column this migration adds, with its definition. */
const COLUMNS: ReadonlyArray<readonly [name: string, definition: string]> = [
  ['isDangerousChat', 'INTEGER DEFAULT NULL'],
  ['dangerScore', 'REAL DEFAULT NULL'],
  ['dangerCategories', "TEXT DEFAULT '[]'"],
  ['dangerClassifiedAt', 'TEXT DEFAULT NULL'],
  ['dangerClassifiedAtMessageCount', 'INTEGER DEFAULT NULL'],
];

/** The columns of {@link COLUMNS} the chats table lacks. */
function missingColumns(): Array<readonly [string, string]> {
  const present = new Set(getSQLiteTableColumns('chats').map((col) => col.name));
  return COLUMNS.filter(([name]) => !present.has(name));
}

/**
 * Add Chat Danger Classification Fields Migration
 */
export const addChatDangerClassificationFieldsMigration: Migration = {
  id: 'add-chat-danger-classification-fields-v1',
  description: 'Add chat-level danger classification fields to chats table',
  introducedInVersion: '2.10.0',
  dependsOn: ['sqlite-initial-schema-v1', 'add-dangerous-content-fields-v1'],

  async shouldRun(): Promise<boolean> {
    // Only run for SQLite backend
    if (!isSQLiteBackend()) {
      return false;
    }

    // Check if the chats table is missing the new columns
    if (!sqliteTableExists('chats')) {
      return false;
    }

    // Any column, not only the first: a run cut off between two ALTERs left
    // the rest missing, and a check on the first alone never finished them.
    const missing = missingColumns();
    if (missing.length > 0) {
      logger.debug('chats table lacks danger classification columns', {
        context: LOG_CONTEXT,
        missing: missing.map(([name]) => name),
      });
    }
    return missing.length > 0;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    let columnsAdded = 0;

    try {
      const db = getSQLiteDatabase();

      if (sqliteTableExists('chats')) {
        const missing = missingColumns();
        // One transaction: every column lands, or none does.
        db.transaction(() => {
          for (const [name, definition] of missing) {
            db.exec(`ALTER TABLE "chats" ADD COLUMN "${name}" ${definition}`);
            logger.info(`Added ${name} column to chats table`, { context: LOG_CONTEXT });
          }
        })();
        columnsAdded = missing.length;
      }

      const durationMs = Date.now() - startTime;

      logger.info('Added chat danger classification fields to chats table', {
        context: 'migration.add-chat-danger-classification-fields',
        columnsAdded,
        durationMs,
      });

      return {
        id: 'add-chat-danger-classification-fields-v1',
        success: true,
        itemsAffected: columnsAdded,
        message: `Added ${columnsAdded} chat danger classification column(s) to chats table`,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);

      logger.error('Failed to add chat danger classification fields', {
        context: 'migration.add-chat-danger-classification-fields',
        error: errorMessage,
      });

      return {
        id: 'add-chat-danger-classification-fields-v1',
        success: false,
        itemsAffected: columnsAdded,
        message: 'Failed to add chat danger classification fields',
        error: errorMessage,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
