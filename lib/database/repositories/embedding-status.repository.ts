/**
 * Embedding Status Repository
 *
 * Repository for tracking embedding status of entities (memories, files, etc.).
 * Used to monitor which items need embedding and handle failures.
 */

import { logger } from '@/lib/logger';
import {
  EmbeddingStatus,
  EmbeddingStatusSchema,
  EmbeddableEntityType,
} from '@/lib/schemas/types';
import { AbstractBaseRepository, CreateOptions } from './base.repository';
import { isUniqueConstraintError } from '../sqlite-errors';
import { createKeyedWriteChain } from './keyed-write-chain';
import { rawQuery } from '../manager';

const upsertChain = createKeyedWriteChain('embedding-status.upsert');

/**
 * Embedding Status Repository
 *
 * Manages embedding status tracking for entities.
 */
export class EmbeddingStatusRepository extends AbstractBaseRepository<EmbeddingStatus> {
  constructor() {
    super('embedding_status', EmbeddingStatusSchema);
  }

  // ============================================================================
  // CRUD OPERATIONS
  // ============================================================================

  /**
   * Find status by ID
   */
  async findById(id: string): Promise<EmbeddingStatus | null> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        return await collection.findOne({ id });
      },
      'Error finding embedding status by ID',
      { id },
      null
    );
  }

  /**
   * Find all status records
   */
  async findAll(): Promise<EmbeddingStatus[]> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        return await collection.find({});
      },
      'Error finding all embedding statuses',
      {},
      []
    );
  }

  /**
   * Entity ids of a given type marked FAILED for a profile, as a Set.
   *
   * Used by the mismatched-dim reindex scope and the startup dimension
   * reconcile to exclude deterministically-unembeddable rows (oversize,
   * over-context, NaN inputs) — without this, every boot would re-enqueue
   * and re-pay for the same guaranteed failures.
   */
  async listFailedEntityIds(
    entityType: EmbeddableEntityType,
    profileId: string
  ): Promise<Set<string>> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        const rows = await collection.find({
          entityType,
          profileId,
          status: 'FAILED',
        });
        return new Set(rows.map((r) => r.entityId));
      },
      'Error listing FAILED embedding-status entity ids',
      { entityType, profileId },
      new Set<string>()
    );
  }

  /**
   * Create a new status record
   */
  async create(
    data: Omit<EmbeddingStatus, 'id' | 'createdAt' | 'updatedAt'>,
    options?: CreateOptions
  ): Promise<EmbeddingStatus> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        const now = this.getCurrentTimestamp();

        const status: EmbeddingStatus = {
          id: options?.id || this.generateId(),
          ...data,
          createdAt: options?.createdAt || now,
          updatedAt: now,
        };

        const validated = this.validate(status);
        await collection.insertOne(validated);

        return validated;
      },
      'Error creating embedding status',
      { entityType: data.entityType, entityId: data.entityId, profileId: data.profileId }
    );
  }

  /**
   * Update a status record
   */
  async update(id: string, data: Partial<EmbeddingStatus>): Promise<EmbeddingStatus | null> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        const now = this.getCurrentTimestamp();

        // Remove immutable fields
        const updateData = { ...data };
        delete updateData.id;
        delete updateData.createdAt;

        const result = await collection.updateOne(
          { id },
          { $set: { ...updateData, updatedAt: now } }
        );

        if (result.modifiedCount === 0) {
          return null;
        }

        return this.findById(id);
      },
      'Error updating embedding status',
      { id }
    );
  }

  /**
   * Mark entity as embedded.
   *
   * Upserts: creates the status row when none exists for
   * (entityType, entityId, profileId). The old find-then-update shape silently
   * returned null for entities that never got a PENDING row — which, after the
   * enqueue-time upsert paths were removed (see scheduleEmbedding's removal in
   * lib/embedding/embedding-job-scheduler.ts and the reindex batch-insert
   * refactor), was *every* newly-minted entity — so EMBEDDED/FAILED outcomes
   * were lost without an error. `userId` is required for row creation; the
   * embedding-generate handler passes `job.userId`.
   */
  async markAsEmbedded(
    entityType: EmbeddableEntityType,
    entityId: string,
    profileId: string,
    userId: string
  ): Promise<EmbeddingStatus | null> {
    return this.upsertStatus('markAsEmbedded', entityType, entityId, profileId, userId, {
      status: 'EMBEDDED',
      embeddedAt: this.getCurrentTimestamp(),
      error: null,
    });
  }

  /**
   * Mark entity as failed.
   *
   * Upserts for the same reason as {@link markAsEmbedded} — a permanent
   * embedding failure must land a FAILED row even when no PENDING row was ever
   * created, or the startup reconcile re-attempts the same unembeddable entity
   * on every boot.
   */
  async markAsFailed(
    entityType: EmbeddableEntityType,
    entityId: string,
    profileId: string,
    error: string,
    userId: string
  ): Promise<EmbeddingStatus | null> {
    return this.upsertStatus('markAsFailed', entityType, entityId, profileId, userId, {
      status: 'FAILED',
      error,
    });
  }

  /**
   * Shared upsert behind {@link markAsEmbedded} / {@link markAsFailed}: apply
   * `fields` to the existing (entityType, entityId, profileId) row, or create
   * the row when none exists. On update `fields` is applied as-is (so a
   * FAILED mark leaves `embeddedAt` untouched); on create it is layered over
   * an `embeddedAt: null` default so the new row is complete.
   */
  private async upsertStatus(
    method: 'markAsEmbedded' | 'markAsFailed',
    entityType: EmbeddableEntityType,
    entityId: string,
    profileId: string,
    userId: string,
    fields: { status: EmbeddingStatus['status']; error: string | null; embeddedAt?: string | null }
  ): Promise<EmbeddingStatus | null> {
    // One upsert per (entityType, entityId, profileId) at a time, a strict
    // read (a failed read throws rather than reading as "no row"), and a lost
    // race on the unique constraint resolved to the winning row (#207).
    return upsertChain(`${entityType}|${entityId}|${profileId}`, async () => {
      const existing = await this.findByEntityStrict(entityType, entityId, profileId);
      if (existing) {
        return this.update(existing.id, fields);
      }

      logger.debug(`Creating embedding status row on ${method} (no existing row)`, {
        context: `EmbeddingStatusRepository.${method}`,
        entityType,
        entityId,
        profileId,
      });
      try {
        return await this.create({
          userId,
          entityType,
          entityId,
          profileId,
          embeddedAt: null,
          ...fields,
        });
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error;
        const winner = await this.findByEntityStrict(entityType, entityId, profileId);
        if (!winner) throw error;
        logger.debug('Reconciled concurrent embedding status create to the existing row', {
          context: `EmbeddingStatusRepository.${method}`,
          entityType,
          entityId,
          profileId,
          statusId: winner.id,
        });
        return this.update(winner.id, fields);
      }
    });
  }

  /** The (entityType, entityId, profileId) row; a read failure throws rather than reading as "no row". */
  private async findByEntityStrict(
    entityType: EmbeddableEntityType,
    entityId: string,
    profileId: string
  ): Promise<EmbeddingStatus | null> {
    return this.findOneByFilterOrThrow({ entityType, entityId, profileId });
  }

  /**
   * Mark all entities as pending for a profile (for re-embedding)
   */
  async markAllPendingByProfileId(profileId: string): Promise<number> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        const now = this.getCurrentTimestamp();

        const result = await collection.updateMany(
          { profileId },
          {
            $set: {
              status: 'PENDING',
              embeddedAt: null,
              error: null,
              updatedAt: now,
            },
          }
        );

        logger.info('Marked all embeddings as pending for profile', {
          context: 'EmbeddingStatusRepository.markAllPendingByProfileId',
          profileId,
          modifiedCount: result.modifiedCount,
        });

        return result.modifiedCount;
      },
      'Error marking all embeddings as pending',
      { profileId }
    );
  }

  /**
   * Delete a status record
   */
  async delete(id: string): Promise<boolean> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        const result = await collection.deleteOne({ id });

        if (result.deletedCount > 0) {
          return true;
        }

        return false;
      },
      'Error deleting embedding status',
      { id }
    );
  }

  /**
   * Delete status by entity
   */
  async deleteByEntity(
    entityType: EmbeddableEntityType,
    entityId: string
  ): Promise<number> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        const result = await collection.deleteMany({
          entityType,
          entityId,
        });

        return result.deletedCount;
      },
      'Error deleting embedding status by entity',
      { entityType, entityId }
    );
  }

  /**
   * Embedding statistics for a profile: one grouped COUNT, never the rows.
   * `total` counts every row of the profile, whatever its status.
   */
  async getStatsByProfileId(profileId: string): Promise<{
    total: number;
    pending: number;
    embedded: number;
    failed: number;
  }> {
    return this.safeQuery(
      async () => {
        const rows = await rawQuery<Array<{ status: string | null; n: number | bigint }>>(
          'SELECT status, COUNT(*) AS n FROM embedding_status WHERE profileId = ? GROUP BY status',
          [profileId],
        );
        const stats = { total: 0, pending: 0, embedded: 0, failed: 0 };
        for (const row of rows) {
          const n = Number(row.n);
          stats.total += n;
          if (row.status === 'PENDING') stats.pending = n;
          else if (row.status === 'EMBEDDED') stats.embedded = n;
          else if (row.status === 'FAILED') stats.failed = n;
        }
        logger.debug('Counted embedding statuses for profile', { profileId, ...stats });
        return stats;
      },
      'Error getting embedding stats',
      { profileId },
      { total: 0, pending: 0, embedded: 0, failed: 0 }
    );
  }
}
