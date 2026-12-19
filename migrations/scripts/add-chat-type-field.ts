/**
 * Migration: Add Chat Type Field
 *
 * Adds chatType and helpPageUrl fields to the chats table.
 * chatType discriminates between regular 'salon' chats and 'help' assistant chats.
 * helpPageUrl tracks the current page URL for help chat context resolution.
 *
 * Migration ID: add-chat-type-field-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  getSQLiteTableColumns,
} from '../lib/database-utils';

const CHAT_TYPE_INDEX = 'idx_chats_chatType';

/** Which of the two columns and the index the chats table still lacks. */
function missingPieces(): string[] {
  const columnNames = getSQLiteTableColumns('chats').map((col) => col.name);
  const missing = ['chatType', 'helpPageUrl'].filter((name) => !columnNames.includes(name));
  const index = getSQLiteDatabase()
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?`)
    .get(CHAT_TYPE_INDEX);
  if (!index) missing.push(CHAT_TYPE_INDEX);
  return missing;
}

export const addChatTypeFieldMigration: Migration = {
  id: 'add-chat-type-field-v1',
  description: 'Add chatType and helpPageUrl fields to chats table',
  introducedInVersion: '3.3.0',
  dependsOn: ['sqlite-initial-schema-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) {
      return false;
    }

    if (!sqliteTableExists('chats')) {
      return false;
    }

    // All three pieces, not just the first: a run cut off after chatType was
    // added used to read as done, leaving helpPageUrl and the index out (#738).
    return missingPieces().length > 0;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    let piecesAdded = 0;

    try {
      const db = getSQLiteDatabase();

      const missing = missingPieces();

      const addAll = db.transaction(() => {
        if (missing.includes('chatType')) {
          db.exec(`ALTER TABLE "chats" ADD COLUMN "chatType" TEXT DEFAULT 'salon'`);
        }
        if (missing.includes('helpPageUrl')) {
          db.exec(`ALTER TABLE "chats" ADD COLUMN "helpPageUrl" TEXT DEFAULT NULL`);
        }
        db.exec(`CREATE INDEX IF NOT EXISTS "idx_chats_chatType" ON "chats"("chatType")`);
      });
      addAll();
      piecesAdded = missing.length;

      const durationMs = Date.now() - startTime;

      logger.info('Added chatType and helpPageUrl columns to chats table', {
        context: 'migration.add-chat-type-field',
        durationMs,
      });

      return {
        id: 'add-chat-type-field-v1',
        success: true,
        itemsAffected: piecesAdded,
        message: 'Added chatType and helpPageUrl columns to chats table',
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);

      logger.error('Failed to add chat type fields', {
        context: 'migration.add-chat-type-field',
        error: errorMessage,
      });

      return {
        id: 'add-chat-type-field-v1',
        success: false,
        itemsAffected: 0,
        message: 'Failed to add chat type fields',
        error: errorMessage,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
