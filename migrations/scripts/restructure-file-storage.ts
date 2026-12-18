/**
 * Migration: Restructure File Storage
 *
 * Moves physical files from the old storage key layout to the new layout,
 * and updates the corresponding DB records.
 *
 * Old storage key format:
 *   users/{userId}/{projectId or '_general'}/{folderPath}/{fileId}_{sanitizedFilename}
 *
 * New storage key format:
 *   {projectId or '_general'}/{folderPath}/{safeFilename}
 *
 * Old thumbnail path:
 *   users/{userId}/thumbnails/{fileId}_{size}.webp
 *
 * New thumbnail path:
 *   _thumbnails/{fileId}_{size}.webp
 *
 * Also removes any legacy .meta.json sidecar files, and cleans up the
 * now-empty users/ directory tree once all files have been moved.
 *
 * Each file is handled on its own: copied, its row repointed, the old copy
 * removed. A file that cannot be copied (a name too long for the file
 * system, a directory where the file should be, a permission error) is
 * logged and skipped: its row keeps the old key and its bytes stay where
 * they are. Only a database write failure fails the migration. One bad row
 * used to fail it at every boot (#735).
 *
 * A run cut off after a copy and before its row was repointed leaves the
 * copy unclaimed; the next run recognises it (same bytes, no row pointing at
 * it) and uses it instead of copying again as `name (2).ext`.
 *
 * The `files` table is the legacy data this reads. Once it is gone the
 * migration has nothing to do, whatever directories exist (#743).
 *
 * Migration ID: restructure-file-storage-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import fsSync from 'fs';
import fsPromises from 'fs/promises';
import path from 'path';
import { createHash } from 'crypto';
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

/**
 * Parse an old-format storage key into its component parts.
 *
 * Old format: users/{userId}/{projectId or '_general'}/{folderPath...}/{fileId}_{sanitizedFilename}
 *
 * Returns null if the key does not match the old format.
 */
function parseOldStorageKey(storageKey: string): {
  userId: string;
  projectId: string | null;
  folderPath: string;
  fileId: string;
  sanitizedFilename: string;
} | null {
  // Must start with "users/"
  if (!storageKey.startsWith('users/')) {
    return null;
  }

  const parts = storageKey.split('/');
  // Minimum: users / userId / projectOrGeneral / fileId_filename
  if (parts.length < 4) {
    return null;
  }

  const userId = parts[1];
  const projectOrGeneral = parts[2];

  // The last segment is "{fileId}_{sanitizedFilename}"
  const lastSegment = parts[parts.length - 1];
  const underscoreIndex = lastSegment.indexOf('_');
  if (underscoreIndex < 0) {
    // Cannot parse fileId prefix — treat entire segment as filename
    return {
      userId,
      projectId: projectOrGeneral === '_general' ? null : projectOrGeneral,
      folderPath: parts.slice(3, parts.length - 1).join('/'),
      fileId: '',
      sanitizedFilename: lastSegment,
    };
  }

  const fileId = lastSegment.slice(0, underscoreIndex);
  const sanitizedFilename = lastSegment.slice(underscoreIndex + 1);

  // Intermediate segments (between projectOrGeneral and the filename) form the folder path
  const folderPath = parts.slice(3, parts.length - 1).join('/');

  return {
    userId,
    projectId: projectOrGeneral === '_general' ? null : projectOrGeneral,
    folderPath,
    fileId,
    sanitizedFilename,
  };
}

/**
 * Build the new storage key for a file.
 *
 * New format: {projectId or '_general'}/{folderPath}/{safeFilename}
 */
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

async function sha256OfFile(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of fsSync.createReadStream(filePath)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

/** Whether two files hold the same bytes (size first, then hash). */
async function sameBytes(a: string, b: string): Promise<boolean> {
  const [statA, statB] = await Promise.all([fsPromises.stat(a), fsPromises.stat(b)]);
  if (!statA.isFile() || !statB.isFile() || statA.size !== statB.size) return false;
  return (await sha256OfFile(a)) === (await sha256OfFile(b));
}

/**
 * Pick the storage key a file moves to: the base key, or the first
 * " (N)"-suffixed variant that is free.
 *
 * A key that is taken on disk is still usable when it is this file's own
 * copy from a run that was cut off: no other row points at it and it holds
 * the same bytes as the source. That is reported as `alreadyCopied`.
 */
async function pickTargetKey(
  filesDir: string,
  baseKey: string,
  sourcePath: string | null,
  isClaimedByAnotherRow: (key: string) => boolean
): Promise<{ key: string; alreadyCopied: boolean }> {
  const dotIndex = baseKey.lastIndexOf('.');
  const candidate = (attempt: number): string => {
    if (attempt === 1) return baseKey;
    return dotIndex > 0
      ? `${baseKey.slice(0, dotIndex)} (${attempt})${baseKey.slice(dotIndex)}`
      : `${baseKey} (${attempt})`;
  };

  for (let attempt = 1; attempt <= 999; attempt++) {
    const key = candidate(attempt);
    const targetPath = path.join(filesDir, key);
    if (!fsSync.existsSync(targetPath)) {
      return { key, alreadyCopied: false };
    }
    if (sourcePath && !isClaimedByAnotherRow(key) && (await sameBytes(sourcePath, targetPath))) {
      return { key, alreadyCopied: true };
    }
  }

  // Extreme fallback: timestamp suffix
  const ts = Date.now();
  const key = dotIndex > 0
    ? `${baseKey.slice(0, dotIndex)}_${ts}${baseKey.slice(dotIndex)}`
    : `${baseKey}_${ts}`;
  return { key, alreadyCopied: false };
}

/**
 * Recursively remove an empty directory tree.
 *
 * Removes directories bottom-up, stopping when a directory is non-empty
 * or we reach the files root.
 */
async function removeEmptyDirs(dirPath: string, stopAt: string): Promise<void> {
  if (path.resolve(dirPath) === path.resolve(stopAt)) {
    return;
  }

  let entries: fsSync.Dirent[];
  try {
    entries = await fsPromises.readdir(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  if (entries.length > 0) {
    return;
  }

  try {
    await fsPromises.rmdir(dirPath);
    logger.debug('Removed empty directory', {
      context: 'migration.restructure-file-storage',
      dir: dirPath,
    });
    await removeEmptyDirs(path.dirname(dirPath), stopAt);
  } catch {
    // Non-fatal — directory may have become non-empty concurrently
  }
}

// ============================================================================
// shouldRun check
// ============================================================================

/**
 * Known legacy category-based directory names that need migration.
 * These were used in older versions where files were stored as
 * `{CATEGORY}/{fileId}_{filename}` instead of the new layout.
 */
const LEGACY_CATEGORY_DIRS = [
  'IMAGE', 'ATTACHMENT', 'DOCUMENT', 'REPORT', 'AUDIO', 'VIDEO',
  'image', 'attachment', 'document', 'report', 'audio', 'video',
];

/**
 * Returns true if:
 *   - Any DB file record has a storageKey starting with "users/", OR
 *   - A "users/" directory exists inside the files directory, OR
 *   - Any legacy category directories (IMAGE/, ATTACHMENT/, etc.) exist, OR
 *   - Any DB records use category-based storageKeys
 */
async function checkNeedsRun(filesDir: string): Promise<boolean> {
  // The `files` table is the legacy data. Without it there is nothing to
  // restructure, and a directory that merely has one of the old names
  // (`users`, `image`, `document`, ...) is not ours to tidy (#743).
  if (!isSQLiteBackend() || !sqliteTableExists('files')) {
    return false;
  }

  const usersDir = path.join(filesDir, 'users');
  if (fsSync.existsSync(usersDir)) {
    logger.debug('Found legacy users/ directory in files dir', {
      context: 'migration.restructure-file-storage',
      usersDir,
    });
    return true;
  }

  // Check for legacy category directories
  for (const cat of LEGACY_CATEGORY_DIRS) {
    if (fsSync.existsSync(path.join(filesDir, cat))) {
      logger.debug('Found legacy category directory in files dir', {
        context: 'migration.restructure-file-storage',
        category: cat,
      });
      return true;
    }
  }

  // Check for users/ prefix
  const oldFormatRows = querySQLite<{ count: number }>(
    `SELECT COUNT(*) AS count FROM files WHERE storageKey LIKE 'users/%'`
  );

  const count = oldFormatRows[0]?.count ?? 0;
  if (count > 0) {
    logger.debug('Found DB file records with old-format storageKeys', {
      context: 'migration.restructure-file-storage',
      count,
    });
    return true;
  }

  // Check for category-based keys (IMAGE/, ATTACHMENT/, etc.)
  const categoryPattern = LEGACY_CATEGORY_DIRS.map(c => `storageKey LIKE '${c}/%'`).join(' OR ');
  const categoryRows = querySQLite<{ count: number }>(
    `SELECT COUNT(*) AS count FROM files WHERE ${categoryPattern}`
  );

  const categoryCount = categoryRows[0]?.count ?? 0;
  if (categoryCount > 0) {
    logger.debug('Found DB file records with category-based storageKeys', {
      context: 'migration.restructure-file-storage',
      count: categoryCount,
    });
    return true;
  }

  return false;
}

// ============================================================================
// Migration
// ============================================================================

export const restructureFileStorageMigration: Migration = {
  id: 'restructure-file-storage-v1',
  description:
    'Move physical files and thumbnails from old users/{userId}/... layout to new flat layout, update DB storageKeys',
  introducedInVersion: '3.1.0',
  dependsOn: ['add-file-status-field-v1'],

  async shouldRun(): Promise<boolean> {
    const filesDir = getFilesDir();
    return checkNeedsRun(filesDir);
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    // Database write failures: these fail the migration.
    const errors: string[] = [];
    // Files that could not be copied: logged, left at their old key.
    const skipped: string[] = [];
    let filesRelocated = 0;
    let thumbnailsMoved = 0;
    let sidecarFilesRemoved = 0;
    let dbRecordsUpdated = 0;

    const filesDir = getFilesDir();

    logger.info('Starting file storage restructure migration', {
      context: 'migration.restructure-file-storage',
      filesDir,
    });

    // ------------------------------------------------------------------
    // Step 1: Migrate file records with old-format storageKeys
    // ------------------------------------------------------------------

    /**
     * Move each record's file to its new key, one record at a time: copy,
     * repoint the row, remove the old copy. A file that cannot be copied is
     * skipped; a row that cannot be written is an error.
     */
    const relocateRecords = async (
      records: FileRecord[],
      unit: string,
      newKeyFor: (record: FileRecord) => string
    ): Promise<void> => {
      const db = getSQLiteDatabase();
      const updateStmt = db.prepare(`UPDATE files SET storageKey = ?, updatedAt = ? WHERE id = ?`);
      const claimedStmt = db.prepare(`SELECT 1 FROM files WHERE storageKey = ? AND id != ?`);

      let seen = 0;
      for (const record of records) {
        reportProgress(++seen, records.length, unit);
        const oldPhysicalPath = path.join(filesDir, record.storageKey);

        let newKey: string;
        let oldFileExists: boolean;
        try {
          oldFileExists = fsSync.existsSync(oldPhysicalPath);
          if (oldFileExists && !fsSync.statSync(oldPhysicalPath).isFile()) {
            throw new Error('the old path is not a file');
          }

          const picked = await pickTargetKey(
            filesDir,
            newKeyFor(record),
            oldFileExists ? oldPhysicalPath : null,
            (key) => claimedStmt.get(key, record.id) !== undefined
          );
          newKey = picked.key;

          if (oldFileExists && !picked.alreadyCopied) {
            const newPhysicalPath = path.join(filesDir, newKey);
            await fsPromises.mkdir(path.dirname(newPhysicalPath), { recursive: true });
            await fsPromises.copyFile(oldPhysicalPath, newPhysicalPath);
          }
          if (oldFileExists) {
            filesRelocated++;
            logger.debug('Copied file to new location', {
              context: 'migration.restructure-file-storage',
              fileId: record.id,
              from: record.storageKey,
              to: newKey,
              reusedEarlierCopy: picked.alreadyCopied,
            });
          } else {
            logger.warn('Old physical file not found on disk; updating DB key only', {
              context: 'migration.restructure-file-storage',
              fileId: record.id,
              missingPath: record.storageKey,
              newKey,
            });
          }
        } catch (err) {
          // The row keeps its old key and the bytes stay where they are.
          const msg = err instanceof Error ? err.message : String(err);
          skipped.push(`File ${record.id}: ${msg}`);
          logger.warn('Could not relocate file; leaving it at its old key', {
            context: 'migration.restructure-file-storage',
            fileId: record.id,
            storageKey: record.storageKey,
            error: msg,
          });
          continue;
        }

        try {
          updateStmt.run(newKey, new Date().toISOString(), record.id);
          dbRecordsUpdated++;
        } catch (dbErr) {
          const msg = dbErr instanceof Error ? dbErr.message : String(dbErr);
          errors.push(`File ${record.id}: ${msg}`);
          logger.error('Failed to update storageKey after copying file', {
            context: 'migration.restructure-file-storage',
            fileId: record.id,
            storageKey: record.storageKey,
            newKey,
            error: msg,
          });
          continue;
        }

        // The row now points at the new copy; the old one can go. Leaving it
        // behind on a failure is harmless.
        if (oldFileExists) {
          try {
            await fsPromises.unlink(oldPhysicalPath);
          } catch (unlinkErr) {
            logger.warn('Could not remove old file after copy', {
              context: 'migration.restructure-file-storage',
              fileId: record.id,
              path: record.storageKey,
              error: unlinkErr instanceof Error ? unlinkErr.message : String(unlinkErr),
            });
          }
          const metaPath = oldPhysicalPath + '.meta.json';
          if (fsSync.existsSync(metaPath)) {
            try {
              await fsPromises.unlink(metaPath);
              sidecarFilesRemoved++;
            } catch {
              // Non-fatal
            }
          }
        }
      }
    };

    if (isSQLiteBackend() && sqliteTableExists('files')) {
      const oldRecords = querySQLite<FileRecord>(
        `SELECT id, storageKey, originalFilename, projectId, folderPath
         FROM files
         WHERE storageKey LIKE 'users/%'`
      );

      logger.info('Found file records with old-format storageKeys', {
        context: 'migration.restructure-file-storage',
        count: oldRecords.length,
      });

      await relocateRecords(oldRecords, 'files', (record) => {
        const parsed = parseOldStorageKey(record.storageKey);

        // Prefer originalFilename from the DB record (it carries the real
        // name the user uploaded). Fall back to whatever was stored in the
        // old sanitized portion of the storageKey if needed.
        const filenameForKey =
          record.originalFilename || (parsed ? parsed.sanitizedFilename : record.id);

        // The project/folder come from the DB record (authoritative),
        // falling back to what we parsed from the key.
        const effectiveProjectId = record.projectId ?? (parsed ? parsed.projectId : null);
        const effectiveFolderPath =
          record.folderPath ?? (parsed ? parsed.folderPath || null : null);

        return buildNewStorageKey(filenameForKey, effectiveProjectId, effectiveFolderPath);
      });
    }

    // ------------------------------------------------------------------
    // Step 2: Migrate category-based storage keys (IMAGE/, ATTACHMENT/, etc.)
    // ------------------------------------------------------------------

    if (isSQLiteBackend() && sqliteTableExists('files')) {
      const categoryPattern = LEGACY_CATEGORY_DIRS.map(c => `storageKey LIKE '${c}/%'`).join(' OR ');
      const categoryRecords = querySQLite<FileRecord>(
        `SELECT id, storageKey, originalFilename, projectId, folderPath
         FROM files
         WHERE ${categoryPattern}`
      );

      if (categoryRecords.length > 0) {
        logger.info('Found file records with category-based storageKeys', {
          context: 'migration.restructure-file-storage',
          count: categoryRecords.length,
        });

        await relocateRecords(categoryRecords, 'legacy files', (record) =>
          buildNewStorageKey(
            record.originalFilename || path.basename(record.storageKey),
            record.projectId,
            record.folderPath
          )
        );
      }
    }

    // ------------------------------------------------------------------
    // Step 3: Move thumbnails from users/ tree to _thumbnails/
    //         Handles both thumbnails/ subdirs AND thumbnail files mixed
    //         in with regular files (the _thumb_ pattern)
    // ------------------------------------------------------------------

    const usersDir = path.join(filesDir, 'users');
    const newThumbsDir = path.join(filesDir, '_thumbnails');
    const thumbPattern = /_thumb_\d+_/;

    if (fsSync.existsSync(usersDir)) {
      logger.info('Scanning for legacy thumbnails under users/', {
        context: 'migration.restructure-file-storage',
        usersDir,
      });

      /**
       * Recursively find and move thumbnail files from a directory tree.
       * Handles both dedicated thumbnails/ directories and _thumb_ pattern files
       * scattered alongside regular files.
       */
      async function moveThumbnailsRecursively(dir: string): Promise<void> {
        let entries: fsSync.Dirent[];
        try {
          entries = await fsPromises.readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }

        let seenThumbEntries = 0;
        for (const entry of entries) {
          reportProgress(++seenThumbEntries, entries.length, 'thumbnail folder entries');
          const entryPath = path.join(dir, entry.name);

          if (entry.isDirectory()) {
            await moveThumbnailsRecursively(entryPath);
            continue;
          }

          if (!entry.isFile()) continue;

          // Check if this is a thumbnail file (either in a thumbnails/ dir
          // or matching the _thumb_ naming pattern)
          const inThumbsDir = dir.endsWith('/thumbnails') || dir.includes('/thumbnails/');
          const isThumbFile = thumbPattern.test(entry.name) || entry.name.endsWith('.webp');

          if (inThumbsDir || (isThumbFile && thumbPattern.test(entry.name))) {
            const newThumbPath = path.join(newThumbsDir, entry.name);
            try {
              if (!fsSync.existsSync(newThumbPath)) {
                await fsPromises.mkdir(newThumbsDir, { recursive: true });
                await fsPromises.copyFile(entryPath, newThumbPath);
              }
              await fsPromises.unlink(entryPath);
              thumbnailsMoved++;
            } catch (thumbErr) {
              const msg = thumbErr instanceof Error ? thumbErr.message : String(thumbErr);
              logger.warn('Failed to move thumbnail', {
                context: 'migration.restructure-file-storage',
                name: entry.name,
                error: msg,
              });
            }
          }
        }
      }

      await moveThumbnailsRecursively(usersDir);
    }

    // ------------------------------------------------------------------
    // Step 4: Remove .meta.json sidecars and .DS_Store files from
    //         the users/ tree and legacy category directories
    // ------------------------------------------------------------------

    const junkPattern = /\.(meta\.json|DS_Store)$/;

    async function removeJunkRecursively(dir: string): Promise<void> {
      let entries: fsSync.Dirent[];
      try {
        entries = await fsPromises.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }

      let seenJunkEntries = 0;
      for (const entry of entries) {
        reportProgress(++seenJunkEntries, entries.length, 'folder entries');
        const entryPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await removeJunkRecursively(entryPath);
        } else if (entry.isFile() && junkPattern.test(entry.name)) {
          try {
            await fsPromises.unlink(entryPath);
            if (entry.name.endsWith('.meta.json')) {
              sidecarFilesRemoved++;
            }
          } catch {
            // Non-fatal
          }
        }
      }
    }

    if (fsSync.existsSync(usersDir)) {
      await removeJunkRecursively(usersDir);
    }

    // Also clean junk from legacy category directories
    let junkSwept = 0;
    for (const cat of LEGACY_CATEGORY_DIRS) {
      reportProgress(++junkSwept, LEGACY_CATEGORY_DIRS.length, 'legacy folders');
      const catDir = path.join(filesDir, cat);
      if (fsSync.existsSync(catDir)) {
        await removeJunkRecursively(catDir);
      }
    }

    // ------------------------------------------------------------------
    // Step 5: Clean up empty directory trees (users/ and category dirs)
    // ------------------------------------------------------------------

    /**
     * Walk a directory tree bottom-up, removing empty directories.
     * Returns true if the directory itself was removed.
     */
    async function cleanEmptyTree(dir: string): Promise<boolean> {
      let entries: fsSync.Dirent[];
      try {
        entries = await fsPromises.readdir(dir, { withFileTypes: true });
      } catch {
        return false;
      }

      // Recursively clean children first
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
          logger.debug('Removed empty directory', {
            context: 'migration.restructure-file-storage',
            dir,
          });
          return true;
        } catch {
          return false;
        }
      }

      return false;
    }

    // Clean the users/ tree
    if (fsSync.existsSync(usersDir)) {
      await cleanEmptyTree(usersDir);

      if (!fsSync.existsSync(usersDir)) {
        logger.info('Removed legacy users/ directory tree', {
          context: 'migration.restructure-file-storage',
          usersDir,
        });
      } else {
        // Log what's remaining for debugging
        logger.info('Legacy users/ directory still contains files after migration', {
          context: 'migration.restructure-file-storage',
          usersDir,
          note: 'Remaining files may need manual cleanup',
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
            context: 'migration.restructure-file-storage',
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
    const itemsAffected = filesRelocated + thumbnailsMoved + dbRecordsUpdated;

    logger.info('File storage restructure migration completed', {
      context: 'migration.restructure-file-storage',
      success,
      filesRelocated,
      thumbnailsMoved,
      sidecarFilesRemoved,
      dbRecordsUpdated,
      errorCount: errors.length,
      skippedCount: skipped.length,
      durationMs,
    });

    return {
      id: 'restructure-file-storage-v1',
      success,
      itemsAffected,
      message: success
        ? `Restructured file storage: ${filesRelocated} file(s) relocated, ` +
          `${thumbnailsMoved} thumbnail(s) moved, ${dbRecordsUpdated} DB record(s) updated` +
          (skipped.length > 0
            ? `; ${skipped.length} file(s) could not be moved and keep their old key (${skipped.join('; ')})`
            : '')
        : `Migration completed with ${errors.length} error(s): ` +
          `${filesRelocated} file(s) relocated, ${thumbnailsMoved} thumbnail(s) moved, ` +
          `${dbRecordsUpdated} DB record(s) updated`,
      error: errors.length > 0 ? errors.join('; ') : undefined,
      durationMs,
      timestamp: new Date().toISOString(),
    };
  },
};
