/**
 * Migration: Add Character Avatars Fields to Chats
 *
 * Adds characterAvatars (JSON) and avatarGenerationEnabled (boolean) fields
 * to the chats table for per-conversation avatar generation based on equipped
 * wardrobe items.
 *
 * Migration ID: add-character-avatars-fields-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  getSQLiteTableColumns,
} from '../lib/database-utils';

const LOG_CONTEXT = 'migration.add-character-avatars-fields';

/** Every column this migration adds, with its definition. */
const COLUMNS: ReadonlyArray<readonly [name: string, definition: string]> = [
  ['characterAvatars', 'TEXT DEFAULT NULL'],
  ['avatarGenerationEnabled', 'INTEGER DEFAULT NULL'],
];

/** The columns of {@link COLUMNS} the chats table lacks. */
function missingColumns(): Array<readonly [string, string]> {
  const present = new Set(getSQLiteTableColumns('chats').map((col) => col.name));
  return COLUMNS.filter(([name]) => !present.has(name));
}

export const addCharacterAvatarsFieldsMigration: Migration = {
  id: 'add-character-avatars-fields-v1',
  description: 'Add characterAvatars and avatarGenerationEnabled fields to chats table',
  introducedInVersion: '4.2.0',
  dependsOn: ['sqlite-initial-schema-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) {
      return false;
    }

    if (!sqliteTableExists('chats')) {
      return false;
    }

    // Any column, not only the first: a run cut off between two ALTERs left
    // the rest missing, and a check on the first alone never finished them.
    const missing = missingColumns();
    if (missing.length > 0) {
      logger.debug('chats table lacks character avatars columns', {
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

      logger.info('Character avatars fields migration completed', {
        context: 'migration.add-character-avatars-fields',
        columnsAdded,
        durationMs,
      });

      return {
        id: 'add-character-avatars-fields-v1',
        success: true,
        itemsAffected: columnsAdded,
        message: `Added ${columnsAdded} column(s) to chats table`,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);

      logger.error('Failed to add character avatars fields', {
        context: 'migration.add-character-avatars-fields',
        error: errorMessage,
      });

      return {
        id: 'add-character-avatars-fields-v1',
        success: false,
        itemsAffected: columnsAdded,
        message: 'Failed to add character avatars fields',
        error: errorMessage,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
