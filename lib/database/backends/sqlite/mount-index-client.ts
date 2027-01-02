/**
 * Mount Index SQLite Client Module
 *
 * The dedicated singleton connection for the mount index database. This
 * isolates mount tracking data from the main database so corruption in the
 * mount index DB can never threaten characters, chats, messages, or memories.
 *
 * An instance of the shared sibling client (`sibling-client.ts`), which holds
 * the open / retry / degrade / close logic; the mount index's particulars are
 * `MOUNT_INDEX_DATABASE` in `sibling-database.ts`. Foreign keys are enabled
 * (the mount index has inter-table relationships): `loadMountIndexConfig()`
 * says so, and the connection follows its config.
 *
 * A file that is not there is made only through `openOrCreateMountIndexFile`,
 * which asks the main database first. When it should be there, the open fails
 * and the mount index is degraded; nothing is made in its place.
 *
 * @module lib/database/backends/sqlite/mount-index-client
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import type { SQLiteConfig } from '../../config';
import { getRawDatabase } from './client';
import { openOrCreateMountIndexFile } from './mount-index-file';
import { createSiblingClient } from './sibling-client';
import { MOUNT_INDEX_DATABASE, getRawSiblingDatabase, isSiblingDegraded } from './sibling-database';
import { stopMountIndexPeriodicCheckpoints, runMountIndexShutdownCheckpoint } from './mount-index-protection';

const client = createSiblingClient(MOUNT_INDEX_DATABASE, {
  stopPeriodicCheckpoints: () => stopMountIndexPeriodicCheckpoints(),
  runShutdownCheckpoint: (db) => runMountIndexShutdownCheckpoint(db),
}, (path) => openOrCreateMountIndexFile(path, getRawDatabase()));

/**
 * Initialize and return the mount index database connection.
 *
 * @param config - SQLite config (path should point to the mount index DB)
 * @returns The database instance, or null if opening failed (degraded mode)
 */
export function getMountIndexSQLiteClient(config: SQLiteConfig): DatabaseType | null {
  return client.open(config);
}

/**
 * Close the mount index database connection.
 *
 * Stops periodic checkpoints, runs a TRUNCATE checkpoint, optimizes, and
 * closes the connection. Never throws.
 *
 * @returns false when the close failed (logged), true otherwise
 */
export function closeMountIndexSQLiteClient(): boolean {
  return client.close();
}

/**
 * Get the raw mount index database instance for backup / protection access.
 *
 * @returns The database handle, or null if not initialized or degraded
 */
export function getRawMountIndexDatabase(): DatabaseType | null {
  return getRawSiblingDatabase(MOUNT_INDEX_DATABASE);
}

/**
 * Check whether the mount index database is in degraded mode.
 *
 * When degraded, the repository will throw on getCollection() and all
 * safeQuery fallbacks will kick in (returning empty arrays, 0 counts, etc.).
 */
export function isMountIndexDegraded(): boolean {
  return isSiblingDegraded(MOUNT_INDEX_DATABASE);
}
