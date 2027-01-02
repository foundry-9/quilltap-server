/**
 * Whether the mount index file is the one the main database belongs with,
 * asked before anything could make a new one (refactor 5.1, S15.P22, #1690).
 *
 * The mount index holds every character's vault, the projects' and groups'
 * stores and the uploads. Without it a start would make an empty one, and the
 * instance would look as if nobody had ever used it. So start-up stops when
 * the main database names stores and the file
 *
 *   - is missing;
 *   - has no table in it; or
 *   - is one that a start before 5.1 made in the place of a missing file:
 *     characters who are not archived name their vaults, and the file holds
 *     nothing but stores that a start makes by itself (`holdsOnlyStandIns`).
 *     A restore that was cut short looks the same, so this case alone is
 *     passed over while one is marked as unfinished
 *     (`lib/instance-settings/unfinished-restore.ts`): the way out is to run
 *     the restore again, and that needs a server that starts.
 *
 * It goes on where the main database names nothing (a new instance, or one
 * from before there was a mount index: the migrations make the file), and
 * where the file has its tables and no store at all.
 *
 * Runs after the version guard, on the migration layer's connections.
 *
 * @module startup/mount-index-gate
 */

import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { databaseFileSize, holdsOnlyStandIns, readNamedStores } from '@/lib/database/backends/sqlite/mount-index-file';
import { getLLMLogsDatabasePath, getMountIndexDatabasePath } from '@/lib/paths';
import type { StartupFileProblem } from '@/lib/startup/startup-stops.types';

const log = logger.child({ module: 'startup:mount-index-gate' });

/**
 * What is wrong with the mount index file, or null when start-up may go on.
 * Makes nothing and writes no row.
 *
 * @throws when the main database, or the folder, cannot be read
 */
export async function findMountIndexProblem(): Promise<StartupFileProblem | null> {
  const { getSQLiteDatabase, openMountIndexDbIfPresent } = await import('@/migrations/lib/database-utils');
  // All of it before the file is looked into, whose own failures do not stop a start.
  const named = readNamedStores(getSQLiteDatabase());
  const { claims } = named;
  const filePath = getMountIndexDatabasePath();
  const size = databaseFileSize(filePath);
  log.debug('Checking the mount index file against the main database', { path: filePath, size, claims });

  if (!claims) return null;
  warnOfMissingLogs();

  const problem = (cause: StartupFileProblem['cause']): StartupFileProblem => ({
    file: 'mount-index', cause, fileName: path.basename(filePath), folder: path.dirname(filePath),
  });
  if (size === null) return problem('missing');
  if (size === 0) return problem('empty');

  let db: DatabaseType | null = null;
  try {
    db = openMountIndexDbIfPresent();
    if (!db) return problem('missing');
    const tables = db.prepare(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table'`).pluck().get() as number;
    if (tables === 0) return problem('empty');
    if (!holdsOnlyStandIns(named, db)) return null;
    if (!named.restoreUnfinished) return problem('empty');
    log.warn('The mount index holds no character\'s vault, and a restore has not ended; start-up goes on, so that it can be run again', {
      path: filePath,
    });
    return null;
  } catch (error) {
    // A file that does not open is not an empty one. What opens it next says what is wrong.
    log.warn('Could not look into the mount index file; start-up goes on', { path: filePath, error: getErrorMessage(error) });
    return null;
  } finally {
    db?.close();
  }
}

/** A new LLM logs file is made where one is missing. Only the earlier logs are lost by it. */
function warnOfMissingLogs(): void {
  const logsPath = getLLMLogsDatabasePath();
  if (databaseFileSize(logsPath) === null) {
    log.warn('The LLM logs database is not there; a new one is made, without the earlier logs', { path: logsPath });
  }
}
