/**
 * Legacy owner columns: the `userId` columns no schema declares any more.
 *
 * Quilltap has one user per instance, and no code reads or filters by owner
 * (refactor 4.17, data-model leftovers §5.7, U3). The columns stay physically,
 * because dropping one that a unique key names means rebuilding the table, and
 * every one of the tables below declares it `NOT NULL` with no default
 * (SQLite cannot add a default to an existing column without a rebuild). So
 * the insert builders fill it: `SQLiteCollection.insertOne` / `insertMany`
 * (which every repository write reaches, the dedicated databases' included,
 * and through which the parent applies the job child's buffered writes) pass
 * each row through {@link withLegacyOwner}.
 *
 * The template tables (`prompt_templates`, `roleplay_templates`) are not
 * registered: their owner column is nullable, a new user template gets NULL,
 * and a built-in is told apart by `isBuiltIn` alone.
 *
 * `chat_settings` is listed only while it exists: the settings fold freezes
 * it until its drop in 4.18. (`folders` left the list when
 * `drop-legacy-folders-table-v1` dropped the table in 4.17.)
 *
 * @module lib/database/legacy-owner-columns
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { logger } from '@/lib/logger';

/** The legacy owner column's name. */
export const LEGACY_OWNER_COLUMN = 'userId';

/**
 * Every table whose `userId` column is `NOT NULL` with no default: the 13 of
 * the main database and `llm_logs` in the LLM-logs database.
 */
export const LEGACY_OWNER_COLUMN_TABLES: ReadonlySet<string> = new Set([
  'api_keys',
  'background_jobs',
  'characters',
  'chat_settings',
  'chats',
  'connection_profiles',
  'embedding_profiles',
  'embedding_status',
  'files',
  'image_profiles',
  'llm_logs',
  'plugin_configs',
  'tags',
  'tfidf_vocabularies',
]);

/**
 * Per connection, per registered table: does the table physically have the
 * owner column? Read once with `pragma_table_info`. A table that does not
 * exist yet is not cached, so a table created later (a dedicated database's
 * table made on first access) is read again on its first insert.
 */
const ownerColumnCache = new WeakMap<DatabaseType, Map<string, boolean>>();

function tableHasOwnerColumn(db: DatabaseType, table: string): boolean {
  let perDb = ownerColumnCache.get(db);
  const cached = perDb?.get(table);
  if (cached !== undefined) return cached;

  const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>;
  if (columns.length === 0) {
    logger.debug('Legacy owner column check: table not present yet', { table });
    return false;
  }
  const has = columns.some((column) => column.name === LEGACY_OWNER_COLUMN);
  if (!perDb) {
    perDb = new Map();
    ownerColumnCache.set(db, perDb);
  }
  perDb.set(table, has);
  logger.debug('Legacy owner column check', { table, hasOwnerColumn: has });
  return has;
}

/**
 * Does an insert into `table` on this connection need the owner filled?
 * True for a registered table that physically has the column.
 */
export function needsLegacyOwner(db: DatabaseType, table: string): boolean {
  return LEGACY_OWNER_COLUMN_TABLES.has(table) && tableHasOwnerColumn(db, table);
}

/**
 * The row with its legacy owner column set to the single user's id, when
 * `stamp` is true (see {@link needsLegacyOwner}); otherwise the row as given.
 * An owner the row already carries is replaced: the owner of a row is not the
 * caller's to choose.
 */
export function withLegacyOwner<R extends Record<string, unknown>>(row: R, table: string, stamp: boolean): R {
  if (!stamp) return row;
  const carried = row[LEGACY_OWNER_COLUMN];
  if (carried !== undefined && carried !== SINGLE_USER_ID) {
    logger.debug('Legacy owner on insert replaced with the single user', { table, carried });
  }
  return { ...row, [LEGACY_OWNER_COLUMN]: SINGLE_USER_ID };
}

/**
 * A row read from an archive (a backup, a `.qtap` bundle) without the legacy
 * `userId` that files written before 4.17 carry. Restore and import take it
 * off before a create, so an old file's owner never reaches a write: the
 * insert fills the column itself (or leaves a template's NULL).
 */
export function withoutLegacyOwner<R extends object>(row: R): R {
  if (!(LEGACY_OWNER_COLUMN in row)) return row;
  const { [LEGACY_OWNER_COLUMN]: _legacy, ...rest } = row as R & { userId?: unknown };
  return rest as R;
}
