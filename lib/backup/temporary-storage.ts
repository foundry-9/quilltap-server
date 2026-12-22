/**
 * Temporary Backup Storage
 *
 * Stores file paths to backup ZIP files on disk pending download.
 * This module is isolated to avoid issues with dev-server module reloading.
 *
 * In production with multiple workers, consider using Redis or another
 * distributed cache for shared state.
 */

import fs from 'fs';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';

const moduleLogger = logger.child({ module: 'backup:temporary-storage' });

interface TemporaryBackup {
  zipPath: string;
  createdAt: Date;
  userId: string;
}

// Singleton storage - using global to survive module reloads in development
const globalForBackups = globalThis as unknown as {
  temporaryBackups: Map<string, TemporaryBackup> | undefined;
  backupCleanupInterval: ReturnType<typeof setInterval> | undefined;
};

// Expiry settings
const BACKUP_EXPIRY_MS = 30 * 60 * 1000; // 30 minutes
const CLEANUP_INTERVAL_MS = 60 * 1000; // 1 minute

/**
 * Get the temporary backups storage Map
 * Uses globalThis to survive dev-server module reloading
 */
function getStorage(): Map<string, TemporaryBackup> {
  if (!globalForBackups.temporaryBackups) {
    globalForBackups.temporaryBackups = new Map();
  }
  return globalForBackups.temporaryBackups;
}

/**
 * Start the cleanup interval if not already running
 */
function ensureCleanupRunning(): void {
  if (globalForBackups.backupCleanupInterval) {
    return;
  }

  globalForBackups.backupCleanupInterval = setInterval(() => {
    const storage = getStorage();
    const now = new Date();
    let expiredCount = 0;

    for (const [backupId, data] of storage.entries()) {
      if (now.getTime() - data.createdAt.getTime() > BACKUP_EXPIRY_MS) {
        // Delete the zip file from disk
        try {
          if (fs.existsSync(data.zipPath)) {
            fs.unlinkSync(data.zipPath);
            moduleLogger.debug('Cleaned up expired backup zip file', {
              backupId,
              zipPath: data.zipPath,
            });
          }
        } catch (error) {
          moduleLogger.warn('Failed to delete expired backup zip file', {
            backupId,
            zipPath: data.zipPath,
            error: getErrorMessage(error),
          });
        }
        storage.delete(backupId);
        expiredCount++;
      }
    }

    if (expiredCount > 0) {
      moduleLogger.debug('Cleaned up expired temporary backups', { expiredCount });
    }
  }, CLEANUP_INTERVAL_MS);
}

/**
 * Store a backup zip file path temporarily for download
 *
 * @param backupId - Unique identifier for the backup
 * @param zipPath - Path to the backup ZIP file on disk
 * @param userId - The user who created the backup
 */
export function storeTemporaryBackup(backupId: string, zipPath: string, userId: string): void {
  ensureCleanupRunning();

  const storage = getStorage();
  storage.set(backupId, {
    zipPath,
    createdAt: new Date(),
    userId,
  });

  moduleLogger.debug('Stored temporary backup reference', {
    backupId,
    zipPath,
    userId,
  });
}

/**
 * Retrieve and remove a temporary backup
 *
 * @param backupId - The backup ID to retrieve
 * @returns The backup data if found, null otherwise
 */
export function retrieveTemporaryBackup(backupId: string): TemporaryBackup | null {
  const storage = getStorage();
  const data = storage.get(backupId);

  if (!data) {
    return null;
  }

  // Remove from storage after retrieval (one-time download)
  storage.delete(backupId);

  return data;
}
