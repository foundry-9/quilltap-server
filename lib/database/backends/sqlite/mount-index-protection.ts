/**
 * Mount Index Database Protection Module
 *
 * Integrity checking, periodic WAL checkpoints, and the shutdown and
 * pre-backup checkpoints for the dedicated mount index database: an instance
 * of the shared protection module (`database-protection.ts`).
 *
 * If the integrity check fails, the mount index is marked degraded instead
 * of blocking startup — the main database is never affected.
 *
 * @module lib/database/backends/sqlite/mount-index-protection
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { createDatabaseProtection } from './database-protection';
import { MOUNT_INDEX_DATABASE, siblingProtectionSpec } from './sibling-database';

const protection = createDatabaseProtection(siblingProtectionSpec(MOUNT_INDEX_DATABASE));

/**
 * Run a quick integrity check on the mount index database. A failure marks
 * the mount index degraded, so the repository layer stops using it.
 *
 * @returns true if integrity check passes, false on failure or error
 */
export function runMountIndexIntegrityCheck(db: DatabaseType): boolean {
  return protection.runIntegrityCheck(db);
}

/** Start periodic PASSIVE WAL checkpoints on the mount index database. */
export function startMountIndexPeriodicCheckpoints(db: DatabaseType): void {
  protection.startPeriodicCheckpoints(db);
}

/** Stop periodic WAL checkpoints for the mount index database. */
export function stopMountIndexPeriodicCheckpoints(): void {
  protection.stopPeriodicCheckpoints();
}

/** Run a TRUNCATE WAL checkpoint on the mount index database for clean shutdown. Never throws. */
export function runMountIndexShutdownCheckpoint(db: DatabaseType): void {
  protection.runShutdownCheckpoint(db);
}

/** Run a PASSIVE WAL checkpoint on the mount index database before backups. Never throws. */
export function runMountIndexBackupCheckpoint(db: DatabaseType): void {
  protection.runBackupCheckpoint(db);
}
