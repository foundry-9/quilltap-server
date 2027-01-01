/**
 * Document Mount Folders Repository
 *
 * Manages explicit folder rows for database-backed mount points. Filesystem-backed
 * stores derive folder structure from the OS; database-backed stores maintain folders
 * as first-class rows with parent pointers and denormalised paths for fast lookup.
 *
 * When the mount index DB is in degraded mode, getCollection() throws and all
 * safeQuery fallbacks kick in — matching the pattern used by other mount-index repos.
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { logger } from '@/lib/logger';
import { DocMountFolder } from '@/lib/schemas/mount-index.types';
import { AbstractDedicatedDbRepository } from './dedicated-db.repository';
import type { EveryRow } from './every-row';
import { TypedQueryFilter } from '../interfaces';
import { requireMountIndexDb } from '../backends/sqlite/mount-index-guard';
import { ensureFolderNocaseUniqueIndex, ensureFolderPathUniqueIndex } from './mount-index-case-repair';
import { foldStorePath } from '@/lib/mount-index/store-path-fold';
import { getRepositories } from '@/lib/repositories/locator';
import { backfillFolderRowsForMountPoint } from '@/lib/mount-index/database-store';
import { getErrorMessage } from '@/lib/error-utils';
import { docMountFolders } from '../tables/mount-index';

/**
 * Document Mount Folders Repository
 * Implements CRUD operations and queries for document mount folders.
 * Uses the mount index database instead of the main database.
 */
export class DocMountFoldersRepository extends AbstractDedicatedDbRepository<DocMountFolder> {
  constructor() {
    super(docMountFolders, { acquireDb: requireMountIndexDb });
  }

  /**
   * Extra indexes, run once after the generated DDL on first access.
   */
  protected override onTableEnsured(db: DatabaseType): void {
    // Case-insensitive unique constraint on (mountPointId, parentId, name):
    // sibling folders may never differ only by casing. Runs a repair scan
    // every init (catching out-of-band edits, and swapping out the legacy
    // case-sensitive index on older databases) before guaranteeing the
    // NOCASE index.
    ensureFolderNocaseUniqueIndex(db);

    // One folder row per path in a store, and the fast path lookup. Unique,
    // as the provisioning migrations have always created it (#750).
    ensureFolderPathUniqueIndex(db);
  }

  /**
   * One-time folder backfill for database-backed mounts.
   *
   * CRITICAL: this runs from `afterTableReady`, i.e. AFTER the base class has
   * marked the table ensured. The backfill calls `ensureFolderPath`, which
   * calls back into this repo's `getCollection`; were the flag not set yet,
   * the recursive call would re-enter the init block and re-run the
   * backfill, recursively forever. With the flag set, the recursive calls
   * get a valid collection and proceed.
   */
  protected override async afterTableReady(db: DatabaseType): Promise<void> {
    // Check PRAGMA user_version to determine if backfill is needed.
    // The user_version bump is the source of truth for "backfill has run on
    // this DB" across process restarts.
    try {
      const versionResult = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
      const currentVersion = versionResult?.user_version ?? 0;

      if (currentVersion < 1) {
        // Get the container before the bump: if it cannot be had (no
        // builder registered), the throw leaves user_version at 0 and the
        // backfill runs on a later start instead of being marked done.
        const repos = getRepositories();

        // Optimistically bump user_version FIRST so that even if this
        // process is killed mid-backfill, the next start doesn't repeat
        // the same partial work. A missed-folder backfill row is a
        // tolerable downside; an infinite-loop OOM is not.
        db.exec('PRAGMA user_version = 1');

        const mounts = await repos.docMountPoints.findAll();
        const dbBackedMounts = mounts.filter(m => m.mountType === 'database');

        for (const mount of dbBackedMounts) {
          try {
            await backfillFolderRowsForMountPoint(mount.id);
          } catch (err) {
            logger.warn('Failed to backfill folder rows for mount point', {
              mountPointId: mount.id,
              error: getErrorMessage(err),
            });
          }
        }
      }
    } catch (err) {
      logger.warn('Failed to run folder backfill', {
        error: getErrorMessage(err),
      });
    }
  }

  // ============================================================================
  // Custom query methods
  // ============================================================================

  /**
   * Find a folder by mount point and relative path. Case-insensitive with an
   * exact-match fast path: the folder namespace is case-insensitive (sibling
   * names are unique except by casing), so `Lore/Maps` resolves the folder
   * stored as `lore/maps`. Matches the LOWER()-based file-path lookups
   * (ASCII-only, `foldStorePath`).
   * @param mountPointId The mount point ID
   * @param path The relative path ('' for root)
   * @returns Promise<DocMountFolder | null> The folder if found
   */
  async findByMountPointAndPath(
    mountPointId: string,
    path: string
  ): Promise<DocMountFolder | null> {
    return this.safeQuery(
      async () => {
        const exact = await this.findOneByFilter({
          mountPointId,
          path,
        } as TypedQueryFilter<DocMountFolder>);
        if (exact) return exact;
        // The store's NOCASE rule (ASCII only) — never `toLowerCase()`, which
        // would equate `Café` with a distinct `CAFÉ` folder row (#224).
        const needle = foldStorePath(path);
        const all = await this.findByFilter({
          mountPointId,
        } as TypedQueryFilter<DocMountFolder>);
        const match = all.find(f => foldStorePath(f.path) === needle) ?? null;
        logger.debug('Folder lookup fell back to the NOCASE path fold', {
          mountPointId, path, found: Boolean(match),
        });
        return match;
      },
      'Error finding folder by mount point and path',
      { mountPointId, path },
      null
    );
  }

  /**
   * Find all child folders for a given parent folder.
   * @param mountPointId The mount point ID
   * @param parentId The parent folder ID (or null for root children)
   * @returns Promise<DocMountFolder[]> Array of child folders
   */
  async findChildren(
    mountPointId: string,
    parentId: string | null
  ): Promise<DocMountFolder[]> {
    return this.safeQuery(
      async () =>
        this.findByFilter({
          mountPointId,
          parentId,
        } as TypedQueryFilter<DocMountFolder>),
      'Error finding child folders',
      { mountPointId, parentId },
      []
    );
  }

  /**
   * Every folder of a store, and the ones that had to be left out.
   *
   * @throws RepositoryReadError
   */
  async readEveryOfMountPoint(mountPointId: string): Promise<EveryRow<DocMountFolder>> {
    return this.readEveryWhere({ mountPointId } as TypedQueryFilter<DocMountFolder>);
  }

  /**
   * Where every folder of a store is filed, from the columns alone, so that one
   * whose row is damaged is in it too. The values are not checked.
   *
   * @throws RepositoryReadError
   */
  async readPlacesOfMountPoint(mountPointId: string): Promise<Array<{ id: string; path: unknown; parentId: unknown }>> {
    return this.safeQuery(async () => {
      const rows = (await this.ensureRawDb())
        .prepare('SELECT "id", "path", "parentId" FROM "doc_mount_folders" WHERE "mountPointId" = ?')
        .all(mountPointId) as Array<{ id: string; path: unknown; parentId: unknown }>;
      logger.debug('Read where the folders of a store are filed', { mountPointId, folders: rows.length });
      return rows;
    }, 'Error reading where the folders of a store are filed', { mountPointId });
  }

  /**
   * Find all folders for a mount point.
   * @param mountPointId The mount point ID
   * @returns Promise<DocMountFolder[]> Array of all folders in the mount point
   */
  async findByMountPointId(mountPointId: string): Promise<DocMountFolder[]> {
    return this.safeQuery(
      async () =>
        this.findByFilter({
          mountPointId,
        } as TypedQueryFilter<DocMountFolder>),
      'Error finding folders by mount point ID',
      { mountPointId },
      []
    );
  }

  /**
   * Delete all folders for a mount point.
   * @param mountPointId The mount point ID
   * @returns Promise<void>
   */
  async deleteByMountPointId(mountPointId: string): Promise<void> {
    return this.safeWrite(
      async () => {
        await this.deleteMany({
          mountPointId,
        } as TypedQueryFilter<DocMountFolder>);
      },
      'Error deleting folders by mount point ID',
      { mountPointId }
    );
  }
}
