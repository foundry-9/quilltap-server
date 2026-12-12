/**
 * Migration: Delete the Unread `context-summary` Chat Rows
 *
 * Until 4.17 every context-summary fold wrote its summary twice: to
 * `chats.contextSummary`, which the chat reads, and as a `type =
 * 'context-summary'` row in `chat_messages` (the text in the compressed
 * `context` column), which nothing read. Every transcript walk keeps
 * `type = 'message'`, and neither the backup nor the `.qtap` export carried
 * the rows, so they only grew the main database by one row per fold per chat.
 * The fold no longer writes them; this pass deletes the ones already stored.
 *
 * One `DELETE` inside a transaction, so no `reportProgress`. The FTS delete
 * trigger keeps the search index in step (these rows were never indexed: the
 * index holds `type = 'message'` rows only). The `context` column stays,
 * empty (refactor-4-17-data-model-leftovers §8, decision 8).
 *
 * Idempotent: once no such row is left, `shouldRun` answers false.
 *
 * Migration ID: delete-context-summary-rows-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { isSQLiteBackend, getSQLiteDatabase, sqliteTableExists } from '../lib/database-utils';

const MIGRATION_ID = 'delete-context-summary-rows-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

/** The retired `chat_messages.type` value this pass removes. */
const RETIRED_TYPE = 'context-summary';

export const deleteContextSummaryRowsMigration: Migration = {
  id: MIGRATION_ID,
  description: "Delete the chat_messages rows of type 'context-summary', which nothing reads",
  introducedInVersion: '4.17.0',
  dependsOn: ['sqlite-initial-schema-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists('chat_messages')) return false;
    const found = getSQLiteDatabase()
      .prepare('SELECT 1 FROM "chat_messages" WHERE "type" = ? LIMIT 1')
      .get(RETIRED_TYPE);
    return !!found;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();

    try {
      const db = getSQLiteDatabase();
      const deleted = db.transaction((): number => {
        const { n } = db
          .prepare('SELECT COUNT(*) AS n FROM "chat_messages" WHERE "type" = ?')
          .get(RETIRED_TYPE) as { n: number };
        logger.debug('Counted context-summary rows to delete', { context: LOG_CONTEXT, count: n });
        const changes = db.prepare('DELETE FROM "chat_messages" WHERE "type" = ?').run(RETIRED_TYPE).changes;
        if (changes !== n) {
          logger.warn('Deleted a different number of context-summary rows than counted', {
            context: LOG_CONTEXT,
            counted: n,
            deleted: changes,
          });
        }
        return changes;
      })();

      const durationMs = Date.now() - startTime;
      logger.info('Deleted the unread context-summary rows', { context: LOG_CONTEXT, deleted, durationMs });

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: deleted,
        message: `Deleted ${deleted} context-summary row(s) from chat_messages`,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to delete the context-summary rows', { context: LOG_CONTEXT, error: errorMessage });

      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'Failed to delete the context-summary rows',
        error: errorMessage,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
