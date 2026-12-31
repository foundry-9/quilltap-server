/**
 * Users Repository
 *
 * Backend-agnostic repository for User entities.
 * Works with SQLite through the database abstraction layer.
 *
 * Handles CRUD operations for User entities.
 * Manages the 'users' collection.
 */

import { logger } from '@/lib/logger';
import { User } from '@/lib/schemas/types';
import { AbstractBaseRepository, CreateOptions } from './base.repository';
import { unitOfWork } from '../unit-of-work';
import { getRawLLMLogsDatabase, isLLMLogsDegraded } from '../backends/sqlite/llm-logs-client';
import {
  REHOMED_MAIN_OWNER_TABLES,
  REHOMED_LLM_LOGS_OWNER_TABLES,
  rehomeOwnerRows,
  type RehomeTableResult,
} from '../rehome-owner-rows';
import { users } from '../tables/settings';
import { rawQuery } from '../manager';

/**
 * Users Repository
 * Manages users in the 'users' collection
 */
export class UsersRepository extends AbstractBaseRepository<User> {
  constructor() {
    super(users);
  }

  /**
   * Get current user (single-user system compatibility)
   * Returns the first user found, or null if no users exist
   */
  async getCurrentUser(): Promise<User | null> {
    return this.safeQuery(
      async () => {
        const users = await this.findAll();
        if (users.length === 0) {
          return null;
        }
        return users[0];
      },
      'Error getting current user',
      {},
      null
    );
  }

  /**
   * Find a user by ID
   */
  async findById(id: string): Promise<User | null> {
    return this.safeQuery(
      () => this._findById(id),
      'Error finding user by ID',
      { userId: id }
    );
  }

  /**
   * Find a user by email
   */
  async findByEmail(email: string): Promise<User | null> {
    return this.safeQuery(
      async () => {
        const user = await this.findOneByFilter({ email });

        if (!user) {
          return null;
        }
        return user;
      },
      'Error finding user by email',
      { email }
    );
  }

  /**
   * Find all users
   */
  async findAll(): Promise<User[]> {
    return this.safeQuery(
      () => this._findAll(),
      'Error finding all users',
      {}
    );
  }

  /**
   * The profile pictures that are set, as stored (an address). From the column
   * alone, so a row that does not validate still has its picture.
   *
   * @throws when it cannot be read: a picture nothing uses is deleted
   */
  async findImages(): Promise<string[]> {
    return this.safeQuery(async () => {
      const rows = await rawQuery<Array<{ image: string }>>(`SELECT "image" FROM "users" WHERE COALESCE("image", '') <> ''`);
      logger.debug('Read the profile pictures', { set: rows.length });
      return rows.map((row) => row.image);
    }, 'Error reading the profile pictures');
  }

  /**
   * Take these addresses off the profile, wherever one is still its picture.
   * By the column, so a row that does not validate is cleared too, and a
   * picture chosen since stays. Returns how many rows changed.
   */
  async clearImages(addresses: readonly string[]): Promise<number> {
    const cleared = await this.updateMany({ image: { $in: [...addresses] } }, { image: null });
    logger.debug('Cleared the profile picture', { addresses: addresses.length, cleared });
    return cleared;
  }

  /**
   * Create a new user
   */
  async create(
    data: Omit<User, 'id' | 'createdAt' | 'updatedAt'>,
    options?: CreateOptions
  ): Promise<User> {
    return this.safeWrite(
      async () => {
        const user = await this._create(data, options);

        logger.info('User created successfully', {
          userId: user.id,
          username: data.username,
        });

        return user;
      },
      'Error creating user',
      { username: data.username }
    );
  }

  /**
   * Update a user
   */
  async update(id: string, data: Partial<User>): Promise<User | null> {
    return this.safeWrite(
      async () => {
        // `_update` keeps the stored id and createdAt whatever the patch carries
        const user = await this._update(id, data);

        if (user) {
          logger.info('User updated successfully', {
            userId: id,
          });
        } else {
          logger.warn('User not found during update', {
            userId: id,
          });
        }

        return user;
      },
      'Error updating user',
      { userId: id }
    );
  }

  /**
   * Delete a user
   */
  async delete(id: string): Promise<boolean> {
    return this.safeWrite(
      async () => {
        const result = await this._delete(id);

        if (result) {
          logger.info('User deleted successfully', {
            userId: id,
          });
        } else {
          logger.warn('User not found during delete', {
            userId: id,
          });
        }

        return result;
      },
      'Error deleting user',
      { userId: id }
    );
  }

  /**
   * Migrate a user from an old ID to a new ID: the start-up fold of a legacy
   * user into the single user (`getOrCreateSingleUser`).
   *
   * Every owner table the re-home covers moves through
   * `lib/database/rehome-owner-rows.ts`, with its collision rules (a colliding
   * profile or tag is renamed, a duplicate plugin config deleted, a second
   * default profile cleared), and the user's own primary key last, all in one
   * transaction on the main database. (`chat_settings`, which moved here until
   * 4.18, was dropped by `drop-chat-settings-table-v1`.) The LLM logs live in their own database
   * and move after it in a transaction of their own. If that database is not
   * open, or is degraded, they keep the old id: nothing reads it, and only a
   * `rehome-retired-user-rows-v1` that has not run yet would still move them.
   */
  async migrateUserId(oldId: string, newId: string): Promise<void> {
    return this.safeWrite(
      async () => {
        const source = { kind: 'owner', id: oldId } as const;
        const log = {
          debug: (message: string, context?: Record<string, unknown>) =>
            logger.debug(message, { context: 'UsersRepository.migrateUserId', ...context }),
        };
        const moved: RehomeTableResult[] = unitOfWork('main', 'Legacy user id move', (tx) => {
          const rehomed = rehomeOwnerRows(tx.db, { tables: REHOMED_MAIN_OWNER_TABLES, source, toUserId: newId, log });
          // Finally, update the user's own primary key
          tx.db.prepare('UPDATE "users" SET "id" = ? WHERE "id" = ?').run(newId, oldId);
          return rehomed;
        });

        // The user has moved by now, so a logs database that cannot be used
        // must not fail this.
        if (getRawLLMLogsDatabase() && !isLLMLogsDegraded()) {
          moved.push(
            ...unitOfWork('llmLogs', 'User id migration', ({ db }) =>
              rehomeOwnerRows(db, { tables: REHOMED_LLM_LOGS_OWNER_TABLES, source, toUserId: newId, log }),
            ),
          );
        } else {
          logger.warn('LLM-logs database is not open, or is degraded; its rows keep the old user id', {
            context: 'UsersRepository.migrateUserId',
          });
        }

        logger.info('User ID migration completed', {
          context: 'UsersRepository.migrateUserId',
          oldId,
          newId,
          rehomed: Object.fromEntries(moved.filter((r) => r.rehomed > 0).map((r) => [r.table, r.rehomed])),
          renamed: Object.fromEntries(moved.filter((r) => r.renamed > 0).map((r) => [r.table, r.renamed])),
          deleted: Object.fromEntries(moved.filter((r) => r.deleted > 0).map((r) => [r.table, r.deleted])),
        });
      },
      'Error migrating user ID',
      { oldId, newId }
    );
  }
}
