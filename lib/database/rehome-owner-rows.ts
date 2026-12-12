/**
 * Re-homing owner rows: moving rows saved under one `userId` to another.
 *
 * Quilltap has one user per instance, but fifteen tables still carry a
 * `userId` owner column, and until 4.17 lists, exports and backups were built
 * by filtering on the single user's id. A row whose owner was any other id —
 * left by a pre-2.8 account, a fold that missed a table, or a restore that
 * kept a stale id — was reachable by id and missing from every list. Since
 * 4.17 (U3) nothing reads the column (`lib/database/legacy-owner-columns.ts`
 * fills it at insert); the re-home keeps it uniform. This module is
 * the one place that moves such rows, used by the start-up migration
 * `rehome-retired-user-rows-v1` (every owner that is not the single user's)
 * and by `UsersRepository.migrateUserId` (one legacy id folded into the single
 * user). Refactor-4-17-data-model-leftovers §5.7 (U1).
 *
 * Covered: every owner table except `chat_settings` (frozen by the 4.17
 * settings fold; `drop-chat-settings-table-v1` dropped it in 4.18),
 * `folders` (read by nothing; `drop-legacy-folders-table-v1` drops it, so on
 * most databases it is no longer there) and `users`. Neither the migration nor
 * `migrateUserId` names a table outside {@link REHOMED_MAIN_OWNER_TABLES} and
 * {@link REHOMED_LLM_LOGS_OWNER_TABLES}, and a listed table that is absent is
 * skipped.
 * The template tables move only user-made rows (`isBuiltIn = 0`), including
 * one whose owner is NULL, which the owner-filtered template list could not see; a built-in
 * keeps its NULL owner.
 *
 * Where a unique key, or the one-default rule, would refuse the move:
 *
 *  - The three profile tables (`(userId, lower(trim(name)))` each): the moved
 *    row is renamed with `makeUniqueProfileName`, as
 *    `add-connection-profile-unique-name-index-v1` and
 *    `add-profile-unique-name-indexes-v1` did. Image and embedding profiles
 *    gained their index in 4.17 (refactor 4.17 profile kernel, Phase 8).
 *  - `tags` (`(userId, nameLower)`): the same, writing `name` and `nameLower`.
 *  - `plugin_configs` (`(userId, pluginName)`): when the new owner already has
 *    a config for that plugin, the moved row is deleted. Every reader looked a
 *    config up by the single user's id and the plugin's name, so the deleted
 *    row was never read.
 *  - The three profile tables keep at most one `isDefault` per owner (no index
 *    holds it; see DDL.md). A moved default is cleared when the new owner
 *    already has one, so the default in use does not change.
 *
 * Rows are taken oldest first (`createdAt`, then `id`), so of two colliding
 * moved rows the older keeps its name, its default or its config.
 *
 * Synchronous; the caller supplies the connection and owns the transaction.
 * Logs table names and counts only — never a row's contents, name or id.
 *
 * @module lib/database/rehome-owner-rows
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { makeUniqueProfileName, normalizeProfileName } from '@/lib/profiles/names';

/** Owner tables in the main database that are re-homed, in the order they are processed. */
export const REHOMED_MAIN_OWNER_TABLES = [
  'api_keys',
  'background_jobs',
  'characters',
  'chats',
  'connection_profiles',
  'embedding_profiles',
  'embedding_status',
  'files',
  'image_profiles',
  'plugin_configs',
  'prompt_templates',
  'roleplay_templates',
  'tags',
  'tfidf_vocabularies',
] as const;

/** Owner tables in the LLM-logs database that are re-homed. */
export const REHOMED_LLM_LOGS_OWNER_TABLES = ['llm_logs'] as const;

/**
 * Owner tables deliberately left alone: `chat_settings` (frozen by the 4.17
 * settings fold, dropped by `drop-chat-settings-table-v1` in 4.18), `folders`
 * (dropped by `drop-legacy-folders-table-v1`, which runs
 * after the re-home) and `users`. Documentation of the initial schema's owner
 * tables: nothing queries the tables named here.
 */
export const OWNER_TABLES_NOT_REHOMED = ['chat_settings', 'folders', 'users'] as const;

/** The template tables, whose built-in rows have a NULL owner and stay put. */
const TEMPLATE_TABLES = new Set<string>(['prompt_templates', 'roleplay_templates']);

/** The profile tables, each with at most one default per owner. */
const DEFAULTABLE_TABLES = new Set<string>(['connection_profiles', 'image_profiles', 'embedding_profiles']);

/** Which rows move. */
export type RehomeSource =
  /** Every row whose owner is not `ownerId` (the start-up migration). */
  | { kind: 'not-owner' }
  /** Every row owned by this one id (a legacy user folded into the single user). */
  | { kind: 'owner'; id: string };

/** What happened in one table. */
export interface RehomeTableResult {
  table: string;
  /** Rows whose owner was set to the new owner. */
  rehomed: number;
  /** Of those, rows renamed to clear a name collision (the three profile kinds, tags). */
  renamed: number;
  /** Of those, rows whose `isDefault` was cleared because the new owner had a default. */
  defaultsCleared: number;
  /** Rows deleted instead of moved (a plugin config the new owner already has). */
  deleted: number;
}

export interface RehomeOptions {
  /** The tables to process, in order. Tables that are absent or lack a `userId` column are skipped. */
  tables: readonly string[];
  /** Which rows move. */
  source: RehomeSource;
  /** The owner they move to. */
  toUserId: string;
  /** Debug logging (table names and counts only). */
  log?: { debug(message: string, context?: Record<string, unknown>): void };
  /** Called after each table, for a progress display. */
  onTable?: (index: number, total: number, table: string) => void;
}

function hasColumn(db: DatabaseType, table: string, column: string): boolean {
  const rows = db.prepare(`SELECT name FROM pragma_table_info(?)`).all(table) as Array<{ name: string }>;
  return rows.some((row) => row.name === column);
}

/** Whether `table` exists and has an owner column, so this module may touch it. */
function isOwnerTable(db: DatabaseType, table: string): boolean {
  if (TEMPLATE_TABLES.has(table) && !hasColumn(db, table, 'isBuiltIn')) return false;
  return hasColumn(db, table, 'userId');
}

/** The WHERE clause, and its parameters, selecting the rows of `table` that move. */
function sourceClause(table: string, source: RehomeSource, toUserId: string): { where: string; params: unknown[] } {
  const owner =
    source.kind === 'owner'
      ? { where: `"userId" = ?`, params: [source.id] }
      : { where: `("userId" IS NULL OR "userId" <> ?)`, params: [toUserId] };
  if (TEMPLATE_TABLES.has(table)) {
    return { where: `${owner.where} AND "isBuiltIn" = 0`, params: owner.params };
  }
  return owner;
}

/**
 * How many rows of each table would move. Tables that are absent, lack an
 * owner column, or have nothing to move are left out.
 */
export function countRowsToRehome(
  db: DatabaseType,
  tables: readonly string[],
  source: RehomeSource,
  toUserId: string,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const table of tables) {
    if (!isOwnerTable(db, table)) continue;
    const { where, params } = sourceClause(table, source, toUserId);
    const row = db.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE ${where}`).get(...params) as { n: number };
    if (row.n > 0) counts[table] = row.n;
  }
  return counts;
}

interface MovingRow {
  id: string;
  name?: string | null;
  nameLower?: string | null;
  pluginName?: string | null;
  isDefault?: number | null;
}

/** Re-home one table's rows, handling its collisions. */
function rehomeTable(db: DatabaseType, table: string, source: RehomeSource, toUserId: string): RehomeTableResult {
  const result: RehomeTableResult = { table, rehomed: 0, renamed: 0, defaultsCleared: 0, deleted: 0 };
  const { where, params } = sourceClause(table, source, toUserId);
  const needsRowPass =
    table === 'connection_profiles' || table === 'tags' || table === 'plugin_configs' || DEFAULTABLE_TABLES.has(table);

  if (!needsRowPass) {
    result.rehomed = db.prepare(`UPDATE "${table}" SET "userId" = ? WHERE ${where}`).run(toUserId, ...params).changes;
    return result;
  }

  const columns = ['"id"'];
  if (DEFAULTABLE_TABLES.has(table) || table === 'tags') columns.push('"name"');
  if (table === 'tags') columns.push('"nameLower"');
  if (table === 'plugin_configs') columns.push('"pluginName"');
  const defaultable = DEFAULTABLE_TABLES.has(table) && hasColumn(db, table, 'isDefault');
  if (defaultable) columns.push('"isDefault"');

  const moving = db
    .prepare(`SELECT ${columns.join(', ')} FROM "${table}" WHERE ${where} ORDER BY "createdAt" ASC, "id" ASC`)
    .all(...params) as MovingRow[];
  if (moving.length === 0) return result;

  const now = new Date().toISOString();
  const setOwner = db.prepare(`UPDATE "${table}" SET "userId" = ? WHERE "id" = ?`);

  // What the new owner already holds, grown as rows arrive.
  let hasDefault = defaultable
    ? db.prepare(`SELECT 1 FROM "${table}" WHERE "userId" = ? AND "isDefault" = 1 LIMIT 1`).get(toUserId) !== undefined
    : false;
  const clearDefault = defaultable ? db.prepare(`UPDATE "${table}" SET "isDefault" = 0 WHERE "id" = ?`) : null;

  if (table === 'plugin_configs') {
    const held = new Set(
      (db.prepare(`SELECT "pluginName" FROM "plugin_configs" WHERE "userId" = ?`).all(toUserId) as Array<{ pluginName: string }>)
        .map((row) => row.pluginName),
    );
    const remove = db.prepare(`DELETE FROM "plugin_configs" WHERE "id" = ?`);
    for (const row of moving) {
      const pluginName = row.pluginName ?? '';
      if (held.has(pluginName)) {
        remove.run(row.id);
        result.deleted++;
        continue;
      }
      setOwner.run(toUserId, row.id);
      held.add(pluginName);
      result.rehomed++;
    }
    return result;
  }

  if (table === 'tags') {
    const heldExact = new Set<string>();
    const heldNormalized = new Set<string>();
    for (const row of db.prepare(`SELECT "nameLower" FROM "tags" WHERE "userId" = ?`).all(toUserId) as Array<{ nameLower: string }>) {
      heldExact.add(row.nameLower);
      heldNormalized.add(normalizeProfileName(row.nameLower));
    }
    const rename = db.prepare(`UPDATE "tags" SET "name" = ?, "nameLower" = ?, "updatedAt" = ? WHERE "id" = ?`);
    for (const row of moving) {
      const name = row.name ?? '';
      let nameLower = row.nameLower ?? name.toLowerCase();
      if (heldExact.has(nameLower)) {
        const unique = makeUniqueProfileName(name, heldNormalized);
        nameLower = unique.toLowerCase();
        rename.run(unique, nameLower, now, row.id);
        result.renamed++;
      }
      setOwner.run(toUserId, row.id);
      heldExact.add(nameLower);
      heldNormalized.add(normalizeProfileName(nameLower));
      result.rehomed++;
    }
    return result;
  }

  // The profile tables: each clears name collisions under the name rule.
  const renames = DEFAULTABLE_TABLES.has(table);
  const heldNames = new Set<string>(
    renames
      ? (db.prepare(`SELECT "name" FROM "${table}" WHERE "userId" = ?`).all(toUserId) as Array<{ name: string }>)
          .map((row) => normalizeProfileName(row.name))
      : [],
  );
  const rename = renames
    ? db.prepare(`UPDATE "${table}" SET "name" = ?, "updatedAt" = ? WHERE "id" = ?`)
    : null;
  for (const row of moving) {
    if (rename) {
      const name = row.name ?? '';
      let kept = name;
      if (heldNames.has(normalizeProfileName(name))) {
        kept = makeUniqueProfileName(name, heldNames);
        rename.run(kept, now, row.id);
        result.renamed++;
      }
      heldNames.add(normalizeProfileName(kept));
    }
    if (clearDefault && row.isDefault) {
      if (hasDefault) {
        clearDefault.run(row.id);
        result.defaultsCleared++;
      } else {
        hasDefault = true;
      }
    }
    setOwner.run(toUserId, row.id);
    result.rehomed++;
  }
  return result;
}

/**
 * Move the rows `source` selects in each of `tables` to `toUserId`, handling
 * the collisions described above. Runs every statement on `db` as given; wrap
 * the call in a transaction to make it all-or-nothing. Returns one result per
 * table that exists and has an owner column, including tables where nothing
 * moved.
 */
export function rehomeOwnerRows(db: DatabaseType, options: RehomeOptions): RehomeTableResult[] {
  const { tables, source, toUserId, log, onTable } = options;
  const results: RehomeTableResult[] = [];
  for (let i = 0; i < tables.length; i++) {
    const table = tables[i];
    if (!isOwnerTable(db, table)) {
      log?.debug('Owner table absent or without an owner column; skipped', { table });
    } else {
      const result = rehomeTable(db, table, source, toUserId);
      results.push(result);
      log?.debug('Re-homed owner rows', {
        table,
        rehomed: result.rehomed,
        renamed: result.renamed,
        defaultsCleared: result.defaultsCleared,
        deleted: result.deleted,
      });
    }
    onTable?.(i, tables.length, table);
  }
  return results;
}
