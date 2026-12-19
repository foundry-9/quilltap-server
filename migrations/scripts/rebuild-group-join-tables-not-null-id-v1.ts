/**
 * Migration: Rebuild the group join tables with a NOT NULL id
 *
 * `create-group-join-tables-v1` (4.7) created `group_doc_mount_links` and
 * `group_character_members` with `"id" TEXT PRIMARY KEY`. The repositories'
 * generated DDL, which is what a new instance gets (the repositories now make
 * the tables before that migration reaches them), declares
 * `"id" TEXT PRIMARY KEY NOT NULL`. SQLite lets a TEXT primary key hold NULL
 * unless it says NOT NULL, so the two are different tables, and an instance
 * whose tables the migration created kept the old one (#767).
 *
 * SQLite cannot add NOT NULL to a column in place, so each table is rebuilt
 * in one transaction: renamed aside, created again under the generated
 * statement, its rows copied, the old one dropped, and its three explicit
 * indexes made again (the primary key's autoindex comes with the new table). A table holding a row with a NULL id is left alone and logged (no
 * row is thrown away to tidy up); so is one whose columns are not the five
 * expected. The statements are frozen here as the generated DDL wrote them
 * in 4.20, so the rebuilt table matches a new instance's.
 *
 * Migration ID: rebuild-group-join-tables-not-null-id-v1
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { isSQLiteBackend, openMountIndexDbIfPresent, tableExists } from '../lib/database-utils';

const MIGRATION_ID = 'rebuild-group-join-tables-not-null-id-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

interface GroupJoinTable {
  table: string;
  /** The five columns, in the generated order. */
  columns: readonly string[];
  createTable: string;
  indexes: readonly string[];
}

/** Frozen: the statements the repositories' generated DDL leaves (the 4.20 schema snapshot). */
const GROUP_JOIN_TABLES: readonly GroupJoinTable[] = [
  {
    table: 'group_doc_mount_links',
    columns: ['id', 'groupId', 'mountPointId', 'createdAt', 'updatedAt'],
    createTable:
      'CREATE TABLE "group_doc_mount_links" (\n' +
      '  "id" TEXT PRIMARY KEY NOT NULL,\n' +
      '  "groupId" TEXT NOT NULL,\n' +
      '  "mountPointId" TEXT NOT NULL,\n' +
      '  "createdAt" TEXT NOT NULL,\n' +
      '  "updatedAt" TEXT NOT NULL\n' +
      ')',
    indexes: [
      'CREATE INDEX "idx_group_doc_mount_links_createdAt" ON "group_doc_mount_links" ("createdAt" DESC)',
      'CREATE UNIQUE INDEX "idx_group_doc_mount_links_group_mount" ON "group_doc_mount_links" ("groupId", "mountPointId")',
      'CREATE INDEX "idx_group_doc_mount_links_mountPointId" ON "group_doc_mount_links" ("mountPointId")',
    ],
  },
  {
    table: 'group_character_members',
    columns: ['id', 'groupId', 'characterId', 'createdAt', 'updatedAt'],
    createTable:
      'CREATE TABLE "group_character_members" (\n' +
      '  "id" TEXT PRIMARY KEY NOT NULL,\n' +
      '  "groupId" TEXT NOT NULL,\n' +
      '  "characterId" TEXT NOT NULL,\n' +
      '  "createdAt" TEXT NOT NULL,\n' +
      '  "updatedAt" TEXT NOT NULL\n' +
      ')',
    indexes: [
      'CREATE INDEX "idx_group_character_members_createdAt" ON "group_character_members" ("createdAt" DESC)',
      'CREATE UNIQUE INDEX "idx_group_character_members_group_char" ON "group_character_members" ("groupId", "characterId")',
      'CREATE INDEX "idx_group_character_members_characterId" ON "group_character_members" ("characterId")',
    ],
  },
];

interface ColumnInfo {
  name: string;
  notnull: number;
  pk: number;
}

/** The tables whose `id` is a primary key that allows NULL. */
function tablesNeedingRebuild(db: DatabaseType): GroupJoinTable[] {
  return GROUP_JOIN_TABLES.filter(({ table }) => {
    if (!tableExists(db, table)) return false;
    const columns = db.prepare(`PRAGMA table_info("${table}")`).all() as ColumnInfo[];
    const id = columns.find((c) => c.name === 'id');
    return id !== undefined && id.pk === 1 && id.notnull === 0;
  });
}

function result(
  startTime: number,
  fields: Pick<MigrationResult, 'success' | 'itemsAffected' | 'message'> & { error?: string },
): MigrationResult {
  return {
    id: MIGRATION_ID,
    ...fields,
    durationMs: Date.now() - startTime,
    timestamp: new Date().toISOString(),
  };
}

export const rebuildGroupJoinTablesNotNullIdMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Rebuild group_doc_mount_links and group_character_members with the NOT NULL id a new instance has',
  introducedInVersion: '4.20.0',
  dependsOn: ['create-group-join-tables-v1'],
  // Safe as resumable: each table's rebuild is one transaction, so a failure
  // rolls back to the old, working table and `shouldRun` stays true for the next start.
  resumable: true,

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    const db = openMountIndexDbIfPresent();
    if (!db) return false;
    try {
      const tables = tablesNeedingRebuild(db).map((t) => t.table);
      logger.debug('Checking the group join tables for a nullable id', { context: LOG_CONTEXT, tables });
      return tables.length > 0;
    } finally {
      db.close();
    }
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    let db: DatabaseType | null = null;
    try {
      db = openMountIndexDbIfPresent();
      if (!db) {
        return result(startTime, { success: true, itemsAffected: 0, message: 'No mount-index database' });
      }
      const conn = db;
      const rebuilt: Array<{ table: string; rows: number }> = [];
      const left: Array<{ table: string; reason: string }> = [];

      for (const spec of tablesNeedingRebuild(conn)) {
        const { table, columns } = spec;
        const found = (conn.prepare(`PRAGMA table_info("${table}")`).all() as ColumnInfo[]).map((c) => c.name);
        if (found.length !== columns.length || !columns.every((c) => found.includes(c))) {
          left.push({ table, reason: `unexpected columns: ${found.join(', ')}` });
          continue;
        }
        const aside = `${table}__rebuild_${MIGRATION_ID.replace(/-/g, '_')}`;
        const list = columns.map((c) => `"${c}"`).join(', ');

        const outcome = conn.transaction((): { rows: number } | { nullIds: number } => {
          const { nullIds } = conn
            .prepare(`SELECT COUNT(*) AS nullIds FROM "${table}" WHERE "id" IS NULL`)
            .get() as { nullIds: number };
          if (nullIds > 0) return { nullIds };
          conn.exec(`ALTER TABLE "${table}" RENAME TO "${aside}"`);
          conn.exec(spec.createTable);
          const rows = conn.prepare(`INSERT INTO "${table}" (${list}) SELECT ${list} FROM "${aside}"`).run().changes;
          // Dropping the old table drops its indexes, which frees their names.
          conn.exec(`DROP TABLE "${aside}"`);
          for (const index of spec.indexes) conn.exec(index);
          return { rows };
        })();

        if ('nullIds' in outcome) {
          left.push({ table, reason: `${outcome.nullIds} row(s) with a NULL id` });
        } else {
          rebuilt.push({ table, rows: outcome.rows });
        }
      }

      if (left.length > 0) {
        logger.warn('Left a group join table with a nullable id as it is', { context: LOG_CONTEXT, left });
      }
      logger.info('Rebuilt the group join tables with a NOT NULL id', { context: LOG_CONTEXT, rebuilt, left });

      const leftNote = left.length > 0 ? `; left ${left.map((l) => `${l.table} (${l.reason})`).join(', ')}` : '';
      return result(startTime, {
        success: true,
        itemsAffected: rebuilt.length,
        message: `Rebuilt ${rebuilt.length} group join table(s) with a NOT NULL id${rebuilt.length > 0 ? `: ${rebuilt.map((r) => `${r.table} (${r.rows} rows)`).join(', ')}` : ''}${leftNote}`,
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to rebuild the group join tables', { context: LOG_CONTEXT, error: errorMessage });
      return result(startTime, {
        success: false,
        itemsAffected: 0,
        message: 'Failed to rebuild the group join tables',
        error: errorMessage,
      });
    } finally {
      try {
        db?.close();
      } catch {
        /* ignore close errors */
      }
    }
  },
};
