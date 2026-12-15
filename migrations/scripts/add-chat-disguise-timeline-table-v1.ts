/**
 * Migration: Add Chat Disguise Timeline Table
 *
 * Creates `chat_disguise_timeline`, the disguise ledger: per (chat × seat) the
 * dated rows that put a disguise on, take it off, refresh it or let more seats
 * in on it. No rows are seeded. See docs/developer/features/complete/disguises.md.
 *
 * The DDL is shared with the repository tests through
 * `lib/database/backends/sqlite/chat-disguise-timeline-ddl.ts`.
 *
 * Migration ID: add-chat-disguise-timeline-table-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
} from '../lib/database-utils';
import {
  CHAT_DISGUISE_TIMELINE_DDL,
  CHAT_DISGUISE_TIMELINE_TABLE,
} from '@/lib/database/backends/sqlite/chat-disguise-timeline-ddl';

const MIGRATION_ID = 'add-chat-disguise-timeline-table-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

export const addChatDisguiseTimelineTableMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Create chat_disguise_timeline table: the dated disguise ledger of each seat in each chat',
  introducedInVersion: '4.16.0',
  dependsOn: ['sqlite-initial-schema-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    return !sqliteTableExists(CHAT_DISGUISE_TIMELINE_TABLE);
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();

    try {
      const db = getSQLiteDatabase();
      for (const statement of CHAT_DISGUISE_TIMELINE_DDL) {
        db.exec(statement);
      }

      logger.info('Created chat_disguise_timeline table', { context: LOG_CONTEXT });

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: 1,
        message: 'Created chat_disguise_timeline table',
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to create chat_disguise_timeline table', {
        context: LOG_CONTEXT,
        error: errorMessage,
      });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'Failed to create chat_disguise_timeline table',
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
