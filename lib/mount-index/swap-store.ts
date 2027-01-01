/**
 * Put the contents of one database-backed store in the place of another's, in
 * one transaction: how an import overwrites a store (refactor 5.1, S11.P8). The
 * new contents are written into a store of their own first (`store-builds.ts`),
 * so whatever fails before the swap, or in it, leaves the old store as it was,
 * its settings included.
 *
 * The store keeps its id, and with it every link to it from a project, a group,
 * a character and an open document. The new files keep the ids they were built
 * with. The old files are gone, as after any delete: their chunks, aliases,
 * details and subjects go with them, a hard link of one in another store keeps
 * its bytes, and content that no other store links is collected
 * (`removeMountLinksTx`).
 *
 * @module mount-index/swap-store
 */

import type { Database as DatabaseType } from 'better-sqlite3';

import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { tableExists } from '@/lib/database/backends/sqlite/introspection';
import { DatabaseUnavailableError } from '@/lib/database/repository-errors';
import { archivedVaultsAmong } from '@/lib/database/repositories/archived-vaults';
import { removeMountLinksTx } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { writeSettingsUnlessConverting, type StoreSettings } from '@/lib/database/repositories/doc-mount-points.repository';
import { unitOfWork } from '@/lib/database/unit-of-work';
import { logger } from '@/lib/logger';
import { storeIsFrozen } from '@/lib/mount-index/capabilities';
import { invalidateMountPoint } from '@/lib/mount-index/mount-chunk-cache';
import { sha256OfString } from '@/lib/utils/sha256';

const log = logger.child({ module: 'mount-index:swap-store' });

/** Why a swap was refused. */
export type SwapRefusal = 'conversion' | 'frozen' | 'archived' | 'scan' | 'changed' | 'gone';

/** The store may not be overwritten now. Nothing was changed. */
export class StoreSwapRefusedError extends Error {
  constructor(readonly mountPointId: string, readonly refusal: SwapRefusal) {
    super(`The contents of the document store cannot be replaced: ${refusal}`);
    this.name = 'StoreSwapRefusedError';
  }
}

/** Refuse a store that is gone, that is frozen (#1512) or an archived character's vault, that a conversion or a scan holds, or that is a folder now. */
function assertFree(db: DatabaseType, mountPointId: string): void {
  const row = db
    .prepare('SELECT id, storeType, mountType, enabled, conversionStatus, scanStatus FROM doc_mount_points WHERE id = ?')
    .get(mountPointId) as { id: string; storeType: string; mountType: string; enabled: number; conversionStatus: string | null; scanStatus: string | null } | undefined;
  const refusal: SwapRefusal | null =
    !row ? 'gone'
      : row.conversionStatus === 'converting' || row.conversionStatus === 'deconverting' ? 'conversion'
        : storeIsFrozen({ enabled: row.enabled !== 0 }) ? 'frozen'
          : archivedVaultsAmong([row]).has(row.id) ? 'archived'
          : row.scanStatus === 'scanning' ? 'scan'
            : row.mountType !== 'database' ? 'changed'
              : null;
  if (refusal) throw new StoreSwapRefusedError(mountPointId, refusal);
}

/** Whether the store is there at all. */
export function isStoreThere(mountPointId: string): boolean {
  const db = getRawMountIndexDatabase();
  if (!db) throw new DatabaseUnavailableError('Mount index database not initialized');
  return db.prepare('SELECT 1 FROM doc_mount_points WHERE id = ?').get(mountPointId) !== undefined;
}

/**
 * What would be lost without a word if it changed while the new contents are
 * built: the settings the swap writes over, the folders, and each file's place,
 * bytes and caption. A caption counts whoever wrote it, and Quilltap writes some
 * by itself (`lib/photos/auto-describe-attachment.ts`): the overwrite is then
 * refused too, and can be made again.
 *
 * Left out on purpose:
 * - what is derived from the files in the background (chunks, extracted text),
 *   which may change at any moment and goes with them;
 * - `lastModified`, which says nothing that the bytes do not;
 * - a file's policy flags, hard-link grouping, tags and details. They describe a
 *   file that the overwrite takes away in any case, and no work of its own is
 *   in them. A change made to them during the build is lost with the file.
 */
function contentsMark(db: DatabaseType, mountPointId: string): string {
  const files = db
    .prepare('SELECT id, relativePath, fileId, description FROM doc_mount_file_links WHERE mountPointId = ? ORDER BY id')
    .raw().all(mountPointId);
  const settings = db
    .prepare('SELECT name, storeType, includePatterns, excludePatterns, enabled FROM doc_mount_points WHERE id = ?')
    .raw().get(mountPointId);
  const folders = db.prepare('SELECT id, path FROM doc_mount_folders WHERE mountPointId = ? ORDER BY id').raw().all(mountPointId);
  return sha256OfString(JSON.stringify([settings, files, folders]));
}

/**
 * Look at a store before its new contents are built: what {@link swapStoreContents}
 * is given, to find that nobody has changed the store since.
 *
 * @throws {StoreSwapRefusedError} when it cannot be overwritten now
 */
export function readStoreToOverwrite(mountPointId: string): string {
  const db = getRawMountIndexDatabase();
  if (!db) throw new DatabaseUnavailableError('Mount index database not initialized');
  assertFree(db, mountPointId);
  return contentsMark(db, mountPointId);
}

/**
 * Replace the contents of `existingId` with those of `builtId`, write its
 * settings and delete the built store, all or none.
 *
 * It is refused while a scan or a conversion holds the store, it is frozen or its owner is
 * archived, and when its files
 * and settings are not those of `readAs` ({@link readStoreToOverwrite}): what somebody wrote
 * while the new contents were built would be lost without a word.
 *
 * Synchronous: nothing else runs in the process while it does.
 *
 * @throws {StoreSwapRefusedError} when it is refused
 * @throws {MountPointNameTakenError} when another store has the new name
 */
export function swapStoreContents(existingId: string, builtId: string, settings: StoreSettings, readAs: string): void {
  const counts = unitOfWork('mountIndex', 'Store contents swap', ({ db, afterCommit }) => {
    assertFree(db, existingId);
    if (contentsMark(db, existingId) !== readAs) throw new StoreSwapRefusedError(existingId, 'changed');

    const removed = removeMountLinksTx(db, existingId);
    const foldersRemoved = db.prepare('DELETE FROM doc_mount_folders WHERE mountPointId = ?').run(existingId).changes;
    const move = (table: string): number =>
      tableExists(db, table) ? db.prepare(`UPDATE ${table} SET mountPointId = ? WHERE mountPointId = ?`).run(existingId, builtId).changes : 0;
    const folders = move('doc_mount_folders');
    const links = move('doc_mount_file_links');
    const chunks = move('doc_mount_chunks');
    // Somebody may have linked the store that was being built.
    for (const table of ['project_doc_mount_links', 'group_doc_mount_links']) {
      if (tableExists(db, table)) db.prepare(`DELETE FROM ${table} WHERE mountPointId = ?`).run(builtId);
    }
    // Its working name is free again before the settings are written.
    if (db.prepare('DELETE FROM doc_mount_points WHERE id = ?').run(builtId).changes !== 1) {
      throw new Error('the new contents are no longer there');
    }
    if (!writeSettingsUnlessConverting(existingId, settings, new Date().toISOString())) {
      throw new StoreSwapRefusedError(existingId, 'conversion');
    }
    afterCommit(() => {
      invalidateMountPoint(existingId);
      invalidateMountPoint(builtId);
    });
    return { removedLinks: removed.links, removedChunks: removed.chunks, foldersRemoved, folders, links, chunks };
  });
  log.debug('The contents of a document store were replaced', { mountPointId: existingId, builtId, ...counts });
}
