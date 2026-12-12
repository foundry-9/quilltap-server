/**
 * Migration: Drop `chats.showSystemEventsOverride`
 *
 * A per-chat override for showing system events was declared ("null = use
 * the global setting") and never wired up: nothing read it and nothing wrote
 * it. The chat schema stopped carrying it in 4.17; this pass drops the column
 * so no later reader mistakes it for live behaviour
 * (refactor-4-17-data-model-leftovers §5.3).
 *
 * No index, trigger or view names it (the only triggers in the main database
 * are the three on `chat_messages` that keep the search index), so a plain
 * `ALTER TABLE … DROP COLUMN` is enough. Old `.qtap` bundles and backups that
 * still carry the field are unaffected: the chat schema strips it on the way
 * in.
 *
 * Idempotent: once the column is gone, `shouldRun` answers false.
 *
 * Migration ID: drop-chat-show-system-events-override-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  sqliteColumnExists,
} from '../lib/database-utils';

const MIGRATION_ID = 'drop-chat-show-system-events-override-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;
const TABLE = 'chats';
const COLUMN = 'showSystemEventsOverride';

export const dropChatShowSystemEventsOverrideMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Drop chats.showSystemEventsOverride, which nothing reads or writes',
  introducedInVersion: '4.17.0',
  dependsOn: ['sqlite-initial-schema-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists(TABLE)) return false;
    return sqliteColumnExists(TABLE, COLUMN);
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();

    try {
      logger.debug('Dropping the unread showSystemEventsOverride column from chats', {
        context: LOG_CONTEXT,
      });

      getSQLiteDatabase().exec(`ALTER TABLE "${TABLE}" DROP COLUMN "${COLUMN}"`);

      const durationMs = Date.now() - startTime;
      logger.info('Dropped the unread showSystemEventsOverride column from chats', {
        context: LOG_CONTEXT,
        durationMs,
      });

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: 1,
        message: `Dropped ${TABLE}.${COLUMN}`,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to drop the showSystemEventsOverride column from chats', {
        context: LOG_CONTEXT,
        error: errorMessage,
      });

      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: `Failed to drop ${TABLE}.${COLUMN}`,
        error: errorMessage,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
