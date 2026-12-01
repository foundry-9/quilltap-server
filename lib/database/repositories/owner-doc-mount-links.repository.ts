/**
 * Owner Document Mount Links Repository
 *
 * The shared body of the join tables that link an owner in the main database
 * (a project, a group) to a document store. The rows live in the dedicated
 * mount index database (quilltap-mount-index.db) via
 * `AbstractDedicatedDbRepository`, beside the mount data they point at.
 *
 * A subclass names its table, schema, the column holding the owner's id and
 * the owner's noun for error messages, and exposes the owner-axis finder under
 * its own name (`findByProjectId`, `findByGroupId`).
 *
 * When the mount index DB is in degraded mode (corruption, permissions, etc.),
 * getCollection() throws and the safeQuery fallbacks kick in: finders return
 * empty arrays and the rest of the app continues normally.
 *
 * One link per (owner, store). `link()` reads before it inserts, which two
 * callers can do at once, so a unique index on the pair backs it and the
 * loser of a race resolves to the row that won. The index is ensured here, on
 * first table access, because the migrations that also create it do not run
 * on every install: the schema translator emits no unique index, and on a
 * fresh instance the project table's migration has nothing to convert.
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { CreateOptions } from './base.repository';
import { AbstractDedicatedDbRepository } from './dedicated-db.repository';
import { BaseEntity, TypedQueryFilter } from '../interfaces';
import { requireMountIndexDb } from '../backends/sqlite/mount-index-guard';
import { isUniqueConstraintError } from '../sqlite-errors';
import { isReadOnlyHandle } from './mount-index-case-repair';

/** A link row: an owner column (named by the subclass) and the store it points at. */
export interface OwnerDocMountLink extends BaseEntity {
  mountPointId: string;
}

export interface OwnerDocMountLinksOptions<T> {
  /** The column holding the owner's id. */
  ownerKey: keyof T & string;
  /** The owner in lower case, as error messages name it ("group"). */
  ownerNoun: string;
  /**
   * The name of the unique `(ownerKey, mountPointId)` index: the one the
   * table's migration gave it, so an instance the migration reached and one
   * it did not end up with the same index and neither gets two.
   */
  uniquePairIndex: string;
}

export abstract class OwnerDocMountLinksRepository<
  T extends OwnerDocMountLink,
> extends AbstractDedicatedDbRepository<T> {
  protected readonly ownerKey: keyof T & string;
  protected readonly ownerNoun: string;
  private readonly uniquePairIndex: string;

  constructor(collectionName: string, schema: z.ZodType, options: OwnerDocMountLinksOptions<T>) {
    super(collectionName, schema, { dbTarget: 'mountIndex', acquireDb: requireMountIndexDb });
    this.ownerKey = options.ownerKey;
    this.ownerNoun = options.ownerNoun;
    this.uniquePairIndex = options.uniquePairIndex;
  }

  /**
   * Extra DDL, run once after the generated statements on first access: the
   * unique `(ownerKey, mountPointId)` index and an index on `mountPointId`
   * (the store-delete and "who links this store" lookups).
   *
   * A table that never had the unique index may hold the duplicates it would
   * have refused, and the index cannot be created over them. So, only when
   * the index is missing, exact duplicate pairs are removed first, keeping
   * the oldest row of each (ties broken by id). The rows are identical in
   * everything that matters (same owner, same store), so nothing is lost.
   *
   * Does nothing on a handle that must not be written (the job child): the
   * parent runs this on its own first access.
   */
  protected override onTableEnsured(db: DatabaseType): void {
    const table = this.collectionName;
    if (isReadOnlyHandle(db)) {
      logger.debug('Owner-link indexes left to the parent: this handle must not be written', { table });
      return;
    }

    const hasUniqueIndex = db.prepare(
      `SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?`
    ).get(this.uniquePairIndex) !== undefined;

    if (!hasUniqueIndex) {
      const removed = db.transaction(() => {
        const duplicates = db.prepare(
          `DELETE FROM "${table}"
            WHERE EXISTS (
              SELECT 1 FROM "${table}" AS older
               WHERE older."${this.ownerKey}" = "${table}"."${this.ownerKey}"
                 AND older."mountPointId" = "${table}"."mountPointId"
                 AND (older."createdAt" < "${table}"."createdAt"
                      OR (older."createdAt" = "${table}"."createdAt" AND older."id" < "${table}"."id"))
            )`
        ).run().changes;
        db.exec(
          `CREATE UNIQUE INDEX IF NOT EXISTS "${this.uniquePairIndex}" ` +
          `ON "${table}" ("${this.ownerKey}", "mountPointId")`
        );
        return duplicates;
      })();
      if (removed > 0) {
        logger.warn('Removed duplicate owner-to-store links before indexing the pair', { table, removed });
      }
      logger.debug('Created the unique owner-to-store link index', { table, index: this.uniquePairIndex, removed });
    }

    db.exec(
      `CREATE INDEX IF NOT EXISTS "idx_${table}_mountPointId" ON "${table}" ("mountPointId")`
    );
  }

  // ============================================================================
  // Abstract method implementations
  // ============================================================================

  async create(data: Omit<T, 'id' | 'createdAt' | 'updatedAt'>, options?: CreateOptions): Promise<T> {
    return this._create(data, options);
  }

  async update(id: string, data: Partial<T>): Promise<T | null> {
    return this._update(id, data);
  }

  async delete(id: string): Promise<boolean> {
    return this._delete(id);
  }

  // ============================================================================
  // Link queries
  // ============================================================================

  /** The filter for one owner's links, optionally narrowed to one store. */
  protected ownerFilter(ownerId: string, mountPointId?: string): TypedQueryFilter<T> {
    return {
      [this.ownerKey]: ownerId,
      ...(mountPointId === undefined ? {} : { mountPointId }),
    } as TypedQueryFilter<T>;
  }

  /** Every link an owner has. Subclasses expose it under the owner's name. */
  protected findByOwnerId(ownerId: string): Promise<T[]> {
    return this.safeQuery(
      () => this.findByFilter(this.ownerFilter(ownerId)),
      `Error finding links by ${this.ownerNoun} ID`,
      { [this.ownerKey]: ownerId },
      []
    );
  }

  /** Every link that points at a store. */
  async findByMountPointId(mountPointId: string): Promise<T[]> {
    return this.safeQuery(
      () => this.findByFilter({ mountPointId } as TypedQueryFilter<T>),
      'Error finding links by mount point ID',
      { mountPointId },
      []
    );
  }

  /**
   * Link an owner to a store. An existing link is returned as it stands, so
   * linking twice never makes a second row.
   *
   * The read and the insert are not atomic. When another caller's insert
   * lands between them, this one takes a unique-constraint violation on the
   * pair index and resolves to the row that won rather than failing or adding
   * a second.
   */
  async link(ownerId: string, mountPointId: string): Promise<T> {
    const pair = this.ownerFilter(ownerId, mountPointId);
    const context = { [this.ownerKey]: ownerId, mountPointId };
    const existing = await this.safeQuery(
      () => this.findOneByFilter(pair),
      `Error linking ${this.ownerNoun} to mount point`,
      context
    );
    if (existing) {
      return existing;
    }

    try {
      return await this._create(
        { [this.ownerKey]: ownerId, mountPointId } as unknown as Omit<T, 'id' | 'createdAt' | 'updatedAt'>
      );
    } catch (error) {
      if (!isUniqueConstraintError(error)) {
        throw error;
      }
      // The winner is committed and visible; resolve to it.
      const winner = await this.findOneByFilter(pair);
      if (!winner) {
        // A unique conflict with nothing to resolve to: surface it.
        throw error;
      }
      logger.debug(`Resolved a concurrent ${this.ownerNoun} link to the row that won`, {
        ...context,
        linkId: winner.id,
      });
      return winner;
    }
  }

  /**
   * Unlink an owner from a store.
   * @returns true if a link was deleted, false if none existed
   */
  async unlink(ownerId: string, mountPointId: string): Promise<boolean> {
    return this.safeQuery(
      async () => (await this.deleteMany(this.ownerFilter(ownerId, mountPointId))) > 0,
      `Error unlinking ${this.ownerNoun} from mount point`,
      { [this.ownerKey]: ownerId, mountPointId }
    );
  }
}
