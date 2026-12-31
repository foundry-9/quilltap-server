/**
 * Embedding Status Repository
 *
 * Repository for tracking embedding status of entities (memories, files, etc.).
 * Used to monitor which items need embedding and handle failures.
 */

import { logger } from '@/lib/logger';
import {
  EmbeddingStatus,
  EmbeddableEntityType,
} from '@/lib/schemas/types';
import { AbstractBaseRepository, CreateOptions } from './base.repository';
import { isUniqueConstraintError } from '../sqlite-errors';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import { rawQuery } from '../manager';
import { embeddingFailureKind, type EmbeddingFailureKind } from '@/lib/embedding/failure-kind';
import { embeddingStatus } from '../tables/memory';

/** An entity that could not be embedded, why ({@link embeddingFailureKind}) and since when. */
export interface EmbeddingFailure {
  entityId: string;
  kind: EmbeddingFailureKind;
  failedAt: string;
}

const upsertChain = createKeyedLock('embedding-status.upsert');

/**
 * Embedding Status Repository
 *
 * Manages embedding status tracking for entities.
 */
export class EmbeddingStatusRepository extends AbstractBaseRepository<EmbeddingStatus> {
  constructor() {
    super(embeddingStatus);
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
   * Entity ids of a given type that can never be embedded under a profile, as
   * a Set: marked FAILED with an error `embeddingFailureKind` calls permanent
   * (oversize, over-context, NaN).
   *
   * The mismatched-dim reindex leaves them out — without this, every boot
   * would re-enqueue and re-pay for the same guaranteed failures. An entity
   * FAILED for a reason that may pass (a provider that was down through every
   * attempt) is not listed, so that the reindex tries it again. The start-up
   * repairs read the same answer with `listUnembeddableIds`.
   */
  async listUnembeddableEntityIds(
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
        const unembeddable = rows.filter((r) => embeddingFailureKind(r.error) === 'permanent');
        logger.debug('Listed entities that can never be embedded', {
          context: 'EmbeddingStatusRepository.listUnembeddableEntityIds',
          entityType,
          profileId,
          failed: rows.length,
          unembeddable: unembeddable.length,
        });
        return new Set(unembeddable.map((r) => r.entityId));
      },
      'Error listing unembeddable embedding-status entity ids',
      { entityType, profileId },
      new Set<string>()
    );
  }

  /**
   * The entities of a type that are marked FAILED under a profile. Throws when
   * they cannot be read: "none has failed" would send a text to the provider
   * that it has refused for good.
   */
  async findFailures(entityType: EmbeddableEntityType, profileId: string): Promise<EmbeddingFailure[]> {
    return this.safeQuery(
      async () => {
        const rows = await rawQuery<Array<{ entityId: string; error: string | null; updatedAt: string }>>(
          "SELECT entityId, error, updatedAt FROM embedding_status WHERE entityType = ? AND profileId = ? AND status = 'FAILED'",
          [entityType, profileId],
        );
        logger.debug('Read the embedding failures', { entityType, profileId, failures: rows.length });
        return rows.map((row) => ({ entityId: row.entityId, kind: embeddingFailureKind(row.error), failedAt: row.updatedAt }));
      },
      'Error reading embedding failures',
      { entityType, profileId },
    );
  }

  /** When a job last embedded something under a profile, whatever it was; null when none has. Throws when that cannot be read. */
  async findLastSuccessAt(profileId: string): Promise<string | null> {
    return this.safeQuery(
      async () => {
        const [row] = await rawQuery<Array<{ at: string | null }>>(
          "SELECT MAX(embeddedAt) AS at FROM embedding_status WHERE profileId = ? AND status = 'EMBEDDED'",
          [profileId],
        );
        return row?.at ?? null;
      },
      'Error reading the last successful embedding',
      { profileId },
    );
  }

  /**
   * Create a new status record
   */
  async create(
    data: Omit<EmbeddingStatus, 'id' | 'createdAt' | 'updatedAt'>,
    options?: CreateOptions
  ): Promise<EmbeddingStatus> {
    return this.safeWrite(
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
    return this.safeWrite(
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

        return this.readForUpdate(id);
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
   * were lost without an error.
   */
  async markAsEmbedded(
    entityType: EmbeddableEntityType,
    entityId: string,
    profileId: string
  ): Promise<EmbeddingStatus | null> {
    return this.upsertStatus('markAsEmbedded', entityType, entityId, profileId, {
      status: 'EMBEDDED',
      embeddedAt: this.getCurrentTimestamp(),
      error: null,
    });
  }

  /**
   * Mark entity as failed: for good, or after the last attempt of a failure
   * that may pass. The stored `error` tells which (`embeddingFailureKind`).
   * From the job child it travels at once, since the job that makes the second
   * kind fails (`SPECIAL_WRITES`).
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
    error: string
  ): Promise<EmbeddingStatus | null> {
    return this.upsertStatus('markAsFailed', entityType, entityId, profileId, {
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
   * Mark all entities as pending for a profile (for re-embedding). `olderThan`
   * leaves the rows written at that time or later: a job's write lands when it
   * commits, and one embedded meanwhile, that the job never saw, stays embedded.
   */
  async markAllPendingByProfileId(profileId: string, options: { olderThan?: string } = {}): Promise<number> {
    return this.safeWrite(
      async () => {
        const collection = await this.getCollection();
        const now = this.getCurrentTimestamp();

        const result = await collection.updateMany(
          { profileId, ...(options.olderThan ? { updatedAt: { $lt: options.olderThan } } : {}) },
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
    return this.safeWrite(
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
    return this.safeWrite(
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
   * Every distinct entity id with a status row of `entityType`, any profile.
   * Read by the prune that drops rows for entities that are gone (#624).
   */
  async listEntityIdsByType(entityType: EmbeddableEntityType): Promise<string[]> {
    return this.safeQuery(
      async () => {
        const rows = await rawQuery<Array<{ entityId: string }>>(
          'SELECT DISTINCT entityId FROM embedding_status WHERE entityType = ?',
          [entityType],
        );
        return rows.map(r => r.entityId);
      },
      'Error listing embedding status entity ids',
      { entityType },
      []
    );
  }

  /**
   * Every distinct profile id that has status rows.
   */
  async listProfileIds(): Promise<string[]> {
    return this.safeQuery(
      async () => {
        const rows = await rawQuery<Array<{ profileId: string }>>(
          'SELECT DISTINCT profileId FROM embedding_status',
        );
        return rows.map(r => r.profileId);
      },
      'Error listing embedding status profile ids',
      {},
      []
    );
  }

  /**
   * Delete the status rows of these entities, for every profile.
   */
  async deleteByEntityIds(
    entityType: EmbeddableEntityType,
    entityIds: string[],
    { keepEmbeddedSince }: { keepEmbeddedSince?: string } = {},
  ): Promise<number> {
    if (entityIds.length === 0) return 0;
    return this.safeWrite(
      async () => {
        const collection = await this.getCollection();
        let deleted = 0;
        for (let i = 0; i < entityIds.length; i += 500) {
          const result = await collection.deleteMany({
            entityType,
            entityId: { $in: entityIds.slice(i, i + 500) },
            ...(keepEmbeddedSince === undefined ? {} : { $or: [{ status: { $ne: 'EMBEDDED' } }, { embeddedAt: { $lt: keepEmbeddedSince } }] }),
          });
          deleted += result.deletedCount;
        }
        logger.debug('Deleted embedding status rows by entity ids', { entityType, requested: entityIds.length, deleted });
        return deleted;
      },
      'Error deleting embedding status by entity ids',
      { entityType, count: entityIds.length }
    );
  }

  /**
   * Delete every status row of a profile (the profile is being deleted, #624).
   */
  async deleteByProfileId(profileId: string): Promise<number> {
    return this.safeWrite(
      async () => {
        const collection = await this.getCollection();
        const result = await collection.deleteMany({ profileId });
        logger.debug('Deleted embedding status rows for profile', { profileId, deleted: result.deletedCount });
        return result.deletedCount;
      },
      'Error deleting embedding status by profile',
      { profileId }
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
