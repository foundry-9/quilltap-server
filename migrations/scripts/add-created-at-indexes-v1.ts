/**
 * Migration: The createdAt indexes that only use created
 *
 * A new instance has an index on `createdAt` for 35 tables of the main
 * database. An upgraded one was given most of them (27) by no migration: the
 * generic rule in `lib/database/schema-translator.ts` made each when a
 * repository first opened its table, so an instance lacked the index of a
 * table it had not used yet. This creates the ones that are missing, so that
 * nothing depends on that first use any more.
 *
 * It changes no row. A table that does not exist, or has no `createdAt`, is
 * passed over.
 *
 * Each index is one statement and stands by itself. The migration is
 * `resumable`: a table works without its index, only more slowly, so an index
 * that cannot be made (a full disk) is logged and tried again at the next
 * start rather than stopping this one.
 *
 * Migration ID: add-created-at-indexes-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteColumnExists,
  sqliteTableExists,
} from '../lib/database-utils';

const MIGRATION_ID = 'add-created-at-indexes-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

/**
 * The tables, frozen: a table added later gets its index from the migration
 * that creates it.
 */
export const CREATED_AT_INDEX_TABLES: readonly string[] = [
  'api_keys',
  'background_jobs',
  'character_plugin_data',
  'characters',
  'chat_documents',
  'chat_informs',
  'chat_messages',
  'chat_scene_closes',
  'chats',
  'connection_profiles',
  'conversation_annotations',
  'conversation_chunks',
  'embedding_profiles',
  'embedding_status',
  'groups',
  'help_doc_chunks',
  'help_docs',
  'histories',
  'history_filings',
  'history_sweep_cursors',
  'image_profiles',
  'memories',
  'memory_extraction_cursors',
  'plugin_configs',
  'projects',
  'prompt_templates',
  'provider_models',
  'roleplay_templates',
  'storyteller_rounds',
  'tags',
  'terminal_sessions',
  'text_replacement_rules',
  'tfidf_vocabularies',
  'users',
  'wardrobe_wear_stats',
];

function indexNameFor(table: string): string {
  return `idx_${table}_createdAt`;
}

function indexExists(table: string): boolean {
  const row = getSQLiteDatabase()
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ? AND tbl_name = ?`)
    .get(indexNameFor(table), table);
  return row !== undefined;
}

/** The listed tables that exist, have a `createdAt` and lack its index. */
function tablesWithoutIndex(): string[] {
  return CREATED_AT_INDEX_TABLES.filter(
    (table) => sqliteTableExists(table) && sqliteColumnExists(table, 'createdAt') && !indexExists(table),
  );
}

/** Let the loading screen draw between indexes: each is one synchronous statement. */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export const addCreatedAtIndexesMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Create the createdAt indexes that a main table had only once it had been used',
  introducedInVersion: '5.1.0',
  dependsOn: ['sqlite-initial-schema-v1'],
  resumable: true,

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    const missing = tablesWithoutIndex();
    logger.debug('Checked for missing createdAt indexes', { context: LOG_CONTEXT, missing });
    return missing.length > 0;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    let created = 0;
    try {
      const db = getSQLiteDatabase();
      const missing = tablesWithoutIndex();
      logger.info('Creating missing createdAt indexes', { context: LOG_CONTEXT, tables: missing });

      for (const table of missing) {
        const index = indexNameFor(table);
        const indexStart = Date.now();
        // Spelled as a new instance's index is, so the two schemas match.
        db.exec(`CREATE INDEX IF NOT EXISTS "${index}" ON "${table}" ("createdAt" DESC)`);
        if (!indexExists(table)) throw new Error(`Index ${index} was not created`);
        created++;
        logger.debug('Created a createdAt index', { context: LOG_CONTEXT, index, ms: Date.now() - indexStart });
        reportProgress(created, missing.length, 'indexes');
        await yieldToEventLoop();
      }

      logger.info('Created missing createdAt indexes', { context: LOG_CONTEXT, created });
      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: created,
        message: `Created ${created} createdAt indexes`,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to create a createdAt index', { context: LOG_CONTEXT, created, error: errorMessage });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: created,
        message: `Failed after ${created} createdAt indexes: ${errorMessage}`,
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
