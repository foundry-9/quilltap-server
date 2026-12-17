/**
 * Migration: Restructure File Storage — Cleanup Pass
 *
 * Handles edge cases the initial restructure migration missed:
 *
 * 1. Category-based storage keys (IMAGE/, ATTACHMENT/, REPORT/, etc.)
 *    that don't start with "users/" but still need migration
 * 2. Old thumbnail files stored alongside regular files in the users/
 *    tree (with _thumb_ naming pattern), not in a dedicated thumbnails/ dir
 * 3. .DS_Store files on macOS preventing empty directory cleanup
 * 4. Remaining files under users/ that didn't have matching DB records
 *
 * Step 4 used to delete every file still under users/, on the assumption that
 * each was a leftover copy of something already moved. Nothing checked that:
 * a file the first pass could not move, or one no `files` row ever pointed
 * at, was deleted with the rest (#743). Now a file a row still points at is
 * left where it is, and anything else is moved, not deleted, into
 * `_legacy_users_leftovers/` at the top of the files directory, keeping its
 * path, where the stray-files survey can see it.
 *
 * The `files` table is the legacy data this cleans up after. Once it is gone
 * the migration has nothing to do, whatever directories exist.
 *
 * Migration ID: restructure-file-storage-cleanup-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import fsSync from 'fs';
import fsPromises from 'fs/promises';
import path from 'path';
import { getFilesDir } from '../../lib/paths';
import { safeFilename } from '../lib/safe-filename';
import { reportProgress } from '../lib/progress';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  querySQLite,
  sqliteTableExists,
} from '../lib/database-utils';

// ============================================================================
// Constants
// ============================================================================

/**
 * Known legacy category-based directory names.
 */
const LEGACY_CATEGORY_DIRS = [
  'IMAGE', 'ATTACHMENT', 'DOCUMENT', 'REPORT', 'AUDIO', 'VIDEO',
  'image', 'attachment', 'document', 'report', 'audio', 'video',
];

/** Pattern matching thumbnail filenames: {uuid}_thumb_{size}_{uuid}_{size}.webp */
const THUMB_PATTERN = /_thumb_\d+_/;

/** Where files left under users/ that no row points at are set aside. */
export const LEFTOVERS_DIR_NAME = '_legacy_users_leftovers';

/** Files we should delete silently during cleanup */
const JUNK_PATTERN = /\.(meta\.json|DS_Store)$/;

// ============================================================================
// Types
// ============================================================================

interface FileRecord {
  id: string;
  storageKey: string;
  originalFilename: string;
  projectId: string | null;
  folderPath: string | null;
}

// ============================================================================
// Helpers
// ============================================================================

function buildNewStorageKey(
  filename: string,
  projectId: string | null,
  folderPath: string | null | undefined
): string {
  const safe = safeFilename(filename);
  const projectPath = projectId ? projectId : '_general';
  const folder = folderPath ? folderPath.replace(/^\/+|\/+$/g, '') : '';

  const pathParts = [projectPath];
  if (folder) {
    pathParts.push(folder);
  }

  return `${pathParts.join('/')}/${safe}`;
}

async function resolveCollisionFreeKey(
  filesDir: string,
  baseKey: string
): Promise<string> {
  const targetPath = path.join(filesDir, baseKey);

  try {
    await fsPromises.access(targetPath);
  } catch {
    return baseKey;
  }

  const dotIndex = baseKey.lastIndexOf('.');
  for (let attempt = 2; attempt <= 999; attempt++) {
    let suffixed: string;
    if (dotIndex > 0) {
      suffixed = `${baseKey.slice(0, dotIndex)} (${attempt})${baseKey.slice(dotIndex)}`;
    } else {
      suffixed = `${baseKey} (${attempt})`;
    }

    try {
      await fsPromises.access(path.join(filesDir, suffixed));
    } catch {
      return suffixed;
    }
  }

  const ts = Date.now();
  if (dotIndex > 0) {
    return `${baseKey.slice(0, dotIndex)}_${ts}${baseKey.slice(dotIndex)}`;
  }
  return `${baseKey}_${ts}`;
}

/**
 * Recursively collect all files in a directory tree.
 */
async function collectFilesRecursively(dir: string, relativeTo: string): Promise<Array<{
  absolutePath: string;
  relativePath: string;
  name: string;
}>> {
  const results: Array<{ absolutePath: string; relativePath: string; name: string }> = [];
  let entries: fsSync.Dirent[];
  try {
    entries = await fsPromises.readdir(dir, { withFileTypes: true });
  } catch {
    return results;
  }

  let seenEntries = 0;
  for (const entry of entries) {
    reportProgress(++seenEntries, entries.length, 'folder entries');
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const children = await collectFilesRecursively(entryPath, relativeTo);
      results.push(...children);
    } else if (entry.isFile()) {
      results.push({
        absolutePath: entryPath,
        relativePath: path.relative(relativeTo, entryPath),
        name: entry.name,
      });
    }
  }

  return results;
}

/**
 * Walk a directory tree bottom-up, removing empty directories.
 */
async function cleanEmptyTree(dir: string): Promise<boolean> {
  let entries: fsSync.Dirent[];
  try {
    entries = await fsPromises.readdir(dir, { withFileTypes: true });
  } catch {
    return false;
  }

  let seenTreeEntries = 0;
  for (const entry of entries) {
    reportProgress(++seenTreeEntries, entries.length, 'folder entries');
    if (entry.isDirectory()) {
      await cleanEmptyTree(path.join(dir, entry.name));
    }
  }

  // Re-read after cleaning children
  try {
    entries = await fsPromises.readdir(dir, { withFileTypes: true });
  } catch {
    return false;
  }

  if (entries.length === 0) {
    try {
      await fsPromises.rmdir(dir);
      return true;
    } catch {
      return false;
    }
  }

  return false;
}

// ============================================================================
// shouldRun check
// ============================================================================

async function checkNeedsRun(filesDir: string): Promise<boolean> {
  // Without the `files` table there is no legacy layout to clean up after,
  // and a directory that merely has one of the old names is not ours (#743).
  if (!isSQLiteBackend() || !sqliteTableExists('files')) {
    return false;
  }

  // Check for users/ directory
  if (fsSync.existsSync(path.join(filesDir, 'users'))) {
    return true;
  }

  // Check for legacy category directories
  for (const cat of LEGACY_CATEGORY_DIRS) {
    if (fsSync.existsSync(path.join(filesDir, cat))) {
      return true;
    }
  }

  // Check for .meta.json files in _thumbnails/
  const thumbsDir = path.join(filesDir, '_thumbnails');
  if (fsSync.existsSync(thumbsDir)) {
    try {
      const entries = fsSync.readdirSync(thumbsDir);
      if (entries.some(e => e.endsWith('.meta.json'))) {
        return true;
      }
    } catch {
      // Non-fatal
    }
  }

  // Check for category-based DB records
  if (isSQLiteBackend() && sqliteTableExists('files')) {
    const conditions = LEGACY_CATEGORY_DIRS.map(c => `storageKey LIKE '${c}/%'`).join(' OR ');
    const rows = querySQLite<{ count: number }>(
      `SELECT COUNT(*) AS count FROM files WHERE ${conditions}`
    );
    if ((rows[0]?.count ?? 0) > 0) {
      return true;
    }
  }

  return false;
}

// ============================================================================
// Migration
// ============================================================================

export const restructureFileStorageCleanupMigration: Migration = {
  id: 'restructure-file-storage-cleanup-v1',
  description:
    'Clean up remaining legacy file storage artifacts: category dirs, orphaned thumbnails, .DS_Store files',
  introducedInVersion: '3.2.0',
  dependsOn: ['restructure-file-storage-v1'],

  async shouldRun(): Promise<boolean> {
    const filesDir = getFilesDir();
    return checkNeedsRun(filesDir);
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    // Database write failures: these fail the migration.
    const errors: string[] = [];
    // Files that could not be copied: logged, left at their old key (#735).
    const skipped: string[] = [];
    let filesRelocated = 0;
    let thumbnailsMoved = 0;
    let junkFilesRemoved = 0;
    let leftoversSetAside = 0;
    let leftoversKept = 0;
    let dbRecordsUpdated = 0;

    const filesDir = getFilesDir();

    logger.info('Starting file storage cleanup migration', {
      context: 'migration.restructure-file-storage-cleanup',
      filesDir,
    });

    // ------------------------------------------------------------------
    // Step 1: Migrate category-based storage keys in DB
    // ------------------------------------------------------------------

    if (isSQLiteBackend() && sqliteTableExists('files')) {
      const conditions = LEGACY_CATEGORY_DIRS.map(c => `storageKey LIKE '${c}/%'`).join(' OR ');
      const categoryRecords = querySQLite<FileRecord>(
        `SELECT id, storageKey, originalFilename, projectId, folderPath
         FROM files WHERE ${conditions}`
      );

      if (categoryRecords.length > 0) {
        logger.info('Found file records with category-based storageKeys', {
          context: 'migration.restructure-file-storage-cleanup',
          count: categoryRecords.length,
        });

        const db = getSQLiteDatabase();
        const updateStmt = db.prepare(
          `UPDATE files SET storageKey = ?, updatedAt = ? WHERE id = ?`
        );

        const dbUpdates: Array<{ id: string; newKey: string; oldKey: string }> = [];

        let relocated = 0;
        for (const record of categoryRecords) {
          reportProgress(++relocated, categoryRecords.length, 'legacy files');
          try {
            const filenameForKey = record.originalFilename || path.basename(record.storageKey);
            const baseNewKey = buildNewStorageKey(
              filenameForKey,
              record.projectId,
              record.folderPath
            );
            const newKey = await resolveCollisionFreeKey(filesDir, baseNewKey);

            const oldPhysicalPath = path.join(filesDir, record.storageKey);
            const newPhysicalPath = path.join(filesDir, newKey);

            if (fsSync.existsSync(oldPhysicalPath)) {
              await fsPromises.mkdir(path.dirname(newPhysicalPath), { recursive: true });
              await fsPromises.copyFile(oldPhysicalPath, newPhysicalPath);
              filesRelocated++;

              logger.debug('Copied category file to new location', {
                context: 'migration.restructure-file-storage-cleanup',
                fileId: record.id,
                from: record.storageKey,
                to: newKey,
              });
            }

            dbUpdates.push({ id: record.id, newKey, oldKey: record.storageKey });
          } catch (err) {
            // The row keeps its old key and the bytes stay where they are.
            const msg = err instanceof Error ? err.message : String(err);
            skipped.push(`Category file ${record.id}: ${msg}`);
            logger.warn('Could not relocate category file; leaving it at its old key', {
              context: 'migration.restructure-file-storage-cleanup',
              fileId: record.id,
              storageKey: record.storageKey,
              error: msg,
            });
          }
        }

        if (dbUpdates.length > 0) {
          const now = new Date().toISOString();
          try {
            const runTransaction = db.transaction(() => {
              for (const { id, newKey } of dbUpdates) {
                updateStmt.run(newKey, now, id);
                dbRecordsUpdated++;
              }
            });
            runTransaction();

            // Delete old files after DB commit
            let cleared = 0;
            for (const { oldKey } of dbUpdates) {
              reportProgress(++cleared, dbUpdates.length, 'old legacy files');
              const oldPath = path.join(filesDir, oldKey);
              try {
                if (fsSync.existsSync(oldPath)) {
                  await fsPromises.unlink(oldPath);
                }
              } catch {
                // Non-fatal
              }
            }
          } catch (txErr) {
            const msg = txErr instanceof Error ? txErr.message : String(txErr);
            errors.push(`Category DB transaction failed: ${msg}`);
          }
        }
      }
    }

    // ------------------------------------------------------------------
    // Step 2: Move thumbnail files from users/ tree to _thumbnails/
    // ------------------------------------------------------------------

    const usersDir = path.join(filesDir, 'users');
    const newThumbsDir = path.join(filesDir, '_thumbnails');

    if (fsSync.existsSync(usersDir)) {
      const allUsersFiles = await collectFilesRecursively(usersDir, usersDir);

      let sorted = 0;
      for (const file of allUsersFiles) {
        reportProgress(++sorted, allUsersFiles.length, 'leftover files');
        // Check if it's a thumbnail (in a thumbnails/ dir or matching _thumb_ pattern)
        const inThumbsDir = file.relativePath.includes('/thumbnails/');
        const isThumbFile = THUMB_PATTERN.test(file.name);

        if (inThumbsDir || isThumbFile) {
          const destPath = path.join(newThumbsDir, file.name);
          try {
            await fsPromises.mkdir(newThumbsDir, { recursive: true });
            if (!fsSync.existsSync(destPath)) {
              await fsPromises.copyFile(file.absolutePath, destPath);
            }
            await fsPromises.unlink(file.absolutePath);
            thumbnailsMoved++;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            logger.warn('Failed to move thumbnail', {
              context: 'migration.restructure-file-storage-cleanup',
              name: file.name,
              error: msg,
            });
          }
        }
      }
    }

    // ------------------------------------------------------------------
    // Step 3: Remove junk files (.DS_Store, .meta.json) from legacy dirs
    // ------------------------------------------------------------------

    const legacyDirs = [
      usersDir,
      newThumbsDir,
      ...LEGACY_CATEGORY_DIRS.map(c => path.join(filesDir, c)),
    ];

    let swept = 0;
    for (const legacyDir of legacyDirs) {
      reportProgress(++swept, legacyDirs.length, 'legacy folders');
      if (!fsSync.existsSync(legacyDir)) continue;

      const files = await collectFilesRecursively(legacyDir, legacyDir);
      let checked = 0;
      for (const file of files) {
        reportProgress(++checked, files.length, 'files');
        if (JUNK_PATTERN.test(file.name)) {
          try {
            await fsPromises.unlink(file.absolutePath);
            junkFilesRemoved++;
          } catch {
            // Non-fatal
          }
        }
      }
    }

    // ------------------------------------------------------------------
    // Step 4: Set aside what is still under users/
    // ------------------------------------------------------------------

    if (fsSync.existsSync(usersDir)) {
      const remainingFiles = await collectFilesRecursively(usersDir, usersDir);
      const leftoversDir = path.join(filesDir, LEFTOVERS_DIR_NAME);
      const pointedAtStmt =
        isSQLiteBackend() && sqliteTableExists('files')
          ? getSQLiteDatabase().prepare(`SELECT 1 FROM files WHERE storageKey = ?`)
          : null;

      let handled = 0;
      for (const file of remainingFiles) {
        reportProgress(++handled, remainingFiles.length, 'leftover files');
        const relativePosix = file.relativePath.split(path.sep).join('/');

        // A row still points here: the first pass could not move this file.
        // It is the only copy, and the row is how the app finds it.
        if (pointedAtStmt?.get(`users/${relativePosix}`)) {
          leftoversKept++;
          logger.info('A file record still points into users/; leaving the file in place', {
            context: 'migration.restructure-file-storage-cleanup',
            path: file.relativePath,
          });
          continue;
        }

        // No row points here. It may be a leftover copy, or the only copy of
        // something that never had a row; nothing here can tell, so it is
        // moved aside rather than deleted.
        const destination = path.join(leftoversDir, file.relativePath);
        try {
          await fsPromises.mkdir(path.dirname(destination), { recursive: true });
          await fsPromises.rename(file.absolutePath, destination);
          leftoversSetAside++;

          logger.debug('Set aside leftover file from users/ tree', {
            context: 'migration.restructure-file-storage-cleanup',
            path: file.relativePath,
            movedTo: path.join(LEFTOVERS_DIR_NAME, file.relativePath),
          });
        } catch (err) {
          // Non-fatal: the file stays where it is.
          logger.warn('Could not set aside leftover file from users/ tree', {
            context: 'migration.restructure-file-storage-cleanup',
            path: file.relativePath,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (leftoversSetAside > 0) {
        logger.warn('Files under users/ that no file record points at were set aside, not deleted', {
          context: 'migration.restructure-file-storage-cleanup',
          count: leftoversSetAside,
          directory: leftoversDir,
        });
      }
    }

    // ------------------------------------------------------------------
    // Step 5: Clean up empty directories
    // ------------------------------------------------------------------

    // Clean users/ tree
    if (fsSync.existsSync(usersDir)) {
      await cleanEmptyTree(usersDir);
      if (!fsSync.existsSync(usersDir)) {
        logger.info('Removed legacy users/ directory tree', {
          context: 'migration.restructure-file-storage-cleanup',
        });
      }
    }

    // Clean legacy category directories
    let treesCleaned = 0;
    for (const cat of LEGACY_CATEGORY_DIRS) {
      reportProgress(++treesCleaned, LEGACY_CATEGORY_DIRS.length, 'legacy folders');
      const catDir = path.join(filesDir, cat);
      if (fsSync.existsSync(catDir)) {
        await cleanEmptyTree(catDir);
        if (!fsSync.existsSync(catDir)) {
          logger.info('Removed legacy category directory', {
            context: 'migration.restructure-file-storage-cleanup',
            category: cat,
          });
        }
      }
    }

    // ------------------------------------------------------------------
    // Summary
    // ------------------------------------------------------------------

    const success = errors.length === 0;
    const durationMs = Date.now() - startTime;
    const itemsAffected =
      filesRelocated + thumbnailsMoved + junkFilesRemoved + dbRecordsUpdated + leftoversSetAside;

    logger.info('File storage cleanup migration completed', {
      context: 'migration.restructure-file-storage-cleanup',
      success,
      filesRelocated,
      thumbnailsMoved,
      junkFilesRemoved,
      dbRecordsUpdated,
      leftoversSetAside,
      leftoversKept,
      errorCount: errors.length,
      skippedCount: skipped.length,
      durationMs,
    });

    return {
      id: 'restructure-file-storage-cleanup-v1',
      success,
      itemsAffected,
      message: success
        ? `Cleaned up file storage: ${filesRelocated} file(s) relocated, ` +
          `${thumbnailsMoved} thumbnail(s) moved, ${junkFilesRemoved} junk file(s) removed, ` +
          `${dbRecordsUpdated} DB record(s) updated` +
          (leftoversSetAside > 0
            ? `; ${leftoversSetAside} unclaimed file(s) under users/ set aside in ${LEFTOVERS_DIR_NAME}/`
            : '') +
          (leftoversKept > 0 ? `; ${leftoversKept} file(s) under users/ still in use, left in place` : '') +
          (skipped.length > 0
            ? `; ${skipped.length} file(s) could not be moved and keep their old key (${skipped.join('; ')})`
            : '')
        : `Cleanup completed with ${errors.length} error(s): ` +
          `${filesRelocated} file(s) relocated, ${junkFilesRemoved} junk file(s) removed`,
      error: errors.length > 0 ? errors.join('; ') : undefined,
      durationMs,
      timestamp: new Date().toISOString(),
    };
  },
};
