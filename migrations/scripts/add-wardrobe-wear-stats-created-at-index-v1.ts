/**
 * Migration: Add the createdAt index on wardrobe_wear_stats
 *
 * The index came only from the generic rule in
 * `lib/database/schema-translator.ts`, which runs when a repository's
 * collection is first opened. The wear repository mostly runs raw SQL, so an
 * upgraded instance could go without the index that a new instance has (#987).
 * This creates it on a table made before the index joined its DDL; a table
 * made since has it already and settles this one without running.
 *
 * A single CREATE INDEX statement: no per-row loop to report progress from.
 *
 * Migration ID: add-wardrobe-wear-stats-created-at-index-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
} from '../lib/database-utils';
import {
  WARDROBE_WEAR_STATS_CREATED_AT_INDEX,
  WARDROBE_WEAR_STATS_CREATED_AT_INDEX_DDL,
  WARDROBE_WEAR_STATS_TABLE,
} from '@/lib/database/backends/sqlite/wardrobe-wear-stats-ddl';

const MIGRATION_ID = 'add-wardrobe-wear-stats-created-at-index-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

function indexExists(): boolean {
  const row = getSQLiteDatabase()
    .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name=?")
    .get(WARDROBE_WEAR_STATS_CREATED_AT_INDEX);
  return !!row;
}

export const addWardrobeWearStatsCreatedAtIndexMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Add the createdAt index to wardrobe_wear_stats on instances whose table was created without it',
  introducedInVersion: '5.0.1',
  dependsOn: ['add-wardrobe-wear-stats-table-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists(WARDROBE_WEAR_STATS_TABLE)) return false;
    return !indexExists();
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    try {
      const existed = indexExists();
      logger.debug(`Creating ${WARDROBE_WEAR_STATS_CREATED_AT_INDEX} index`, { context: LOG_CONTEXT, existed });
      getSQLiteDatabase().exec(WARDROBE_WEAR_STATS_CREATED_AT_INDEX_DDL);
      if (!indexExists()) {
        throw new Error('Index was not created');
      }
      logger.info(`Added ${WARDROBE_WEAR_STATS_CREATED_AT_INDEX} index`, { context: LOG_CONTEXT, existed });
      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: existed ? 0 : 1,
        message: `Created ${WARDROBE_WEAR_STATS_CREATED_AT_INDEX} on wardrobe_wear_stats(createdAt)`,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error(`Failed to add ${WARDROBE_WEAR_STATS_CREATED_AT_INDEX} index`, {
        context: LOG_CONTEXT,
        error: errorMessage,
      });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: `Failed to add ${WARDROBE_WEAR_STATS_CREATED_AT_INDEX}: ${errorMessage}`,
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
