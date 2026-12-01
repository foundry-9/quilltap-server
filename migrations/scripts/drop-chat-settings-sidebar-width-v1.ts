/**
 * Migration: Drop the dead `sidebarWidth` column from chat_settings
 *
 * `chat_settings.sidebarWidth` (INTEGER, default 256) has been in the table
 * since the initial schema. No screen set it and nothing read it to size a
 * sidebar; its only reader was the Help assistant's settings report. The
 * field is gone from the settings schema, so this migration removes the
 * column no code path touches (issue #364).
 *
 * Migration ID: drop-chat-settings-sidebar-width-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  getSQLiteTableColumns,
} from '../lib/database-utils';

const MIGRATION_ID = 'drop-chat-settings-sidebar-width-v1';

export const dropChatSettingsSidebarWidthMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Drop the unused sidebarWidth column from the chat_settings table',
  introducedInVersion: '4.15.0',
  dependsOn: ['sqlite-initial-schema-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) {
      return false;
    }
    if (!sqliteTableExists('chat_settings')) {
      return false;
    }
    const columnNames = getSQLiteTableColumns('chat_settings').map((col) => col.name);
    return columnNames.includes('sidebarWidth');
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    const ctx = { context: `migration.${MIGRATION_ID}` };
    let columnsDropped = 0;

    try {
      const db = getSQLiteDatabase();
      const columnNames = getSQLiteTableColumns('chat_settings').map((col) => col.name);

      if (columnNames.includes('sidebarWidth')) {
        db.exec('ALTER TABLE "chat_settings" DROP COLUMN "sidebarWidth"');
        columnsDropped++;
        logger.info('Dropped unused sidebarWidth column from chat_settings table', ctx);
      } else {
        logger.debug('sidebarWidth column already absent from chat_settings table; nothing to drop', ctx);
      }

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: columnsDropped,
        message: columnsDropped
          ? 'Dropped unused sidebarWidth column from chat_settings table'
          : 'sidebarWidth column already absent; nothing to drop',
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to drop sidebarWidth column from chat_settings table', {
        ...ctx,
        error: errorMessage,
      });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: columnsDropped,
        message: 'Failed to drop sidebarWidth column from chat_settings table',
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
