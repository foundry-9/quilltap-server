/**
 * Migration: Add Character Wardrobe Flags
 *
 * Adds canDressThemselves and canCreateOutfits flags to the characters table
 * so characters can have wardrobe autonomy settings.
 * Stored as INTEGER (boolean), default NULL.
 *
 * Migration ID: add-character-wardrobe-flags-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  getSQLiteTableColumns,
} from '../lib/database-utils';

const LOG_CONTEXT = 'migration.add-character-wardrobe-flags';

/** Every column this migration adds, with its definition. */
const COLUMNS: ReadonlyArray<readonly [name: string, definition: string]> = [
  ['canDressThemselves', 'INTEGER DEFAULT NULL'],
  ['canCreateOutfits', 'INTEGER DEFAULT NULL'],
];

/** The columns of {@link COLUMNS} the characters table lacks. */
function missingColumns(): Array<readonly [string, string]> {
  const present = new Set(getSQLiteTableColumns('characters').map((col) => col.name));
  return COLUMNS.filter(([name]) => !present.has(name));
}

/**
 * Add Character Wardrobe Flags Migration
 */
export const addCharacterWardrobeFlagsMigration: Migration = {
  id: 'add-character-wardrobe-flags-v1',
  description: 'Add canDressThemselves and canCreateOutfits flags to characters table',
  introducedInVersion: '4.2.0',
  dependsOn: ['sqlite-initial-schema-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) {
      return false;
    }

    if (!sqliteTableExists('characters')) {
      return false;
    }

    // Any column, not only the first: a run cut off between two ALTERs left
    // the rest missing, and a check on the first alone never finished them.
    const missing = missingColumns();
    if (missing.length > 0) {
      logger.debug('characters table lacks wardrobe flag columns', {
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

      if (sqliteTableExists('characters')) {
        const missing = missingColumns();
        // One transaction: every column lands, or none does.
        db.transaction(() => {
          for (const [name, definition] of missing) {
            db.exec(`ALTER TABLE "characters" ADD COLUMN "${name}" ${definition}`);
            logger.info(`Added ${name} column to characters table`, { context: LOG_CONTEXT });
          }
        })();
        columnsAdded = missing.length;
      }

      const durationMs = Date.now() - startTime;

      logger.info('Character wardrobe flags migration completed', {
        context: 'migration.add-character-wardrobe-flags',
        columnsAdded,
        durationMs,
      });

      return {
        id: 'add-character-wardrobe-flags-v1',
        success: true,
        itemsAffected: columnsAdded,
        message: `Added ${columnsAdded} column(s) to characters table`,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);

      logger.error('Failed to add character wardrobe flags', {
        context: 'migration.add-character-wardrobe-flags',
        error: errorMessage,
      });

      return {
        id: 'add-character-wardrobe-flags-v1',
        success: false,
        itemsAffected: columnsAdded,
        message: 'Failed to add character wardrobe flags',
        error: errorMessage,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
