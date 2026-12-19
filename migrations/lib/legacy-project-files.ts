/**
 * Shared pieces of the two migrations that import a legacy project directory
 * (`<filesDir>/<projectId>/`) into a database-backed document store:
 * `convert-project-files-to-document-stores-v1` and
 * `reabsorb-leftover-project-files-v1`.
 *
 * Both write the mount index in its pre-4.5 shape, where `doc_mount_files`,
 * `doc_mount_documents` and `doc_mount_blobs` are keyed by `mountPointId` and
 * `relativePath`. `add-doc-mount-file-links-v1` splits content from links, and
 * after it those statements cannot work: an index on
 * `doc_mount_files (mountPointId, relativePath)` fails on the missing column.
 * A legacy project directory can still appear on a current instance, so both
 * migrations ask here first and stand down once the split has happened
 * (#726).
 *
 * @module migrations/lib/legacy-project-files
 */

import fsPromises from 'fs/promises';
import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import { getSQLiteDatabase, openMountIndexDbIfPresent } from './database-utils';
import { isMigrationRecordedIn } from './ledger-read';
import { logger } from './logger';

const CONTENT_SPLIT_MIGRATION_ID = 'add-doc-mount-file-links-v1';

/** Whether the mount index already holds its content tables in the split (4.5+) shape. */
export function mountIndexIsSplit(db: DatabaseType): boolean {
  const has = (name: string): boolean =>
    db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name) !== undefined;
  if (has('doc_mount_file_links')) return true;
  for (const table of ['doc_mount_files', 'doc_mount_blobs']) {
    if (!has(table)) continue;
    const columns = db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>;
    if (!columns.some((c) => c.name === 'mountPointId')) return true;
  }
  return false;
}

/**
 * False once the mount index is split, or the split is recorded: the legacy
 * project-directory imports can no longer write it. The reason is logged at
 * debug.
 */
export function legacyProjectImportCanRun(logContext: string): boolean {
  if (isMigrationRecordedIn(getSQLiteDatabase(), CONTENT_SPLIT_MIGRATION_ID)) {
    logger.debug('The mount-index content split is recorded; the legacy project import stands down', {
      context: logContext,
    });
    return false;
  }
  const mountDb = openMountIndexDbIfPresent();
  if (!mountDb) return true;
  try {
    if (mountIndexIsSplit(mountDb)) {
      logger.debug('The mount index is already split; the legacy project import stands down', {
        context: logContext,
      });
      return false;
    }
    return true;
  } finally {
    try { mountDb.close(); } catch { /* ignore */ }
  }
}

/**
 * The text of a file, or null when the bytes are not UTF-8 text that encodes
 * back to the same bytes. A Latin-1 or UTF-16 file decoded as UTF-8 comes out
 * with U+FFFD in place of what it said; such a file is kept as a blob, bytes
 * intact, instead.
 */
export function decodeUtf8Exactly(bytes: Buffer): string | null {
  const text = bytes.toString('utf-8');
  return Buffer.from(text, 'utf-8').equals(bytes) ? text : null;
}

export interface WalkedProjectFile {
  /** POSIX, no leading slash. */
  relativePath: string;
  absolutePath: string;
}

export interface ArchiveOutcome {
  /** Files now under the archive directory. */
  archived: number;
  /** Relative paths left where they were because the store does not hold them. */
  leftInPlace: string[];
}

/**
 * Move what was imported out of a legacy project directory and into its
 * archive directory.
 *
 * When every file was imported the directory is renamed whole, as it always
 * was. When some were not, only the imported files move: the rest stay in the
 * project directory, where the leftover re-absorb pass and the stray-files
 * survey still look. Archive directories are surveyed by nothing, so a file
 * that failed to import used to drop out of sight there.
 *
 * With nothing imported, nothing is moved and no archive directory is made.
 */
export async function archiveImportedFiles(
  projectDir: string,
  archiveDir: string,
  files: WalkedProjectFile[],
  wasImported: (relativePath: string) => boolean,
  logContext: string
): Promise<ArchiveOutcome> {
  const imported = files.filter((f) => wasImported(f.relativePath));
  const leftInPlace = files.filter((f) => !wasImported(f.relativePath)).map((f) => f.relativePath);

  if (leftInPlace.length === 0) {
    await fsPromises.rename(projectDir, archiveDir);
    return { archived: imported.length, leftInPlace };
  }

  let archived = 0;
  for (const file of imported) {
    const destination = path.join(archiveDir, ...file.relativePath.split('/'));
    await fsPromises.mkdir(path.dirname(destination), { recursive: true });
    await fsPromises.rename(file.absolutePath, destination);
    archived += 1;
  }
  logger.warn('Some project files were not imported; they stay in the project directory', {
    context: logContext,
    projectDir,
    archiveDir,
    archived,
    leftInPlace,
  });
  return { archived, leftInPlace };
}
