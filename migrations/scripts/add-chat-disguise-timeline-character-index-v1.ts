/**
 * Migration: Add a characterId index on chat_disguise_timeline
 *
 * The disguise ledger is read and deleted by character: `deleteByCharacter`
 * when a character goes, and `findDisguiseIdsWornBy` once per character from
 * the avatar rolls. Its first indexes covered only the (chat, seat) and
 * disguise lookups, so each of those was a full scan. This creates
 * `idx_chat_disguise_timeline_character` on a table created before the index
 * joined its DDL; a fresh install gets it from the table migration and
 * settles this one without running.
 *
 * A single CREATE INDEX statement: no per-row loop to report progress from.
 *
 * Migration ID: add-chat-disguise-timeline-character-index-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
} from '../lib/database-utils';
import {
  CHAT_DISGUISE_TIMELINE_CHARACTER_INDEX,
  CHAT_DISGUISE_TIMELINE_CHARACTER_INDEX_DDL,
  CHAT_DISGUISE_TIMELINE_TABLE,
} from '@/lib/database/backends/sqlite/chat-disguise-timeline-ddl';

const MIGRATION_ID = 'add-chat-disguise-timeline-character-index-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

function indexExists(): boolean {
  const row = getSQLiteDatabase()
    .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name=?")
    .get(CHAT_DISGUISE_TIMELINE_CHARACTER_INDEX);
  return !!row;
}

export const addChatDisguiseTimelineCharacterIndexMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Add a characterId index to chat_disguise_timeline for per-character reads and deletes',
  introducedInVersion: '4.16.0',
  dependsOn: ['add-chat-disguise-timeline-table-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists(CHAT_DISGUISE_TIMELINE_TABLE)) return false;
    return !indexExists();
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    try {
      const existed = indexExists();
      getSQLiteDatabase().exec(CHAT_DISGUISE_TIMELINE_CHARACTER_INDEX_DDL);
      if (!indexExists()) {
        throw new Error('Index was not created');
      }
      logger.info(`Added ${CHAT_DISGUISE_TIMELINE_CHARACTER_INDEX} index`, { context: LOG_CONTEXT, existed });
      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: existed ? 0 : 1,
        message: `Created ${CHAT_DISGUISE_TIMELINE_CHARACTER_INDEX} on chat_disguise_timeline(characterId)`,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error(`Failed to add ${CHAT_DISGUISE_TIMELINE_CHARACTER_INDEX} index`, {
        context: LOG_CONTEXT,
        error: errorMessage,
      });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: `Failed to add ${CHAT_DISGUISE_TIMELINE_CHARACTER_INDEX}: ${errorMessage}`,
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
