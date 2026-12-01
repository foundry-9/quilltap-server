/**
 * Migration: Collapse Duplicate Chat Document Rows
 *
 * `chat_documents` keeps one row per document a chat has opened in Document
 * Mode. `idx_chat_documents_unique` was meant to enforce that, on
 * ("chatId", "filePath", "scope", "mountPoint") — but `mountPoint` is NULL for
 * the project and general scopes, and SQLite treats NULLs as distinct, so the
 * index never rejected a second row for a project or general document. Two
 * opens at once (two tabs, two tool calls in one turn) could each read "not
 * open yet" and insert (#414).
 *
 * This migration runs in three steps:
 *   1. Group rows by (chatId, filePath, scope, COALESCE(mountPoint, '')) —
 *      the identity the repository has always compared, a NULL store and an
 *      empty one alike. The row kept is the one still open, else the most
 *      recently touched (the rule `reconcileChatDocumentStores` uses for its
 *      own merges); a display title it lacks is taken from a duplicate.
 *   2. Delete the other rows. Nothing in the database references a chat
 *      document by id; a workspace tab that held a deleted row's id is
 *      reconciled against the chat's open documents when the Salon loads.
 *   3. Replace the old index with one that compares the store through
 *      COALESCE, matching the one `sqlite-initial-schema` now creates for
 *      fresh instances.
 *
 * The writes run in one transaction: the table is collapsed and re-indexed,
 * or left as it was.
 *
 * Migration ID: collapse-duplicate-chat-documents-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
} from '../lib/database-utils';

const MIGRATION_ID = 'collapse-duplicate-chat-documents-v1';
const INDEX_NAME = 'idx_chat_documents_identity';
const OLD_INDEX_NAME = 'idx_chat_documents_unique';
const LOG_CONTEXT = { context: 'migration.' + MIGRATION_ID };

interface ChatDocumentRow {
  id: string;
  chatId: string;
  filePath: string;
  scope: string;
  mountPoint: string | null;
  displayTitle: string | null;
}

/** The kept row of one document, and the title it inherits (if any). */
interface SurvivorPlan {
  id: string;
  displayTitle: string | null;
  inherits: boolean;
}

function indexExists(name: string): boolean {
  const db = getSQLiteDatabase();
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
    .get(name);
  return !!row;
}

/**
 * Collapse Duplicate Chat Document Rows Migration
 */
export const collapseDuplicateChatDocumentsMigration: Migration = {
  id: MIGRATION_ID,
  description:
    "Collapse duplicate chat document rows to one per (chatId, filePath, scope, mountPoint) and index the store through COALESCE",
  introducedInVersion: '4.16.0',
  dependsOn: ['sqlite-initial-schema-v1', 'add-document-mode-fields-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) {
      return false;
    }

    if (!sqliteTableExists('chat_documents')) {
      return false;
    }

    return !indexExists(INDEX_NAME);
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();

    try {
      const db = getSQLiteDatabase();

      // Plan: the row to keep comes first within each document — open
      // before closed, then most recently touched.
      const rows = db
        .prepare(
          `SELECT id, chatId, filePath, scope, mountPoint, displayTitle
             FROM chat_documents
            ORDER BY COALESCE(isActive, 0) DESC, updatedAt DESC, createdAt DESC, id ASC`
        )
        .all() as ChatDocumentRow[];

      const survivorByKey = new Map<string, SurvivorPlan>();
      const discarded: string[] = [];

      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        // NUL as the separator (escaped, never a raw byte in source): it
        // cannot appear in an id, a scope or a path, so no two distinct
        // documents can collide on one string.
        const key = [row.chatId, row.scope, row.mountPoint || '', row.filePath].join('\u0000');
        const survivor = survivorByKey.get(key);
        if (!survivor) {
          survivorByKey.set(key, { id: row.id, displayTitle: row.displayTitle, inherits: false });
        } else {
          if (survivor.displayTitle === null && row.displayTitle !== null) {
            survivor.displayTitle = row.displayTitle;
            survivor.inherits = true;
          }
          discarded.push(row.id);
          logger.debug('Chat document row is a duplicate of the one kept', {
            ...LOG_CONTEXT,
            chatId: row.chatId,
            scope: row.scope,
            discardedId: row.id,
            survivorId: survivor.id,
          });
        }

        reportProgress(i + 1, rows.length, 'chat documents');
      }

      const inheriting = Array.from(survivorByKey.values()).filter((plan) => plan.inherits);

      db.transaction(() => {
        const deleteRow = db.prepare('DELETE FROM chat_documents WHERE id = ?');
        for (const id of discarded) {
          deleteRow.run(id);
        }

        const inherit = db.prepare('UPDATE chat_documents SET displayTitle = ? WHERE id = ?');
        for (const plan of inheriting) {
          inherit.run(plan.displayTitle, plan.id);
        }

        db.exec(`DROP INDEX IF EXISTS "${OLD_INDEX_NAME}"`);
        db.exec(
          `CREATE UNIQUE INDEX IF NOT EXISTS "${INDEX_NAME}" ` +
            `ON "chat_documents" ("chatId", "filePath", "scope", COALESCE("mountPoint", ''))`
        );
      })();

      if (!indexExists(INDEX_NAME)) {
        throw new Error('Unique index was not created');
      }

      logger.info('Collapsed duplicate chat document rows', {
        ...LOG_CONTEXT,
        scanned: rows.length,
        surviving: survivorByKey.size,
        deleted: discarded.length,
        titlesInherited: inheriting.length,
      });

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: discarded.length,
        message: `Collapsed ${discarded.length} duplicate chat document row${
          discarded.length === 1 ? '' : 's'
        } and re-indexed chat documents`,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to collapse duplicate chat document rows', {
        ...LOG_CONTEXT,
        error: errorMessage,
      });

      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'Failed to collapse duplicate chat document rows',
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
