/**
 * Copying an open database to a file.
 *
 * {@link snapshotDatabase} is the one function that does it: the daily backups
 * and the `snapshot` action (`physical-backup.ts`) call it, and any other copy
 * the server makes of one of its databases does too.
 *
 * The copy is made by the server and by nobody beside it. With a rollback
 * journal (the default) a reader keeps every writer out, so a copy made by
 * another process makes this one's saves wait on its only thread and fail
 * after five seconds. Made here, a save simply comes after the copy.
 *
 * @module lib/database/backends/sqlite/snapshot
 */

import Database, { type Database as DatabaseType } from 'better-sqlite3';
import fs from 'fs';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { getLLMLogsDatabasePath, getMountIndexDatabasePath, getSQLiteDatabasePath } from '@/lib/paths';
import { isJobChild } from '@/lib/process/runtime';
import {
  LLM_LOGS_CONNECTION,
  MAIN_DATABASE_CONNECTION,
  MOUNT_INDEX_CONNECTION,
  prepareConnection,
  type ConnectionSpec,
} from './prepare-connection';

const moduleLogger = logger.child({ module: 'database:snapshot' });

/** The databases a snapshot can be made of, in the order a set of them is copied. */
export const SNAPSHOT_DATABASES = ['main', 'llm-logs', 'mount-index'] as const;

export type SnapshotDatabaseName = (typeof SNAPSHOT_DATABASES)[number];

const SOURCES: Record<SnapshotDatabaseName, { path: () => string; connection: ConnectionSpec }> = {
  main: { path: getSQLiteDatabasePath, connection: MAIN_DATABASE_CONNECTION },
  'llm-logs': { path: getLLMLogsDatabasePath, connection: LLM_LOGS_CONNECTION },
  'mount-index': { path: getMountIndexDatabasePath, connection: MOUNT_INDEX_CONNECTION },
};

/**
 * What a copy is called until it is whole. A process that dies half-way leaves
 * a file with this ending, and never half a database under a backup's name.
 */
export const PARTIAL_SNAPSHOT_SUFFIX = '.partial';

/** Everything SQLite may leave of a partial copy: the file, and the journal it was being written with. */
export const PARTIAL_SNAPSHOT_ENDINGS: readonly string[] = [
  PARTIAL_SNAPSHOT_SUFFIX,
  `${PARTIAL_SNAPSHOT_SUFFIX}-journal`,
];

/** Where a database's file is. */
export function snapshotSourcePath(which: SnapshotDatabaseName): string {
  return SOURCES[which].path();
}

export interface SnapshotResult {
  sizeBytes: number;
  durationMs: number;
}

/**
 * Copy one database, as it was last committed, to a new file at `destPath`.
 *
 * - **How:** `VACUUM INTO` on a read-only connection of its own, so it works
 *   beside a transaction open on the server's handle, whose changes are left
 *   out. The exception is one so large that it is already writing to the file:
 *   that fails with "database is locked" after five seconds. Commits still in
 *   a write-ahead log are included, and the copy is encrypted with the same
 *   key. The driver's `.backup()` makes an unkeyed target, which an encrypted
 *   source refuses.
 * - **After a crash:** a read-only connection cannot roll back the journal a
 *   killed process left. The database is then opened once for writing, which
 *   does that, and copied after it.
 * - **Synchronous:** the process does nothing else until the copy is written.
 *   A caller with several to make lets the event loop turn between them.
 * - **Whole or not at all:** written beside its place and then renamed. A
 *   failure leaves no file and is thrown.
 * - **Not checked here:** whether there is room for the copy, and whether the
 *   copy is sound. A caller that will rely on it asks both.
 *
 * `destPath` is the server's own choice, built from `lib/paths.ts`: never pass
 * on a path that came with a request.
 *
 * @throws when `destPath` exists, the source is missing or does not open with
 *   the key, the copy fails, or this is the job child.
 */
export function snapshotDatabase(which: SnapshotDatabaseName, destPath: string): SnapshotResult {
  if (isJobChild()) {
    throw new Error('The job child does not copy databases; the server does');
  }
  if (fs.existsSync(destPath)) {
    throw new Error(`Cannot write a database snapshot: ${destPath} already exists`);
  }

  const source = SOURCES[which];
  const partialPath = `${destPath}${PARTIAL_SNAPSHOT_SUFFIX}`;
  const startedAt = performance.now();
  moduleLogger.debug('Copying a database', { database: which, destination: destPath });

  try {
    try {
      copyInto(source, destPath);
    } catch (error) {
      if (!needsRecovery(error)) throw error;
      moduleLogger.warn('A database was left half-written by a process that ended; rolling it back before the copy', {
        database: which,
        error: getErrorMessage(error),
      });
      withConnection(source, false, () => {}); // reading page 1 rolls it back
      copyInto(source, destPath);
    }
    const sizeBytes = fs.statSync(partialPath).size;
    fs.renameSync(partialPath, destPath);

    const durationMs = Math.round(performance.now() - startedAt);
    // The server answered nothing for this long.
    moduleLogger.info('Database copied', { database: which, path: destPath, sizeBytes, durationMs });
    return { sizeBytes, durationMs };
  } catch (error) {
    moduleLogger.debug('A database could not be copied', {
      database: which,
      destination: destPath,
      error: getErrorMessage(error),
    });
    removePartialAfterFailure(destPath);
    throw error;
  }
}

type SnapshotSource = (typeof SOURCES)[SnapshotDatabaseName];

/** Open the source, keyed and with its first page read, for `work` alone. */
function withConnection(source: SnapshotSource, readonly: boolean, work: (db: DatabaseType) => void): void {
  const db = new Database(source.path(), { readonly, fileMustExist: true, timeout: 5000 });
  try {
    prepareConnection(db, source.connection);
    work(db);
  } finally {
    db.close();
  }
}

/** Write the partial copy, over whatever an earlier one left there. */
function copyInto(source: SnapshotSource, destPath: string): void {
  removePartial(destPath);
  const target = `${destPath}${PARTIAL_SNAPSHOT_SUFFIX}`.replace(/'/g, "''");
  withConnection(source, true, (db) => { db.exec(`VACUUM INTO '${target}'`); });
}

/**
 * Whether a read failed because the file must first be put right by somebody
 * who may write: `SQLITE_READONLY_ROLLBACK` for a rollback journal,
 * `SQLITE_READONLY_RECOVERY` for a write-ahead log.
 */
function needsRecovery(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'SQLITE_READONLY_ROLLBACK' || code === 'SQLITE_READONLY_RECOVERY';
}

function removePartial(destPath: string): void {
  for (const ending of PARTIAL_SNAPSHOT_ENDINGS) fs.rmSync(`${destPath}${ending}`, { force: true });
}

/** Never throws, so that the caller gets the copy's own error. */
function removePartialAfterFailure(destPath: string): void {
  try {
    removePartial(destPath);
  } catch (error) {
    moduleLogger.error('Failed to clean up a partial database copy', {
      path: destPath,
      error: getErrorMessage(error),
    });
  }
}
