/**
 * Migration: Re-home Rows Saved Under a Retired User Id
 *
 * Quilltap has one user per instance, the single user
 * (`ffffffff-ffff-ffff-ffff-ffffffffffff`), but seventeen tables still carry a
 * `userId` owner column. Lists, exports, backups and a replace-mode restore's
 * delete pass are built with `findByUserId(SINGLE_USER_ID)`, while routes and
 * jobs find a row by id with no owner check. So a row whose owner is any other
 * id — left by a pre-2.8 account, or by `UsersRepository.migrateUserId`, which
 * re-homed only eight tables when it folded a legacy user — was reachable by
 * id and missing from every list (refactor-4-17-data-model-leftovers §5.7,
 * U1; T-a in §4).
 *
 * Every such row is given the single user's id. Covered: every owner table
 * but `chat_settings` (frozen; dropped in 4.18), `folders` (read by nothing;
 * dropped right after by `drop-legacy-folders-table-v1`) and `users`; in the template tables only
 * user-made rows (`isBuiltIn = 0`), including one with a NULL owner; and
 * `llm_logs` in the LLM-logs database. Collisions with what the single user
 * already has are settled by `lib/database/rehome-owner-rows.ts`: a profile or
 * tag is renamed, a duplicate plugin config (never read) is deleted, and a
 * second default profile of one kind loses its default flag. Nothing else is
 * deleted.
 *
 * Each database is changed in one transaction. Idempotent: once no row is
 * owned by another id, `shouldRun` answers false. Resumable: a failed pass
 * rolls back and leaves the rows for the next start.
 *
 * Migration ID: rehome-retired-user-rows-v1
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import { isSQLiteBackend, getSQLiteDatabase, openLlmLogsDbIfPresent } from '../lib/database-utils';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import {
  REHOMED_MAIN_OWNER_TABLES,
  REHOMED_LLM_LOGS_OWNER_TABLES,
  countRowsToRehome,
  rehomeOwnerRows,
  type RehomeTableResult,
} from '@/lib/database/rehome-owner-rows';

const MIGRATION_ID = 'rehome-retired-user-rows-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;
const SOURCE = { kind: 'not-owner' } as const;

/** Every table processed, main database first, for one progress count. */
const ALL_TABLES = [...REHOMED_MAIN_OWNER_TABLES, ...REHOMED_LLM_LOGS_OWNER_TABLES];

const debugLog = {
  debug: (message: string, context?: Record<string, unknown>) => logger.debug(message, { context: LOG_CONTEXT, ...context }),
};

/** Rows to move in the LLM-logs database, or {} when it is absent. */
function countLlmLogsRowsToRehome(): Record<string, number> {
  let db: DatabaseType | null = null;
  try {
    db = openLlmLogsDbIfPresent();
    if (!db) return {};
    return countRowsToRehome(db, REHOMED_LLM_LOGS_OWNER_TABLES, SOURCE, SINGLE_USER_ID);
  } finally {
    db?.close();
  }
}

/** One line per table that changed: "characters 3 (1 renamed)". */
function describe(results: RehomeTableResult[]): string {
  const parts = results
    .filter((r) => r.rehomed + r.deleted > 0)
    .map((r) => {
      const notes: string[] = [];
      if (r.renamed > 0) notes.push(`${r.renamed} renamed`);
      if (r.defaultsCleared > 0) notes.push(`${r.defaultsCleared} default cleared`);
      if (r.deleted > 0) notes.push(`${r.deleted} duplicate deleted`);
      return `${r.table} ${r.rehomed}${notes.length > 0 ? ` (${notes.join(', ')})` : ''}`;
    });
  return parts.length > 0 ? parts.join(', ') : 'nothing to move';
}

export const rehomeRetiredUserRowsMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Give every row saved under a retired user id to the single user, so lists, exports and backups see it',
  introducedInVersion: '4.17.0',
  // The unique name index on connection profiles, the one-default repair and
  // the LLM-logs database must exist before this pass settles collisions
  // against them; the template and embedding tables before it reads them.
  dependsOn: [
    'sqlite-initial-schema-v1',
    'create-embedding-tables-v1',
    'move-llm-logs-to-separate-db-v1',
    'add-connection-profile-unique-name-index-v1',
    'repair-duplicate-default-profiles-v1',
  ],
  resumable: true,

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    const main = countRowsToRehome(getSQLiteDatabase(), REHOMED_MAIN_OWNER_TABLES, SOURCE, SINGLE_USER_ID);
    if (Object.keys(main).length > 0) return true;
    return Object.keys(countLlmLogsRowsToRehome()).length > 0;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    const results: RehomeTableResult[] = [];

    try {
      const db = getSQLiteDatabase();
      const onTable = (index: number) => reportProgress(index + 1, ALL_TABLES.length, 'tables');

      results.push(
        ...db.transaction(() =>
          rehomeOwnerRows(db, {
            tables: REHOMED_MAIN_OWNER_TABLES,
            source: SOURCE,
            toUserId: SINGLE_USER_ID,
            log: debugLog,
            onTable,
          }),
        )(),
      );

      let logsDb: DatabaseType | null = null;
      try {
        logsDb = openLlmLogsDbIfPresent();
        if (logsDb) {
          const connection = logsDb;
          results.push(
            ...connection.transaction(() =>
              rehomeOwnerRows(connection, {
                tables: REHOMED_LLM_LOGS_OWNER_TABLES,
                source: SOURCE,
                toUserId: SINGLE_USER_ID,
                log: debugLog,
                onTable: (index) => onTable(REHOMED_MAIN_OWNER_TABLES.length + index),
              }),
            )(),
          );
        } else {
          logger.debug('No LLM-logs database; nothing to re-home there', { context: LOG_CONTEXT });
        }
      } finally {
        logsDb?.close();
      }

      const counts: Record<string, number> = {};
      const renamed: Record<string, number> = {};
      const defaultsCleared: Record<string, number> = {};
      const deleted: Record<string, number> = {};
      for (const r of results) {
        if (r.rehomed > 0) counts[r.table] = r.rehomed;
        if (r.renamed > 0) renamed[r.table] = r.renamed;
        if (r.defaultsCleared > 0) defaultsCleared[r.table] = r.defaultsCleared;
        if (r.deleted > 0) deleted[r.table] = r.deleted;
      }
      const itemsAffected = results.reduce((sum, r) => sum + r.rehomed + r.deleted, 0);
      const durationMs = Date.now() - startTime;
      logger.info('Re-homed rows saved under a retired user id', {
        context: LOG_CONTEXT,
        rehomed: counts,
        renamed,
        defaultsCleared,
        deleted,
        durationMs,
      });

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected,
        message: `Re-homed rows to the single user: ${describe(results)}`,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);
      // A database whose transaction committed before the failure stays
      // re-homed; the next start finds nothing more to move there.
      logger.error('Failed to re-home rows saved under a retired user id', {
        context: LOG_CONTEXT,
        committedTables: results.filter((r) => r.rehomed + r.deleted > 0).map((r) => r.table),
        error: errorMessage,
      });

      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'Failed to re-home rows saved under a retired user id',
        error: errorMessage,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
