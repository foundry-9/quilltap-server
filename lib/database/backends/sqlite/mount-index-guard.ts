/**
 * Shared guard for repositories backed by the mount index database.
 *
 * Refuses to hand out a connection while the mount index is degraded, and
 * refuses when it has not been initialized at all. Every mount-index
 * repository's `getCollection()` opens with exactly this check. The check
 * itself is `requireSiblingDatabase`, shared with the LLM logs guard.
 *
 * @module lib/database/backends/sqlite/mount-index-guard
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { getRawMountIndexDatabase, isMountIndexDegraded } from './mount-index-client';
import { MOUNT_INDEX_DATABASE, requireSiblingDatabase } from './sibling-database';

/**
 * Return the raw mount index database, or throw when it is degraded or not
 * initialized.
 */
export function requireMountIndexDb(): DatabaseType {
  return requireSiblingDatabase(
    MOUNT_INDEX_DATABASE,
    () => isMountIndexDegraded(),
    () => getRawMountIndexDatabase(),
  );
}
