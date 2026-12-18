/**
 * Migration: Drop columns that came back after their drop
 *
 * Until #746 and #762, an add-column migration that was not in the ledger
 * asked "is the column missing?" at every start, and the answer turned true
 * again once a later migration dropped the column. On an instance that
 * recorded the drop first, the add then ran and put the column back, empty:
 *
 *   - `characters.aliases`, `pronouns`, `clothingRecords`,
 *     `readPropertiesFromDocumentStore`, `identity`, `manifesto`, dropped by
 *     `cutover-characters-to-vault-v1` (4.6), whose content lives in each
 *     character's vault;
 *   - `chats.renderedMarkdown`, dropped by `drop-chat-rendered-markdown-v1`
 *     (4.10), rendered on demand since.
 *
 * `columnRetiredBy` stops that happening again, and both fixes left columns
 * that had already come back where they were (#767). Nothing has read or
 * written them since they came back: no schema declares them, so a row
 * created since holds only the column's default.
 *
 * This drops each such column once its dropping migration is recorded, and
 * only when every row holds NULL or the default the add-column migration
 * gave it. A column holding anything else is left alone and logged: no data
 * is thrown away to tidy up.
 *
 * Migration ID: drop-resurrected-columns-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  getSQLiteTableColumns,
} from '../lib/database-utils';
import { isMigrationRecordedIn } from '../lib/ledger-read';

const MIGRATION_ID = 'drop-resurrected-columns-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

interface ResurrectedColumn {
  table: string;
  column: string;
  /** The migration that dropped it the first time. */
  droppedBy: string;
  /** The default its add-column migration declared, as a SQL literal; null for none. */
  addedDefault: string | null;
}

/** Frozen: the columns #746 and #762 found coming back, with their add-column defaults. */
const RESURRECTED_COLUMNS: readonly ResurrectedColumn[] = [
  { table: 'characters', column: 'aliases', droppedBy: 'cutover-characters-to-vault-v1', addedDefault: `'[]'` },
  { table: 'characters', column: 'pronouns', droppedBy: 'cutover-characters-to-vault-v1', addedDefault: null },
  { table: 'characters', column: 'clothingRecords', droppedBy: 'cutover-characters-to-vault-v1', addedDefault: `'[]'` },
  {
    table: 'characters',
    column: 'readPropertiesFromDocumentStore',
    droppedBy: 'cutover-characters-to-vault-v1',
    addedDefault: null,
  },
  { table: 'characters', column: 'identity', droppedBy: 'cutover-characters-to-vault-v1', addedDefault: null },
  { table: 'characters', column: 'manifesto', droppedBy: 'cutover-characters-to-vault-v1', addedDefault: null },
  { table: 'chats', column: 'renderedMarkdown', droppedBy: 'drop-chat-rendered-markdown-v1', addedDefault: null },
];

const DROPPERS = [...new Set(RESURRECTED_COLUMNS.map((c) => c.droppedBy))];

/** The listed columns present now whose first drop is recorded. */
function presentRetiredColumns(): ResurrectedColumn[] {
  const db = getSQLiteDatabase();
  const columnsByTable = new Map<string, Set<string>>();
  const present: ResurrectedColumn[] = [];
  for (const entry of RESURRECTED_COLUMNS) {
    if (!columnsByTable.has(entry.table)) {
      columnsByTable.set(
        entry.table,
        sqliteTableExists(entry.table)
          ? new Set(getSQLiteTableColumns(entry.table).map((c) => c.name))
          : new Set<string>(),
      );
    }
    if (!columnsByTable.get(entry.table)!.has(entry.column)) continue;
    // Before the first drop is recorded the column is the real one.
    if (!isMigrationRecordedIn(db, entry.droppedBy)) continue;
    present.push(entry);
  }
  return present;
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

export const dropResurrectedColumnsMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Drop empty characters and chats columns that an add-column migration put back after their drop',
  introducedInVersion: '4.20.0',
  dependsOn: DROPPERS,
  // A false is "not yet": a first drop is unrecorded (the character cutover
  // waits on start-up tasks). The runner keeps asking.
  skipMeansNotYet: true,
  // A failed drop waits for the next start rather than stopping this one.
  resumable: true,

  // Yes once every first drop is recorded, whether or not anything came
  // back, so the migration is recorded on every instance (a chain-built one
  // included); `run` drops what it finds.
  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    const db = getSQLiteDatabase();
    const recorded = DROPPERS.every((id) => isMigrationRecordedIn(db, id));
    logger.debug('Checking for columns that came back after their drop', {
      context: LOG_CONTEXT,
      firstDropsRecorded: recorded,
      columns: recorded ? presentRetiredColumns().map((c) => `${c.table}.${c.column}`) : [],
    });
    return recorded;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    try {
      const db = getSQLiteDatabase();
      const present = presentRetiredColumns();
      const dropped: string[] = [];
      const kept: Array<{ column: string; rows: number }> = [];

      db.transaction(() => {
        for (const entry of present) {
          const holdsDefault =
            entry.addedDefault === null
              ? `"${entry.column}" IS NULL`
              : `("${entry.column}" IS NULL OR "${entry.column}" = ${entry.addedDefault})`;
          const { n } = db
            .prepare(`SELECT COUNT(*) AS n FROM "${entry.table}" WHERE NOT ${holdsDefault}`)
            .get() as { n: number };
          const name = `${entry.table}.${entry.column}`;
          if (n > 0) {
            kept.push({ column: name, rows: n });
            continue;
          }
          // No index, trigger or view names these columns (the generated
          // indexes are on id, userId and createdAt), so DROP COLUMN is enough.
          db.exec(`ALTER TABLE "${entry.table}" DROP COLUMN "${entry.column}"`);
          dropped.push(name);
        }
      })();

      if (kept.length > 0) {
        logger.warn('Columns that came back after their drop hold values; leaving them alone', {
          context: LOG_CONTEXT,
          kept,
        });
      }
      logger.info('Dropped columns that came back after their drop', {
        context: LOG_CONTEXT,
        dropped,
        kept: kept.map((k) => k.column),
      });

      const keptNote = kept.length > 0 ? `; left ${kept.map((k) => k.column).join(', ')} (holds values)` : '';
      return result(startTime, {
        success: true,
        itemsAffected: dropped.length,
        message: `Dropped ${dropped.length} column(s) that came back after their drop${dropped.length > 0 ? `: ${dropped.join(', ')}` : ''}${keptNote}`,
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to drop columns that came back after their drop', {
        context: LOG_CONTEXT,
        error: errorMessage,
      });
      return result(startTime, {
        success: false,
        itemsAffected: 0,
        message: 'Failed to drop columns that came back after their drop',
        error: errorMessage,
      });
    }
  },
};
