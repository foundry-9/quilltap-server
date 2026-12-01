/**
 * Folders Repository
 *
 * Backend-agnostic repository for Folder entities.
 * Works with SQLite through the database abstraction layer.
 * Handles CRUD operations and specialized queries for folder hierarchy management.
 */

import { Folder, FolderInput, FolderSchema } from '@/lib/schemas/types';
import { UserOwnedBaseRepository, CreateOptions } from './base.repository';
import { logger } from '@/lib/logger';
import { isUniqueConstraintError } from '../sqlite-errors';
import { TypedQueryFilter } from '../interfaces';

/**
 * Folders Repository
 * Implements CRUD operations for folders with user-scoping and hierarchy management.
 */
export class FoldersRepository extends UserOwnedBaseRepository<Folder> {
  constructor() {
    super('folders', FolderSchema);
  }

  // ============================================================================
  // CORE CRUD OPERATIONS
  // ============================================================================

  /**
   * Create a new folder
   * @param data The folder data (without id, createdAt, updatedAt)
   * @param options Optional CreateOptions to specify ID and createdAt (for sync)
   * @returns Promise<Folder> The created folder with generated id and timestamps
   */
  async create(
    data: Omit<FolderInput, 'id' | 'createdAt' | 'updatedAt'>,
    options?: CreateOptions
  ): Promise<Folder> {
    return this.safeQuery(
      async () => {
        const folder = await this._create(data, options);

        logger.info('Folder created', {
          folderId: folder.id,
          userId: data.userId,
          path: data.path,
          projectId: data.projectId,
        });

        return folder;
      },
      'Error creating folder',
      { userId: data.userId, path: data.path }
    );
  }

  /**
   * Find-or-create the folder at `path` — **the only sanctioned way to bring a
   * folder row into being for a path that may already have one.**
   *
   * Every caller used to hand-roll `findByPath` → `create`, and each copy had
   * the same two holes (bug 114):
   *
   *   - **The read can fail soft.** `findByPath` swallows query errors and
   *     returns `null` (its `safeQuery` fallback), which a hand-rolled guard
   *     cannot tell apart from "no such folder" — so a read failure mints a
   *     duplicate instead of surfacing. This is not hypothetical: until
   *     c180246b1 (2026-04-17) `FolderSchema.parentFolderId` was `.nullable()`
   *     without `.optional()` while the SQLite hydrator turns a NULL column
   *     into `undefined`, so *every* root-level folder failed validation on
   *     read and every image generation appended another row.
   *   - **The check and the insert are not atomic.** Two background jobs
   *     generating images into the same project run concurrently (the global
   *     in-flight cap is 4), both read `null`, and both insert. In the forked
   *     child it is worse still: writes are buffered and reads use a readonly
   *     connection, so a second job cannot see the first's buffered create at
   *     all. See docs/developer/BACKGROUND_JOBS_CHILD.md.
   *
   * The `(userId, COALESCE(projectId, ''), path)` unique index closes both: the
   * loser of a race takes a constraint violation and resolves to the winning
   * row rather than adding to the pile.
   *
   * In the forked job child this call is **buffered whole** and replayed by the
   * parent on its RW connection (`folders.ensureByPath` is a `write` in the
   * child proxy's `METHOD_OVERRIDES`), so an in-child caller receives the
   * synthetic `undefined` and **must discard the return value**.
   *
   * @param data The folder data; `projectId` null means general files
   * @returns Promise<Folder> The existing or newly created folder
   */
  async ensureByPath(
    data: Omit<FolderInput, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<Folder> {
    const projectId = data.projectId ?? null;

    const existing = await this.findByPath(data.userId, data.path, projectId);
    if (existing) {
      return existing;
    }

    try {
      return await this.create({ ...data, projectId });
    } catch (error) {
      if (!isUniqueConstraintError(error)) {
        throw error;
      }

      // Someone committed this path between our read and our insert. The
      // winning row is committed and visible, so resolve to it.
      const winner = await this.findByPath(data.userId, data.path, projectId);
      if (!winner) {
        // Unique conflict with nothing to reconcile to — surface it rather
        // than silently returning a folder that does not exist.
        throw error;
      }

      logger.debug('Reconciled concurrent folder create to existing folder', {
        userId: data.userId,
        path: data.path,
        projectId,
        folderId: winner.id,
      });

      return winner;
    }
  }

  /**
   * Update a folder
   * @param id The folder ID
   * @param data Partial folder data to update
   * @returns Promise<Folder | null> The updated folder if found, null otherwise
   */
  async update(id: string, data: Partial<Folder>): Promise<Folder | null> {
    return this.safeQuery(
      async () => {
        const updated = await this._update(id, data);

        if (updated) {
          logger.info('Folder updated', { folderId: id });
        } else {
          logger.warn('Folder not found for update', { folderId: id });
        }

        return updated;
      },
      'Error updating folder',
      { folderId: id }
    );
  }

  /**
   * Delete a folder
   * @param id The folder ID
   * @returns Promise<boolean> True if folder was deleted, false if not found
   */
  async delete(id: string): Promise<boolean> {
    return this.safeQuery(
      async () => {
        const result = await this._delete(id);

        if (result) {
          logger.info('Folder deleted', { folderId: id });
        } else {
          logger.warn('Folder not found for deletion', { folderId: id });
        }

        return result;
      },
      'Error deleting folder',
      { folderId: id }
    );
  }

  // ============================================================================
  // SPECIALIZED QUERIES
  // ============================================================================

  /**
   * Find a folder by its path within a user's scope
   * @param userId The user ID
   * @param path The folder path (normalized, e.g., "/documents/reports/")
   * @param projectId The project ID (null for general files)
   * @returns Promise<Folder | null> The folder if found, null otherwise
   */
  async findByPath(
    userId: string,
    path: string,
    projectId: string | null
  ): Promise<Folder | null> {
    return this.safeQuery(
      async () => {
        const query: TypedQueryFilter<Folder> = {
          userId,
          path,
          ...this.createNullableFilter('projectId', projectId),
        };

        const result = await this.findOneByFilter(query);

        if (!result) {
          return null;
        }

        return result;
      },
      'Error finding folder by path',
      { userId, path, projectId },
      null
    );
  }
}
