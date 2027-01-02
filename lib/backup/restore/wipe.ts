/**
 * The wipe itself: carries out `WIPE_PLAN` on the three databases, or counts
 * what it would take.
 *
 * Tables are cleared in SQL and no row is read through a repository, so a row
 * that does not validate goes like any other: a delete that lists its rows
 * first leaves the ones the list could not show.
 *
 * It is all or nothing. The three transactions are open at once and none can
 * be interleaved, because nothing here waits: a table that cannot be cleared
 * throws and rolls all three back. Only a table that does not exist is passed
 * over.
 *
 * A database that is not open at all (it was damaged at start-up) cannot be
 * wiped. The rest goes on, so that a restore can still mend the instance, and
 * the database is named in `unopened` for the caller to report.
 *
 * The one caller of `runWipe` is `delete-service.ts`; `memory-index-and-retire.test.ts`
 * holds that, since this is the one delete of memories beside `retireMemories`.
 * It holds too that nothing else imports the plan: a backup asks `wipeKeeps`.
 *
 * @module backup/restore/wipe
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { getRawLLMLogsDatabase, isLLMLogsDegraded } from '@/lib/database/backends/sqlite/llm-logs-client';
import { getRawMountIndexDatabase, isMountIndexDegraded } from '@/lib/database/backends/sqlite/mount-index-client';
import { requireMainDb } from '@/lib/database/repositories/main-db';
import { unitOfWork } from '@/lib/database/unit-of-work';
import { deleteInstancePreferences } from '@/lib/instance-settings/restore-rows';
import { applyStateFacts } from '@/lib/instance-settings/state-facts';
import { clearRestoreUnfinished, markRestoreUnfinished } from '@/lib/instance-settings/unfinished-restore';
import { logger } from '@/lib/logger';
import { clearLegacyFileRows } from '@/migrations/lib/legacy-file-rows';
import { RETIRED_MAIN_TABLES, WIPE_PLAN, type WipeDatabase, type WipeKind, type WipeRule } from './wipe-plan';

const moduleLogger = logger.child({ module: 'backup:wipe' });

export interface WipeCounts {
  /** Rows by table: those deleted, or those a wipe would delete. A table that is absent has no entry. */
  rows: Readonly<Record<string, number>>;
  /** Stored files among them: live links with meta, which is what the Library lists. */
  storedFiles: number;
  /** Preference keys deleted from `instance_settings`, a table the plan keeps. A count of what would go leaves it at 0. */
  preferences: number;
  /** Databases that are not open, so that nothing in them was counted or deleted. */
  unopened: WipeDatabase[];
}

interface OpenDatabase {
  name: WipeDatabase;
  db: DatabaseType;
}

/**
 * The databases in the order their transactions open. The main one is last,
 * so it commits first: if a later commit fails, what is left over are stores
 * and logs of data that is gone, which a second wipe takes, and never a
 * character without its vault.
 */
function databases(): { open: OpenDatabase[]; unopened: WipeDatabase[] } {
  const candidates: Array<{ name: WipeDatabase; db: DatabaseType | null }> = [
    { name: 'llmLogs', db: isLLMLogsDegraded() ? null : getRawLLMLogsDatabase() },
    { name: 'mountIndex', db: isMountIndexDegraded() ? null : getRawMountIndexDatabase() },
    { name: 'main', db: requireMainDb('Wipe') },
  ];
  const open: OpenDatabase[] = [];
  const unopened: WipeDatabase[] = [];
  for (const { name, db } of candidates) {
    if (db) open.push({ name, db });
    else unopened.push(name);
  }
  if (unopened.length > 0) moduleLogger.warn('A wipe cannot reach every database', { unopened });
  return { open, unopened };
}

/** Whether a table outlives every wipe, so that a Replace takes nothing from it. */
export function wipeKeeps(table: string): boolean {
  return Object.values(WIPE_PLAN).some((rules) => rules[table]?.action === 'keep');
}

function tablesIn(db: DatabaseType): Set<string> {
  const rows = db.prepare(`SELECT "name" FROM "sqlite_master" WHERE "type" = 'table'`).all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

/** The tables of one database that a wipe of this kind empties, in order, with the condition if there is one. */
function steps(
  { name, db }: OpenDatabase,
  kind: WipeKind,
): Array<{ table: string; condition: string; index: boolean }> {
  const present = tablesIn(db);
  const rules: Array<[string, WipeRule]> = [
    ...(name === 'main' ? Object.entries(RETIRED_MAIN_TABLES) : []),
    ...Object.entries(WIPE_PLAN[name]),
  ];
  const taken: Array<{ table: string; condition: string; index: boolean }> = [];
  for (const [table, rule] of rules) {
    if (rule.action === 'keep') continue;
    if (rule.action === 'clear' && rule.only && rule.only !== kind) continue;
    if (!present.has(table)) {
      moduleLogger.debug('No such table to wipe', { database: name, table });
      continue;
    }
    taken.push({
      table,
      condition: rule.action === 'clear-where' ? ` WHERE ${rule.where}` : '',
      index: rule.action === 'clear-index',
    });
  }
  return taken;
}

function countStoredFiles(db: DatabaseType): number {
  const present = tablesIn(db);
  if (!present.has('doc_mount_link_meta') || !present.has('doc_mount_file_links')) return 0;
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM doc_mount_link_meta m JOIN doc_mount_file_links l ON l.id = m.linkId')
    .get() as { n: number };
  return row.n;
}

/** What a wipe of this kind would delete now. Deletes nothing. Throws when a table cannot be read. */
export function countWipe(kind: WipeKind): WipeCounts {
  const { open, unopened } = databases();
  const rows: Record<string, number> = {};
  let storedFiles = 0;
  for (const database of open) {
    if (database.name === 'mountIndex') storedFiles = countStoredFiles(database.db);
    for (const { table, condition, index } of steps(database, kind)) {
      if (index) continue;
      const counted = database.db.prepare(`SELECT COUNT(*) AS n FROM "${table}"${condition}`).get() as { n: number };
      rows[table] = counted.n;
    }
  }
  moduleLogger.debug('Counted what a wipe would delete', { kind, unopened });
  return { rows, storedFiles, preferences: 0, unopened };
}

/**
 * Delete what the plan says, in every open database, or nothing at all.
 * Call it with no job running (`withJobsSuspended`).
 */
export function runWipe(kind: WipeKind): WipeCounts {
  const startedAt = Date.now();
  const { open, unopened } = databases();
  const rows: Record<string, number> = {};
  let storedFiles = 0;
  let preferences = 0;

  const wipeFrom = (at: number): void => {
    const database = open[at];
    if (!database) return;
    const { name } = database;
    unitOfWork(name, 'Wipe', ({ db }) => {
      db.pragma('defer_foreign_keys = ON');
      if (name === 'mountIndex') storedFiles = countStoredFiles(db);
      if (name === 'main') {
        // Named there and nowhere else; it keeps the rows of archive bundles.
        clearLegacyFileRows(db);
        // The table is the settings module's own, and only it knows which keys are preferences.
        if (tablesIn(db).has('instance_settings')) {
          preferences = deleteInstancePreferences(db);
          // In this transaction: from its commit to the restore's end there are characters without a vault.
          if (kind === 'replace') markRestoreUnfinished();
          else {
            clearRestoreUnfinished();
            // A restore does this itself, once it has the archive's own (`restoreInstanceSettingRows`).
            applyStateFacts({ kind: 'wipe' }, []);
          }
        }
      }
      for (const { table, condition, index } of steps(database, kind)) {
        if (index) db.prepare(`INSERT INTO "${table}"("${table}") VALUES ('delete-all')`).run();
        else rows[table] = db.prepare(`DELETE FROM "${table}"${condition}`).run().changes;
      }
      // The next database inside this transaction, so its failure undoes this one too.
      wipeFrom(at + 1);
    });
  };
  wipeFrom(0);

  moduleLogger.debug('Wiped the databases', { kind, rows, preferences, unopened, durationMs: Date.now() - startedAt });
  return { rows, storedFiles, preferences, unopened };
}
