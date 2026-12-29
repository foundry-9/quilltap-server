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
 * The repair itself is in `migrations/lib/missing-folder-refs.ts`: a backup
 * restore runs it too, since a restore runs no migrations (#1118).
 *
 * Migration ID: repair-doc-mount-missing-folder-refs-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import { hasMissingFolderRefs, repairMissingFolderRefs } from '../lib/missing-folder-refs';
import { refileMissingFolders } from '../lib/row-repairs/missing-folders';
import { openMountIndexDb } from './repair-doc-mount-file-link-folderids';

const MIGRATION_ID = 'repair-doc-mount-missing-folder-refs-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

export const repairDocMountMissingFolderRefsMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Re-file document-store links and folders whose folder row no longer exists, by their own path',
  introducedInVersion: '5.0.2',
  carriedRows: { repair: refileMissingFolders },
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
      const { folders, links, skipped } = db
        ? repairMissingFolderRefs(db, {
            stampUpdatedAt: true,
            // One row that cannot be filed must not stop start-up; it stays as it was.
            onSkipped: (kind, id, error) =>
              logger.warn('Could not find a folder for a row whose folder is missing; left as it is', {
                context: LOG_CONTEXT,
                kind,
                id,
                error: error instanceof Error ? error.message : String(error),
              }),
            onProgress: reportProgress,
          })
        : { folders: 0, links: 0, skipped: 0 };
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
