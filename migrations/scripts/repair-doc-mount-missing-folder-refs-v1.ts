/**
 * Migration: Point links and folders at a folder row that exists
 *
 * In an autonomous room, a folder deleted in the turn that moved a file into it
 * left the file's link naming a folder row that was gone (#1110). The file
 * could still be read and listed, but its folder could not be renamed, and the
 * "is this folder empty" check no longer counted the file. A subfolder made in
 * such a folder could keep a missing parent in the same way.
 *
 * `repair-doc-mount-file-link-folderids-v1` looks only for a NULL `folderId`,
 * and has long since run. This one takes the rows whose folder is missing, and
 * finds each its folder from its own path, making the folder when there is none.
 * Rows whose folder exists are left alone. Running it twice changes nothing.
 *
 * Migration ID: repair-doc-mount-missing-folder-refs-v1
 */

import * as posixPath from 'path/posix';
import type { Database as DatabaseType } from 'better-sqlite3';
import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import {
  ensureFolderPathSync,
  FOLDER_FIND_SQL,
  FOLDER_INSERT_SQL,
  openMountIndexDb,
  tableExists,
} from './repair-doc-mount-file-link-folderids';

const MIGRATION_ID = 'repair-doc-mount-missing-folder-refs-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

const FOLDERS_WITHOUT_PARENT_SQL = `
  SELECT id, mountPointId, path FROM doc_mount_folders AS f
   WHERE f.parentId IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM doc_mount_folders AS p WHERE p.id = f.parentId)
   ORDER BY f.mountPointId, f.path`;

const LINKS_WITHOUT_FOLDER_SQL = `
  SELECT id, mountPointId, relativePath AS path FROM doc_mount_file_links AS l
   WHERE l.folderId IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM doc_mount_folders AS f WHERE f.id = l.folderId)
   ORDER BY l.mountPointId, l.relativePath`;

interface MisfiledRow {
  id: string;
  mountPointId: string;
  path: string;
}

/** Repair every row in `db` that names a missing folder; exported for its test. */
export function repairMissingFolderRefs(db: DatabaseType): { folders: number; links: number; skipped: number } {
  const find = db.prepare(FOLDER_FIND_SQL);
  const insert = db.prepare(FOLDER_INSERT_SQL);
  const now = new Date().toISOString();
  const counts = { folders: 0, links: 0, skipped: 0 };

  const refile = (rows: MisfiledRow[], updateSql: string, count: 'folders' | 'links'): void => {
    const update = db.prepare(updateSql);
    rows.forEach((row, index) => {
      try {
        const folderId = ensureFolderPathSync(db, find, insert, row.mountPointId, posixPath.dirname(row.path), now);
        update.run(folderId, now, row.id);
        counts[count]++;
      } catch (error) {
        // One row that cannot be filed must not stop start-up; it stays as it was.
        counts.skipped++;
        logger.warn('Could not find a folder for a row whose folder is missing; left as it is', {
          context: LOG_CONTEXT,
          kind: count,
          id: row.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      reportProgress(index + 1, rows.length, count);
    });
  };

  db.transaction(() => {
    // Folders first, so a link's folder is found under a parent that is there.
    refile(
      db.prepare(FOLDERS_WITHOUT_PARENT_SQL).all() as MisfiledRow[],
      'UPDATE doc_mount_folders SET parentId = ?, updatedAt = ? WHERE id = ?',
      'folders',
    );
    refile(
      db.prepare(LINKS_WITHOUT_FOLDER_SQL).all() as MisfiledRow[],
      'UPDATE doc_mount_file_links SET folderId = ?, updatedAt = ? WHERE id = ?',
      'links',
    );
  })();
  return counts;
}

/** Whether any row in `db` names a missing folder; exported for its test. */
export function hasMissingFolderRefs(db: DatabaseType): boolean {
  if (!tableExists(db, 'doc_mount_file_links') || !tableExists(db, 'doc_mount_folders')) return false;
  return [FOLDERS_WITHOUT_PARENT_SQL, LINKS_WITHOUT_FOLDER_SQL]
    .some((sql) => db.prepare(`${sql} LIMIT 1`).get() !== undefined);
}

export const repairDocMountMissingFolderRefsMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Re-file document-store links and folders whose folder row no longer exists, by their own path',
  introducedInVersion: '5.0.2',
  dependsOn: ['repair-doc-mount-file-link-folderids-v1'],

  async shouldRun(): Promise<boolean> {
    const db = openMountIndexDb();
    if (!db) return false;
    try {
      return hasMissingFolderRefs(db);
    } finally {
      db.close();
    }
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    const db = openMountIndexDb();
    try {
      const { folders, links, skipped } = db ? repairMissingFolderRefs(db) : { folders: 0, links: 0, skipped: 0 };
      logger.info('Re-filed rows whose folder was missing', { context: LOG_CONTEXT, folders, links, skipped });
      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: folders + links,
        message: `Re-filed ${links} links and ${folders} folders whose folder was missing; left ${skipped}`,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to re-file rows whose folder was missing', { context: LOG_CONTEXT, error: errorMessage });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: `Failed to re-file rows whose folder was missing: ${errorMessage}`,
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } finally {
      db?.close();
    }
  },
};
