/**
 * SQLite Database Protection Module
 *
 * Protection lifecycle for the main database: an instance of the shared
 * protection module (`database-protection.ts`), which holds the logic.
 *
 * - Integrity checking on startup
 * - Periodic WAL checkpoints to keep WAL file size manageable
 * - Shutdown checkpoint to fully merge WAL into main database
 * - Pre-backup checkpoint to ensure logical backups read consistent data
 *
 * All functions accept a Database instance as parameter to avoid circular
 * imports with client.ts. The main database has no degraded mode: a failed
 * integrity check is logged and reported to the caller, nothing more.
 *
 * @module lib/database/backends/sqlite/protection
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { createDatabaseProtection } from './database-protection';

const protection = createDatabaseProtection({
  logModule: 'database:protection',
  intervalKey: '__quilltapCheckpointInterval',
});

/**
 * Run a quick integrity check on the database.
 *
 * @param db - The better-sqlite3 database instance
 * @returns true if integrity check passes, false otherwise
 */
export function runIntegrityCheck(db: DatabaseType): boolean {
  return protection.runIntegrityCheck(db);
}

/**
 * Start periodic PASSIVE WAL checkpoints (every 5 minutes).
 *
 * Uses globalThis.__quilltapCheckpointInterval to survive module reloads.
 *
 * @param db - The better-sqlite3 database instance
 */
export function startPeriodicCheckpoints(db: DatabaseType): void {
  protection.startPeriodicCheckpoints(db);
}

/**
 * Stop periodic WAL checkpoints. Safe to call multiple times.
 */
export function stopPeriodicCheckpoints(): void {
  protection.stopPeriodicCheckpoints();
}

/**
 * Run a TRUNCATE WAL checkpoint for clean shutdown. Never throws.
 *
 * @param db - The better-sqlite3 database instance
 */
export function runShutdownCheckpoint(db: DatabaseType): void {
  protection.runShutdownCheckpoint(db);
}

/**
 * Run a PASSIVE WAL checkpoint before logical backups. Never throws.
 *
 * @param db - The better-sqlite3 database instance
 */
export function runBackupCheckpoint(db: DatabaseType): void {
  protection.runBackupCheckpoint(db);
}
