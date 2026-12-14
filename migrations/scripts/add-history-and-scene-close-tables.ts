/**
 * Migration: Add History and Scene Close Tables
 *
 * Creates the four tables behind the running history and scene closing
 * (docs/developer/features/complete/scene-closing-and-history.md):
 *
 *  - `histories`: one per owner (project, group, Quilltap General), with the
 *    daily sweep's settings.
 *  - `history_sweep_cursors`: per (history, chat), the last message swept.
 *  - `history_filings`: one row per entry written and per proposed change to
 *    the standing facts — the record of what was filed and reviewed.
 *  - `chat_scene_closes`: the ledger of closes, with each close's all-seeing
 *    record.
 *
 * and the nullable `memories.sceneCloseId` that ties the memories of one close
 * together.
 *
 * Migration ID: add-history-and-scene-close-tables-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  sqliteColumnExists,
} from '../lib/database-utils';

const MIGRATION_ID = 'add-history-and-scene-close-tables-v1';

const TABLES = ['histories', 'history_sweep_cursors', 'history_filings', 'chat_scene_closes'] as const;

export const addHistoryAndSceneCloseTablesMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Create the history, sweep cursor, filing and scene close tables, and memories.sceneCloseId',
  introducedInVersion: '4.19.0',
  dependsOn: ['sqlite-initial-schema-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (TABLES.some(t => !sqliteTableExists(t))) return true;
    return sqliteTableExists('memories') && !sqliteColumnExists('memories', 'sceneCloseId');
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    try {
      const db = getSQLiteDatabase();

      db.exec(
        `CREATE TABLE IF NOT EXISTS "histories" (
          "id" TEXT PRIMARY KEY,
          "ownerKind" TEXT NOT NULL,
          "ownerId" TEXT,
          "sweepEnabled" INTEGER NOT NULL DEFAULT 0,
          "sourceProjectIds" TEXT NOT NULL DEFAULT '[]',
          "sweepFrom" TEXT NOT NULL,
          "lastSweptAt" TEXT,
          "createdAt" TEXT NOT NULL,
          "updatedAt" TEXT NOT NULL
        )`
      );
      db.exec(
        `CREATE UNIQUE INDEX IF NOT EXISTS "idx_histories_owner" ON "histories" ("ownerKind", COALESCE("ownerId", ''))`
      );

      db.exec(
        `CREATE TABLE IF NOT EXISTS "history_sweep_cursors" (
          "id" TEXT PRIMARY KEY,
          "historyId" TEXT NOT NULL,
          "chatId" TEXT NOT NULL,
          "lastMessageId" TEXT NOT NULL,
          "lastMessageAt" TEXT NOT NULL,
          "createdAt" TEXT NOT NULL,
          "updatedAt" TEXT NOT NULL,
          UNIQUE ("historyId", "chatId"),
          FOREIGN KEY ("chatId") REFERENCES "chats"("id") ON DELETE CASCADE
        )`
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS "idx_history_sweep_cursors_chat" ON "history_sweep_cursors" ("chatId")`
      );

      db.exec(
        `CREATE TABLE IF NOT EXISTS "history_filings" (
          "id" TEXT PRIMARY KEY,
          "historyId" TEXT NOT NULL,
          "kind" TEXT NOT NULL,
          "origin" TEXT NOT NULL,
          "sceneCloseId" TEXT,
          "mountPointId" TEXT,
          "path" TEXT,
          "runId" TEXT,
          "leads" TEXT NOT NULL DEFAULT '[]',
          "sources" TEXT NOT NULL DEFAULT '[]',
          "itemCount" INTEGER NOT NULL DEFAULT 0,
          "facts" TEXT NOT NULL DEFAULT '[]',
          "proposedText" TEXT,
          "baseMtime" REAL,
          "status" TEXT NOT NULL,
          "filedAt" TEXT NOT NULL,
          "settledAt" TEXT,
          "createdAt" TEXT NOT NULL,
          "updatedAt" TEXT NOT NULL
        )`
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS "idx_history_filings_history" ON "history_filings" ("historyId", "filedAt")`
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS "idx_history_filings_close" ON "history_filings" ("sceneCloseId")`
      );

      db.exec(
        `CREATE TABLE IF NOT EXISTS "chat_scene_closes" (
          "id" TEXT PRIMARY KEY,
          "chatId" TEXT NOT NULL,
          "seq" INTEGER NOT NULL,
          "kind" TEXT NOT NULL,
          "throughMessageId" TEXT NOT NULL,
          "throughAt" TEXT NOT NULL,
          "title" TEXT NOT NULL DEFAULT '',
          "record" TEXT NOT NULL DEFAULT '[]',
          "createdAt" TEXT NOT NULL,
          "updatedAt" TEXT NOT NULL,
          UNIQUE ("chatId", "seq"),
          FOREIGN KEY ("chatId") REFERENCES "chats"("id") ON DELETE CASCADE
        )`
      );

      let columnAdded = 0;
      if (sqliteTableExists('memories') && !sqliteColumnExists('memories', 'sceneCloseId')) {
        db.exec(`ALTER TABLE "memories" ADD COLUMN "sceneCloseId" TEXT`);
        db.exec(`CREATE INDEX IF NOT EXISTS "idx_memories_sceneCloseId" ON "memories" ("sceneCloseId")`);
        columnAdded = 1;
      }

      logger.info('Created history and scene close tables', {
        context: 'migration.add-history-and-scene-close-tables',
        memoriesColumnAdded: columnAdded === 1,
      });

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: TABLES.length + columnAdded,
        message: 'Created history and scene close tables',
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to create history and scene close tables', {
        context: 'migration.add-history-and-scene-close-tables',
        error: errorMessage,
      });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'Failed to create history and scene close tables',
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
