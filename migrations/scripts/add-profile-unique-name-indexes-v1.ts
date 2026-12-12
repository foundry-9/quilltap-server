/**
 * Migration: Unique Image- and Embedding-Profile Names
 *
 * Connection-profile names have been unique since 4.7
 * (`add-connection-profile-unique-name-index-v1`). From 4.17 image and
 * embedding profile names follow the same rule (refactor 4.17 profile kernel,
 * §5.3): unique within the kind, ignoring capitals and surrounding spaces
 * (`normalizeProfileName`, `lib/profiles/names.ts`). The routes refuse a
 * taken name with a 409 and import and restore claim a free one; this pass
 * makes the stored rows obey the rule and adds the index that backs it.
 *
 * For `image_profiles` and then `embedding_profiles`, each user's rows are
 * read oldest first (`createdAt`, then `id`):
 *
 *   1. The first row holding a name, compared the application's way
 *      (`normalizeProfileName`: trimmed, every case folded, non-ASCII
 *      included), keeps it exactly as stored. So does every row whose name
 *      nothing else holds.
 *   2. Each later row with a name already kept is renamed with
 *      `makeUniqueProfileName` against every kept name and every name this
 *      run has assigned: "Flux" (older) and "flux" become "Flux" and
 *      "flux (2)"; with a row already called "flux (2)" the duplicate becomes
 *      "flux (3)", and the row that was already "flux (2)" keeps its name.
 *      A renamed row's `updatedAt` is set, as the connection-profile pass did.
 *   3. `CREATE UNIQUE INDEX IF NOT EXISTS idx_<table>_userId_name ON <table>
 *      (userId, lower(trim(name)))`.
 *
 * Why the application's comparison and not SQLite's: `lower()` folds ASCII
 * only and `trim()` strips spaces only, so names differing only in non-ASCII
 * case ("ÉCLAIR", "éclair") or in surrounding tabs would pass the index but
 * be refused by the application. They are renamed too. Every pair the index
 * would refuse is also equal under `normalizeProfileName`, so after step 2
 * the index cannot fail on the data.
 *
 * Both tables change in one transaction: a failure rolls everything back and
 * leaves the rows and the indexes as they were. The pass is `resumable`: the
 * application's own check holds the rule without the index, so a failure is
 * logged and retried at the next start rather than stopping this one.
 * Nothing refers to an image or embedding profile by its name, so a rename
 * breaks no reference. `connection_profiles` is not touched.
 *
 * Migration ID: add-profile-unique-name-indexes-v1
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  sqliteColumnExists,
} from '../lib/database-utils';
import { normalizeProfileName, makeUniqueProfileName } from '@/lib/profiles/names';

const MIGRATION_ID = 'add-profile-unique-name-indexes-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

/** The tables this pass covers, in the order it covers them, with each index. */
export const NAMED_PROFILE_TABLES = [
  { table: 'image_profiles', index: 'idx_image_profiles_userId_name' },
  { table: 'embedding_profiles', index: 'idx_embedding_profiles_userId_name' },
] as const;

type NamedProfileTable = (typeof NAMED_PROFILE_TABLES)[number];

/** The tables present with the columns the index names. */
function presentTables(): NamedProfileTable[] {
  return NAMED_PROFILE_TABLES.filter(
    ({ table }) => sqliteTableExists(table) && sqliteColumnExists(table, 'userId') && sqliteColumnExists(table, 'name'),
  );
}

function indexExists(db: DatabaseType, index: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(index);
}

interface ProfileRow {
  id: string;
  userId: string;
  name: string;
}

/**
 * Rename the later duplicates in one table and create its index. Returns how
 * many rows were renamed. Synchronous: runs inside the caller's transaction.
 */
function enforceUniqueNames(db: DatabaseType, { table, index }: NamedProfileTable, tableIndex: number, tableCount: number): number {
  const rows = db
    .prepare(`SELECT "id", "userId", "name" FROM "${table}" ORDER BY "createdAt" ASC, "id" ASC`)
    .all() as ProfileRow[];

  // Pass 1: the first holder of each name, per user, keeps it.
  const keptByUser = new Map<string, Set<string>>();
  const duplicates: ProfileRow[] = [];
  for (const row of rows) {
    let kept = keptByUser.get(row.userId);
    if (!kept) {
      kept = new Set<string>();
      keptByUser.set(row.userId, kept);
    }
    const normalized = normalizeProfileName(row.name ?? '');
    if (kept.has(normalized)) {
      duplicates.push(row);
    } else {
      kept.add(normalized);
    }
  }
  logger.debug('Read profile names', { context: LOG_CONTEXT, table, rows: rows.length, duplicates: duplicates.length });

  // Pass 2: each later duplicate takes a free name, oldest first.
  const rename = db.prepare(`UPDATE "${table}" SET "name" = ?, "updatedAt" = ? WHERE "id" = ?`);
  const now = new Date().toISOString();
  for (let i = 0; i < duplicates.length; i++) {
    const row = duplicates[i];
    const taken = keptByUser.get(row.userId) as Set<string>;
    const unique = makeUniqueProfileName(row.name ?? '', taken);
    rename.run(unique, now, row.id);
    taken.add(normalizeProfileName(unique));
    logger.debug('Renamed a duplicate profile name', { context: LOG_CONTEXT, table, profileId: row.id });
    reportProgress([
      { current: tableIndex + 1, total: tableCount, unit: 'profile kinds' },
      { current: i + 1, total: duplicates.length, unit: 'renamed profiles' },
    ]);
  }

  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS "${index}" ON "${table}" ("userId", lower(trim("name")))`);
  if (!indexExists(db, index)) {
    throw new Error(`Unique index ${index} was not created`);
  }
  reportProgress(tableIndex + 1, tableCount, 'profile kinds');
  return duplicates.length;
}

export const addProfileUniqueNameIndexesMigration: Migration = {
  id: MIGRATION_ID,
  description:
    'Rename later duplicate image- and embedding-profile names and add a unique index on (userId, lower(trim(name))) to each table',
  introducedInVersion: '4.17.0',
  // The re-home gives every row to the single user, renaming a moved profile
  // that collides, so the per-user scope below sees every row. The one-default
  // repair asks the server's own default query, whose plan a new index on the
  // table can change, so it must run before these indexes exist.
  dependsOn: ['sqlite-initial-schema-v1', 'repair-duplicate-default-profiles-v1', 'rehome-retired-user-rows-v1'],
  resumable: true,

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    const db = getSQLiteDatabase();
    return presentTables().some(({ index }) => !indexExists(db, index));
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();

    try {
      const db = getSQLiteDatabase();
      const tables = presentTables();
      const renamedByTable: Record<string, number> = {};

      db.transaction(() => {
        for (let t = 0; t < tables.length; t++) {
          renamedByTable[tables[t].table] = enforceUniqueNames(db, tables[t], t, tables.length);
        }
      })();

      const renamed = Object.values(renamedByTable).reduce((sum, n) => sum + n, 0);
      logger.info('Enforced unique image- and embedding-profile names', {
        context: LOG_CONTEXT,
        renamed: renamedByTable,
      });

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: renamed,
        message: `Created unique image- and embedding-profile name indexes (renamed ${renamed} duplicate name${renamed === 1 ? '' : 's'})`,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to enforce unique image- and embedding-profile names', {
        context: LOG_CONTEXT,
        error: errorMessage,
      });

      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: `Failed to enforce unique image- and embedding-profile names: ${errorMessage}`,
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
