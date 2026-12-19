/**
 * Migration: Drop outfit_presets Table
 *
 * Drops the outfit_presets table and its index. The OutfitPreset entity is
 * being eliminated; preset rows have already been folded into composite
 * wardrobe_items by migrate-outfit-presets-to-composites-v1.
 *
 * It used to write the rows to `<instance>/backup/pre-drop-outfit-presets.json`
 * first. That file held rows from the encrypted database as plain JSON, and
 * nothing read or removed it (#752), so no snapshot is written any more;
 * `remove-pre-drop-snapshots-v1` removes one an earlier release wrote.
 *
 * Migration ID: drop-outfit-presets-table-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
} from '../lib/database-utils';

export const dropOutfitPresetsTableMigration: Migration = {
  id: 'drop-outfit-presets-table-v1',
  description:
    'Drop outfit_presets table (its rows were folded into composite wardrobe items)',
  introducedInVersion: '4.4.0',
  dependsOn: ['convert-equipped-outfit-to-arrays-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) {
      return false;
    }

    return sqliteTableExists('outfit_presets');
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    let droppedTables = 0;
    let droppedRowCount = 0;

    try {
      const db = getSQLiteDatabase();

      logger.info('Starting outfit_presets table drop', {
        context: 'migration.drop-outfit-presets-table',
      });

      if (!sqliteTableExists('outfit_presets')) {
        logger.info('outfit_presets table already absent; nothing to do', {
          context: 'migration.drop-outfit-presets-table',
        });
        const durationMs = Date.now() - startTime;
        return {
          id: 'drop-outfit-presets-table-v1',
          success: true,
          itemsAffected: 0,
          message: 'outfit_presets table already absent',
          durationMs,
          timestamp: new Date().toISOString(),
        };
      }

      const counted = db.prepare(`SELECT COUNT(*) AS n FROM outfit_presets`).get() as { n: number };
      droppedRowCount = counted.n;

      // Drop the index first (idempotent), then the table.
      db.exec(`DROP INDEX IF EXISTS "idx_outfit_presets_character"`);
      db.exec(`DROP TABLE IF EXISTS "outfit_presets"`);
      droppedTables = 1;

      logger.info('Dropped outfit_presets table and its index', {
        context: 'migration.drop-outfit-presets-table',
      });

      const durationMs = Date.now() - startTime;

      logger.info('Drop outfit_presets migration completed', {
        context: 'migration.drop-outfit-presets-table',
        droppedTables,
        droppedRowCount,
        durationMs,
      });

      return {
        id: 'drop-outfit-presets-table-v1',
        success: true,
        itemsAffected: droppedRowCount,
        message: `Dropped outfit_presets table (${droppedRowCount} row(s), already folded into composite wardrobe items)`,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);

      logger.error('Failed to drop outfit_presets table', {
        context: 'migration.drop-outfit-presets-table',
        error: errorMessage,
      });

      return {
        id: 'drop-outfit-presets-table-v1',
        success: false,
        itemsAffected: droppedRowCount,
        message: 'Failed to drop outfit_presets table',
        error: errorMessage,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
