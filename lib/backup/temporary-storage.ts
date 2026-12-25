/**
 * Temporary Backup Storage
 *
 * The one owner of the two archives that wait on disk between requests: a
 * finished backup until it is downloaded, and an uploaded backup until it is
 * restored. Each is a readable copy of an instance's data, outside the
 * encrypted databases, in the system's temporary folder:
 *
 *   - `quilltap-backup-<random>/quilltap-backup-<time>.zip` (the folder is
 *     made by `createBackup`, readable by its owner only);
 *   - `quilltap-restore-<id>.zip`.
 *
 * Both files are 0600. Neither outlives its purpose: a sweep each minute
 * removes a backup after 30 minutes and an upload after an hour, and a lock
 * removes them all at once ({@link discardTemporaryArchives}).
 */

import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { logger } from '@/lib/logger';
import { isCurrentRunStopped, throwIfRunStopped, untilRunStopped } from '@/lib/process/stoppable-runs';
import { processSingleton } from '@/lib/utils/process-singleton';
import { getErrorMessage } from '@/lib/error-utils';

const moduleLogger = logger.child({ module: 'backup:temporary-storage' });

interface TemporaryBackup {
  zipPath: string;
  createdAt: Date;
  userId: string;
}

interface RestoreUpload {
  path: string;
  createdAt: Date;
}

const BACKUP_EXPIRY_MS = 30 * 60 * 1000; // 30 minutes
const UPLOAD_EXPIRY_MS = 60 * 60 * 1000; // 1 hour
const CLEANUP_INTERVAL_MS = 60 * 1000; // 1 minute

/** Process-wide: a request finds what another copy of this module stored. */
const state = processSingleton('backup.temporary-storage', () => ({
  backups: new Map<string, TemporaryBackup>(),
  uploads: new Map<string, RestoreUpload>(),
  sweep: null as ReturnType<typeof setInterval> | null,
}));

/** Remove expired archives each minute while any is waiting. */
function ensureSweepRunning(): void {
  if (state.sweep) return;
  state.sweep = setInterval(() => void removeExpired(), CLEANUP_INTERVAL_MS);
  state.sweep.unref?.();
}

async function removeExpired(): Promise<void> {
  const now = Date.now();
  for (const [id, backup] of [...state.backups]) {
    if (now - backup.createdAt.getTime() <= BACKUP_EXPIRY_MS) continue;
    state.backups.delete(id);
    await deleteBackupArchive(backup.zipPath);
    moduleLogger.debug('Removed an expired backup', { backupId: id });
  }
  for (const [id, upload] of [...state.uploads]) {
    if (now - upload.createdAt.getTime() <= UPLOAD_EXPIRY_MS) continue;
    state.uploads.delete(id);
    await deleteFile(upload.path);
    moduleLogger.debug('Removed an expired restore upload', { uploadId: id });
  }
  stopSweepWhenIdle();
}

function stopSweepWhenIdle(): void {
  if (state.backups.size > 0 || state.uploads.size > 0 || !state.sweep) return;
  clearInterval(state.sweep);
  state.sweep = null;
}

async function deleteFile(filePath: string): Promise<void> {
  try {
    await fs.promises.rm(filePath, { force: true });
  } catch (error) {
    moduleLogger.warn('Failed to delete a temporary archive', { filePath, error: getErrorMessage(error) });
  }
}

/** Delete a backup's zip, and the folder `createBackup` made for it. */
export async function deleteBackupArchive(zipPath: string): Promise<void> {
  await deleteFile(zipPath);
  const folder = path.dirname(zipPath);
  if (!path.basename(folder).startsWith('quilltap-backup-')) return;
  try {
    await fs.promises.rm(folder, { recursive: true, force: true });
  } catch (error) {
    moduleLogger.warn('Failed to delete a backup\'s temporary folder', { folder, error: getErrorMessage(error) });
  }
}

/**
 * Store a backup zip file path temporarily for download
 *
 * @param backupId - Unique identifier for the backup
 * @param zipPath - Path to the backup ZIP file on disk
 * @param userId - The user who created the backup
 */
export function storeTemporaryBackup(backupId: string, zipPath: string, userId: string): void {
  ensureSweepRunning();
  state.backups.set(backupId, { zipPath, createdAt: new Date(), userId });
  moduleLogger.debug('Stored temporary backup reference', { backupId, zipPath, userId });
}

/**
 * Retrieve and remove a temporary backup. The caller owns the file from here,
 * and deletes it with {@link deleteBackupArchive}.
 *
 * @param backupId - The backup ID to retrieve
 * @returns The backup data if found, null otherwise
 */
export function retrieveTemporaryBackup(backupId: string): TemporaryBackup | null {
  const data = state.backups.get(backupId);
  if (!data) return null;
  // Remove from storage after retrieval (one-time download)
  state.backups.delete(backupId);
  return data;
}

/**
 * Write an uploaded backup to disk as it arrives. A failure, or a lock while it
 * is still arriving, leaves nothing behind.
 */
export async function receiveRestoreUpload(
  body: ReadableStream<Uint8Array>,
): Promise<{ uploadId: string; size: number }> {
  const uploadId = randomUUID();
  const uploadPath = path.join(os.tmpdir(), `quilltap-restore-${uploadId}.zip`);
  const reader = body.getReader();
  let size = 0;
  try {
    const file = await fs.promises.open(uploadPath, 'wx', 0o600);
    try {
      for (;;) {
        const { done, value } = await untilRunStopped(() => reader.read());
        if (done) break;
        size += value.byteLength;
        await file.writeFile(value);
      }
    } finally {
      await file.close();
    }
    throwIfRunStopped();
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    await deleteFile(uploadPath);
    throw error;
  }
  ensureSweepRunning();
  state.uploads.set(uploadId, { path: uploadPath, createdAt: new Date() });
  moduleLogger.debug('Stored a restore upload', { uploadId, size });
  return { uploadId, size };
}

/** Where a waiting upload is, or null when there is none of that id. */
export function findRestoreUpload(uploadId: string): string | null {
  return state.uploads.get(uploadId)?.path ?? null;
}

/**
 * Run `work` on a waiting upload, and delete it once the work succeeds. It
 * leaves the list first, so the sweep never removes a file being restored. When
 * the work fails the upload goes back on the list for another hour, so it can
 * be tried again, unless a lock stopped the run: then nothing may be left on
 * disk. Null when there is no such upload.
 */
export async function consumeRestoreUpload<T>(
  uploadId: string,
  work: (zipPath: string) => Promise<T>,
): Promise<{ result: T } | null> {
  const upload = state.uploads.get(uploadId);
  if (!upload) return null;
  state.uploads.delete(uploadId);
  let result: T;
  try {
    result = await work(upload.path);
  } catch (error) {
    if (isCurrentRunStopped()) {
      await deleteFile(upload.path);
      moduleLogger.debug('Deleted a restore upload whose restore a lock stopped', { uploadId });
    } else {
      ensureSweepRunning();
      state.uploads.set(uploadId, { path: upload.path, createdAt: new Date() });
      moduleLogger.debug('Kept a restore upload after a failed restore', { uploadId, error: getErrorMessage(error) });
    }
    throw error;
  }
  await deleteFile(upload.path);
  return { result };
}

/**
 * Delete every waiting archive, for a lock: a locked instance leaves no
 * readable copy of its data. The lock calls it once the runs have ended, so
 * none is in use; a download or a restore under way deletes its own.
 */
export async function discardTemporaryArchives(): Promise<void> {
  const backups = [...state.backups.values()];
  const uploads = [...state.uploads.values()];
  state.backups.clear();
  state.uploads.clear();
  stopSweepWhenIdle();
  await Promise.all([
    ...backups.map((backup) => deleteBackupArchive(backup.zipPath)),
    ...uploads.map((upload) => deleteFile(upload.path)),
  ]);
  if (backups.length + uploads.length > 0) {
    moduleLogger.info('Temporary archives deleted for a lock', { backups: backups.length, uploads: uploads.length });
  } else {
    moduleLogger.debug('No temporary archives to delete for a lock');
  }
}
