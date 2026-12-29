/**
 * How many rows the mount index holds for a store, from reads that throw.
 *
 * The repositories' list reads answer `[]` when they fail, so "the store is
 * empty" and "the store could not be read" look alike to a caller. One about to
 * delete on the strength of what a list left out (a conversion releasing the
 * database copy, a sync carrying deletions to disk) compares the list with the
 * count from here first.
 *
 * @module mount-index/store-row-counts
 */

import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { DatabaseUnavailableError } from '@/lib/database/repository-errors';

function countRows(table: 'doc_mount_file_links' | 'doc_mount_folders', mountPointId: string): number {
  const db = getRawMountIndexDatabase();
  if (!db) throw new DatabaseUnavailableError('Mount index database not initialized');
  const row = db
    .prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE mountPointId = ?`)
    .get(mountPointId) as { c: number };
  return row.c;
}

/** How many files a store lists. */
export function countStoreLinks(mountPointId: string): number {
  return countRows('doc_mount_file_links', mountPointId);
}

/** How many folder rows a store has. */
export function countStoreFolders(mountPointId: string): number {
  return countRows('doc_mount_folders', mountPointId);
}
