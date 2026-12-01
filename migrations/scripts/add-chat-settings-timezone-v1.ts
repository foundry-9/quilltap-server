/**
 * Migration: Add the instance default time zone column
 *
 * `ChatSettings.timezone` (the default IANA time zone for chat timestamps,
 * the memory calendar and transcript exports) has been in the settings schema
 * and read in several places, but `chat_settings` never had a column for it.
 * Nothing could write it until the settings route began accepting it (issue
 * #378), at which point the first save failed with "no such column: timezone".
 *
 * `chat_settings`:
 *  - timezone TEXT DEFAULT NULL  (NULL = no default; fall back to
 *    QUILLTAP_TIMEZONE, then the server's zone)
 *
 * Migration ID: add-chat-settings-timezone-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  getSQLiteTableColumns,
} from '../lib/database-utils';

const MIGRATION_ID = 'add-chat-settings-timezone-v1';

export const addChatSettingsTimezoneMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Add timezone column to chat_settings for the instance default time zone',
  introducedInVersion: '4.15.0',
  dependsOn: ['sqlite-initial-schema-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) {
      return false;
    }
    if (!sqliteTableExists('chat_settings')) {
      return false;
    }
    return !getSQLiteTableColumns('chat_settings').some((col) => col.name === 'timezone');
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    const ctx = { context: 'migration.' + MIGRATION_ID };
    let columnsAdded = 0;

    try {
      const db = getSQLiteDatabase();
      if (!getSQLiteTableColumns('chat_settings').some((col) => col.name === 'timezone')) {
        db.exec('ALTER TABLE "chat_settings" ADD COLUMN "timezone" TEXT DEFAULT NULL');
        columnsAdded++;
        logger.info('Added timezone column to chat_settings', ctx);
      } else {
        logger.debug('timezone column already present on chat_settings; nothing to add', ctx);
      }

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: columnsAdded,
        message: 'Added ' + columnsAdded + ' column(s) to chat_settings',
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to add timezone column to chat_settings', { ...ctx, error: errorMessage });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: columnsAdded,
        message: 'Failed to add timezone column to chat_settings',
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
