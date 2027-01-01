/**
 * Migration: Add the mark of a line that drew on a file closed to embedding
 *
 * Adds `chat_messages.drewOnClosedFile` (INTEGER 0/1, NULL). Set as a line is
 * written, on one written after text of a document marked `embed: false` was read in
 * the same turn. Such a line is left out of embedded chat text and out of memory
 * extraction (`isLeftOutOfRoomText`, `lib/schemas/chat.types.ts`).
 *
 * No backfill: nothing stored says which files an older line was written after, so
 * those lines stay unmarked.
 *
 * Migration ID: add-drew-on-closed-file-field-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  sqliteTableExists,
  sqliteColumnExists,
  addColumnIfMissing,
} from '../lib/database-utils';

const MIGRATION_ID = 'add-drew-on-closed-file-field-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

export const addDrewOnClosedFileFieldMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Add drewOnClosedFile column to chat_messages (lines written after a file closed to embedding was read)',
  introducedInVersion: '5.1.0',
  dependsOn: ['sqlite-initial-schema-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists('chat_messages')) return false;
    return !sqliteColumnExists('chat_messages', 'drewOnClosedFile');
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    try {
      const added = addColumnIfMissing('chat_messages', 'drewOnClosedFile', 'INTEGER DEFAULT NULL');
      if (added) {
        logger.info('Added chat_messages.drewOnClosedFile column', { context: LOG_CONTEXT });
      }
      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: added ? 1 : 0,
        message: added ? 'Added drewOnClosedFile column to chat_messages' : 'drewOnClosedFile column already present',
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to add drewOnClosedFile column', { context: LOG_CONTEXT, error: errorMessage });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'Failed to add drewOnClosedFile column',
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
