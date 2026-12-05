/**
 * Migration: Add the per-chat web search provider column
 *
 * `chats`:
 *  - webSearchProviderName TEXT DEFAULT NULL — the search provider
 *    (`metadata.providerName`, e.g. 'SERPER') the `search_web` tool runs on in
 *    this chat. NULL = inherit the project's choice (properties.json), then the
 *    instance-wide one (`instance_settings['webSearch']`), then automatic.
 *
 * The project and instance levels need no migration: they live in the
 * project's properties.json and the instance_settings key/value table.
 *
 * Migration ID: add-chat-web-search-provider-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  sqliteTableExists,
  sqliteColumnExists,
  addColumnIfMissing,
} from '../lib/database-utils';

const MIGRATION_ID = 'add-chat-web-search-provider-v1';
const TABLE = 'chats';
const COLUMN = 'webSearchProviderName';

export const addChatWebSearchProviderMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Add webSearchProviderName column to chats for the per-chat web search provider',
  introducedInVersion: '4.16.0',
  dependsOn: ['sqlite-initial-schema-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) {
      return false;
    }
    return sqliteTableExists(TABLE) && !sqliteColumnExists(TABLE, COLUMN);
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    const ctx = { context: 'migration.' + MIGRATION_ID };
    let columnsAdded = 0;

    try {
      if (sqliteTableExists(TABLE) && addColumnIfMissing(TABLE, COLUMN, 'TEXT DEFAULT NULL')) {
        columnsAdded++;
        logger.info(`Added ${COLUMN} column to ${TABLE}`, ctx);
      } else {
        logger.debug(`${COLUMN} column already present on ${TABLE}; nothing to add`, ctx);
      }

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: columnsAdded,
        message: `Added ${columnsAdded} column(s) to ${TABLE}`,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error(`Failed to add ${COLUMN} column to ${TABLE}`, { ...ctx, error: errorMessage });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: columnsAdded,
        message: `Failed to add ${COLUMN} column to ${TABLE}`,
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
