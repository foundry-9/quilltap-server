/**
 * Atomic teardown of a document store and every row that hangs off it.
 *
 * Deleting a store touches nine tables in the mount-index DB (chunks, links,
 * file/document/blob content, folders, project & group links, the mount-point
 * row itself). Before Bug 9's fix the route ran these as seven independent,
 * un-transacted repository calls, in an order that left two steps reading a
 * table an earlier step had already emptied — so a partial failure minted a
 * permanent orphan and native-text documents leaked outright. Because read
 * connections keep foreign keys off, the orphans sat silent until a backup
 * carried them (raw `SELECT *`) into a restore where constraints are live,
 * which then failed with `FOREIGN KEY constraint failed`.
 *
 * Everything a store owns lives in the single mount-index database, so the
 * whole cascade fits in one `db.transaction(...)`: a mid-cascade throw rolls
 * back the lot, and the ordering GC's content rows against a fresh link count
 * rather than a table an earlier step emptied.
 *
 * @module mount-index/delete-store-cascade
 */

import { logger } from '@/lib/logger';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { DatabaseUnavailableError } from '@/lib/database/repository-errors';
import { tableExists } from '@/lib/database/backends/sqlite/introspection';
import { invalidateMountPoint } from '@/lib/mount-index/mount-chunk-cache';
import {
  removeMountLinksTx,
  type RemovedLinksCounts,
} from '@/lib/database/repositories/doc-mount-file-links.repository';

/** Per-table row counts removed by {@link deleteStoreCascade}. */
export interface StoreCascadeDeleteCounts {
  chunks: number;
  links: number;
  files: number;
  documents: number;
  blobs: number;
  folders: number;
  projectLinks: number;
  groupLinks: number;
  mountPoint: number;
}

/**
 * {@link deleteStoreCascade} was asked to refuse a store that a conversion or
 * a scan holds, and one does. Thrown inside the transaction, so nothing was
 * removed.
 */
export class StoreBusyError extends Error {
  constructor(
    public readonly mountPointId: string,
    public readonly busyWith: 'conversion' | 'scan',
  ) {
    super(
      busyWith === 'conversion'
        ? 'A conversion is in progress for this mount point; delete it once that has finished'
        : 'This mount point is being scanned; delete it once the scan has finished',
    );
    this.name = 'StoreBusyError';
  }
}

export interface DeleteStoreCascadeOptions {
  /**
   * Refuse ({@link StoreBusyError}) when a conversion or a scan holds the
   * store, checked inside the transaction that deletes it, so a claim taken
   * after the caller's own checks (`beginConversion` / `beginScan`) cannot
   * be torn down from under it. `deleteStore` asks for this; the import
   * reconciler, deleting a scaffold it has just made, does not.
   */
  refuseWhileBusy?: boolean;
}

/** Rows removed by {@link emptyStore}. */
export type StoreEmptiedCounts = RemovedLinksCounts;

function requireDb() {
  const db = getRawMountIndexDatabase();
  if (!db) {
    throw new DatabaseUnavailableError('Mount index database not initialized');
  }
  return db;
}

/**
 * Empty a store without deleting it: every link it holds leaves through
 * `removeLinksTx` (chunks, groups of one, and the content rows no other store
 * still links, #191), in one transaction, and the mount's cached chunks are
 * dropped. The store row, its folders and its project/group links stay. The
 * form a `.qtap` overwrite import and a database → filesystem conversion use.
 *
 * Parent process only: it writes through the raw read-write mount-index
 * handle, which the background-job child does not have.
 */
export function emptyStore(mountPointId: string): StoreEmptiedCounts {
  const db = requireDb();
  const counts = db.transaction(() => removeMountLinksTx(db, mountPointId))();
  invalidateMountPoint(mountPointId);
  logger.debug('[delete-store-cascade] Store emptied', { mountPointId, ...counts });
  return counts;
}

/**
 * Delete a document store and all of its children atomically.
 *
 * Runs a single synchronous transaction on the mount-index DB. Missing child
 * tables (a store with no database-backed content may never have created
 * `doc_mount_documents` / `doc_mount_blobs`) are skipped rather than throwing,
 * so the cascade is safe on any instance.
 *
 * @param mountPointId the store to tear down
 * @param options `refuseWhileBusy` to refuse a store a conversion or scan holds
 * @returns the per-table counts removed
 */
export function deleteStoreCascade(
  mountPointId: string,
  options: DeleteStoreCascadeOptions = {},
): StoreCascadeDeleteCounts {
  const db = requireDb();

  const counts: StoreCascadeDeleteCounts = {
    chunks: 0,
    links: 0,
    files: 0,
    documents: 0,
    blobs: 0,
    folders: 0,
    projectLinks: 0,
    groupLinks: 0,
    mountPoint: 0,
  };

  const has = (name: string) => tableExists(db, name);

  const tx = db.transaction(() => {
    // The busy check and the delete are one synchronous transaction: no claim
    // can land between them.
    if (options.refuseWhileBusy && has('doc_mount_points')) {
      const row = db
        .prepare(`SELECT conversionStatus, scanStatus FROM doc_mount_points WHERE id = ?`)
        .get(mountPointId) as { conversionStatus: string | null; scanStatus: string | null } | undefined;
      if (row?.conversionStatus === 'converting' || row?.conversionStatus === 'deconverting') {
        throw new StoreBusyError(mountPointId, 'conversion');
      }
      if (row?.scanStatus === 'scanning') {
        throw new StoreBusyError(mountPointId, 'scan');
      }
    }

    // Chunks, links and the content rows no other store still links — the
    // same door `emptyStore` uses (#191).
    const cleared = removeMountLinksTx(db, mountPointId);
    counts.chunks = cleared.chunks;
    counts.links = cleared.links;
    counts.files = cleared.files;
    counts.documents = cleared.documents;
    counts.blobs = cleared.blobs;

    // Folder hierarchy — keyed on mountPointId, no FK to anything above, so it
    // would otherwise leak (118 orphaned rows measured on the Friday copy).
    if (has('doc_mount_folders')) {
      counts.folders = db
        .prepare(`DELETE FROM doc_mount_folders WHERE mountPointId = ?`)
        .run(mountPointId).changes;
    }

    // Project links.
    if (has('project_doc_mount_links')) {
      counts.projectLinks = db
        .prepare(`DELETE FROM project_doc_mount_links WHERE mountPointId = ?`)
        .run(mountPointId).changes;
    }

    // Group links — never deleted by the v4 route (it deleted project links
    // only), so a group's additional-store links outlived the store.
    if (has('group_doc_mount_links')) {
      counts.groupLinks = db
        .prepare(`DELETE FROM group_doc_mount_links WHERE mountPointId = ?`)
        .run(mountPointId).changes;
    }

    // Finally the store row itself, inside the same transaction so a throw
    // anywhere above leaves the store (and its children) intact.
    if (has('doc_mount_points')) {
      counts.mountPoint = db
        .prepare(`DELETE FROM doc_mount_points WHERE id = ?`)
        .run(mountPointId).changes;
    }
  });

  tx();
  invalidateMountPoint(mountPointId);

  logger.debug('[delete-store-cascade] Store torn down', { mountPointId, ...counts });
  return counts;
}
