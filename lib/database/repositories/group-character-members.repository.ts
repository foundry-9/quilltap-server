/**
 * Group Character Members Repository
 *
 * Backend-agnostic repository for GroupCharacterMember entities — the
 * many-to-many join table between groups and characters.
 * Lives in the dedicated mount index database (quilltap-mount-index.db)
 * via `AbstractDedicatedDbRepository`, co-located with the other
 * group join table (group_doc_mount_links).
 *
 * Note: both groupId and characterId reference rows in the main database
 * (groups.id / characters.id). `findByCharacterId` is the hot path for
 * per-responding-character tier resolution.
 *
 * When the mount index DB is in degraded mode (corruption, permissions, etc.),
 * getCollection() throws and all safeQuery fallbacks kick in — returning
 * empty arrays, null, etc. The rest of the app continues normally.
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { GroupCharacterMember } from '@/lib/schemas/mount-index.types';
import { AbstractDedicatedDbRepository } from './dedicated-db.repository';
import type { EveryRow } from './every-row';
import { TypedQueryFilter } from '../interfaces';
import { requireMountIndexDb } from '../backends/sqlite/mount-index-guard';
import { unitOfWork } from '../unit-of-work';
import { logger } from '@/lib/logger';
import { groupCharacterMembers } from '../tables/mount-index';

/**
 * Group Character Members Repository
 * Implements CRUD operations for the group-to-character join table.
 * Uses the mount index database instead of the main database.
 */
export class GroupCharacterMembersRepository extends AbstractDedicatedDbRepository<GroupCharacterMember> {
  constructor() {
    super(groupCharacterMembers, { acquireDb: requireMountIndexDb });
  }

  /**
   * The table's two indexes: `characterId` (the hot path) and UNIQUE
   * `(groupId, characterId)`, the hard guarantee against a duplicate
   * membership. `create-group-join-tables-v1` creates them too, but it stands
   * down when both group tables already exist, and this repository can be the
   * one that made the table (a migration that ensures every mount-index table
   * before that one runs, or any first access on a mount index without it).
   * The generated DDL carries neither, so they are guaranteed here.
   *
   * A table that somehow holds duplicate memberships loses the later copy of
   * each before the unique index is built, as the owner-link tables do.
   */
  protected override onTableEnsured(db: DatabaseType): void {
    const table = this.collectionName;
    const uniqueIndex = `idx_${table}_group_char`;
    const hasUniqueIndex = db.prepare(
      `SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?`
    ).get(uniqueIndex) !== undefined;

    if (!hasUniqueIndex) {
      const removed = unitOfWork('mountIndex', 'Group membership index', ({ db }) => {
        const duplicates = db.prepare(
          `DELETE FROM "${table}"
            WHERE EXISTS (
              SELECT 1 FROM "${table}" AS older
               WHERE older."groupId" = "${table}"."groupId"
                 AND older."characterId" = "${table}"."characterId"
                 AND (older."createdAt" < "${table}"."createdAt"
                      OR (older."createdAt" = "${table}"."createdAt" AND older."id" < "${table}"."id"))
            )`
        ).run().changes;
        db.exec(
          `CREATE UNIQUE INDEX IF NOT EXISTS "${uniqueIndex}" ON "${table}" ("groupId", "characterId")`
        );
        return duplicates;
      });
      if (removed > 0) {
        logger.warn('Removed duplicate group memberships before indexing the pair', { table, removed });
      }
      logger.debug('Created the unique group membership index', { table, index: uniqueIndex, removed });
    }

    db.exec(
      `CREATE INDEX IF NOT EXISTS "idx_${table}_characterId" ON "${table}" ("characterId")`
    );
  }

  // ============================================================================
  // Custom query methods
  // ============================================================================

  /**
   * Every membership of a group, and the ones that had to be left out.
   *
   * @throws RepositoryReadError
   */
  async readEveryOfGroup(groupId: string): Promise<EveryRow<GroupCharacterMember>> {
    return this.readEveryWhere({ groupId } as TypedQueryFilter<GroupCharacterMember>);
  }

  /**
   * Find all memberships for a group.
   * @param groupId The group ID
   * @returns Promise<GroupCharacterMember[]> Array of memberships for the group
   */
  async findByGroupId(groupId: string): Promise<GroupCharacterMember[]> {
    return this.safeQuery(
      async () => {
        const results = await this.findByFilter(
          { groupId } as TypedQueryFilter<GroupCharacterMember>
        );
        return results;
      },
      'Error finding group memberships by group ID',
      { groupId },
      []
    );
  }

  /**
   * Find all memberships for a character. Hot path for tier resolution.
   * @param characterId The character ID
   * @returns Promise<GroupCharacterMember[]> Array of memberships for the character
   */
  async findByCharacterId(characterId: string): Promise<GroupCharacterMember[]> {
    return this.safeQuery(
      async () => {
        const results = await this.findByFilter(
          { characterId } as TypedQueryFilter<GroupCharacterMember>
        );
        return results;
      },
      'Error finding group memberships by character ID',
      { characterId },
      []
    );
  }

  /**
   * Add a character to a group. Idempotent: the membership is found or
   * created by (groupId, characterId), the read is strict, and a lost race on
   * the unique index resolves to the membership that won (#414).
   *
   * @param groupId The group ID
   * @param characterId The character ID
   * @returns Promise<GroupCharacterMember> The existing or newly created membership
   */
  async addMember(groupId: string, characterId: string): Promise<GroupCharacterMember> {
    const { row, created } = await this.upsertByKey({
      key: { groupId, characterId },
      create: () => ({ groupId, characterId } as Omit<GroupCharacterMember, 'id' | 'createdAt' | 'updatedAt'>),
    });
    logger.debug('Group membership ensured', { groupId, characterId, membershipId: row.id, created });
    return row;
  }

  /**
   * Remove a character from a group.
   * Deletes the membership matching both groupId and characterId.
   *
   * @param groupId The group ID
   * @param characterId The character ID
   * @returns Promise<boolean> True if a membership was deleted, false if none existed
   */
  async removeMember(groupId: string, characterId: string): Promise<boolean> {
    return this.safeWrite(
      async () => {

        const count = await this.deleteMany({
          groupId,
          characterId,
        } as TypedQueryFilter<GroupCharacterMember>);

        const deleted = count > 0;

        return deleted;
      },
      'Error removing character from group',
      { groupId, characterId }
    );
  }

  /**
   * Delete every membership of a group, which has just been deleted itself.
   *
   * @returns how many memberships went
   * @throws when they cannot be deleted
   */
  async deleteByGroupId(groupId: string): Promise<number> {
    const removed = await this.deleteMany({ groupId } as TypedQueryFilter<GroupCharacterMember>);
    logger.debug('Deleted the memberships of a group', { groupId, removed });
    return removed;
  }

  /**
   * Delete every membership of a character, which has just been deleted itself.
   *
   * @returns how many memberships went
   * @throws when they cannot be deleted
   */
  async deleteByCharacterId(characterId: string): Promise<number> {
    const removed = await this.deleteMany({ characterId } as TypedQueryFilter<GroupCharacterMember>);
    logger.debug('Deleted the memberships of a character', { characterId, removed });
    return removed;
  }
}
