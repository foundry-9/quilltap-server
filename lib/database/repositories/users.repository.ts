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
import { User, UserSchema } from '@/lib/schemas/types';
import { AbstractBaseRepository, CreateOptions } from './base.repository';
import { TypedQueryFilter, UpdateSpec } from '../interfaces';
import { requireMainDb } from './main-db';
import { getRawLLMLogsDatabase } from '../backends/sqlite/llm-logs-client';
import {
  REHOMED_MAIN_OWNER_TABLES,
  REHOMED_LLM_LOGS_OWNER_TABLES,
  rehomeOwnerRows,
  type RehomeTableResult,
} from '../rehome-owner-rows';
import { getErrorMessage } from '@/lib/error-utils';

/**
 * Users Repository
 * Manages users in the 'users' collection
 */
export class UsersRepository extends AbstractBaseRepository<User> {
  constructor() {
    super('users', UserSchema);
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
   * Create a new user
   */
  async create(
    data: Omit<User, 'id' | 'createdAt' | 'updatedAt'>,
    options?: CreateOptions
  ): Promise<User> {
    return this.safeQuery(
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
    return this.safeQuery(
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
    return this.safeQuery(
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
   * default profile cleared). `chat_settings` (frozen until its drop in 4.18)
   * moves as it always has, and the user's own primary key last, all in one
   * transaction on the main database. The LLM logs live in their own database
   * and move after it in a transaction of their own; if that database is not
   * open, `rehome-retired-user-rows-v1` moves them at the next start.
   */
  async migrateUserId(oldId: string, newId: string): Promise<void> {
    return this.safeQuery(
      async () => {
        const { withTransaction } = await import('../manager');
        const source = { kind: 'owner', id: oldId } as const;
        const log = {
          debug: (message: string, context?: Record<string, unknown>) =>
            logger.debug(message, { context: 'UsersRepository.migrateUserId', ...context }),
        };
        const moved: RehomeTableResult[] = [];

        await withTransaction(async (getCollection) => {
          // The transaction is open on the main connection, so these
          // statements commit or roll back with it.
          moved.push(
            ...rehomeOwnerRows(requireMainDb('UsersRepository.migrateUserId'), {
              tables: REHOMED_MAIN_OWNER_TABLES,
              source,
              toUserId: newId,
              log,
            }),
          );

          // chat_settings (one row per owner) moves as before; nothing reads
          // it since the 4.17 fold into instance settings.
          try {
            await getCollection('chat_settings').updateMany(
              { userId: oldId } as TypedQueryFilter<any>,
              { $set: { userId: newId } } as UpdateSpec<unknown>
            );
          } catch (tableError) {
            logger.warn('Could not migrate userId in table', {
              context: 'UsersRepository.migrateUserId',
              table: 'chat_settings',
              error: getErrorMessage(tableError),
            });
          }

          // Finally, update the user's own primary key
          const usersCollection = getCollection('users');
          await usersCollection.updateMany(
            { id: oldId } as TypedQueryFilter<User>,
            { $set: { id: newId } } as UpdateSpec<unknown>
          );
        });

        const logsDb = getRawLLMLogsDatabase();
        if (logsDb) {
          moved.push(
            ...logsDb.transaction(() =>
              rehomeOwnerRows(logsDb, { tables: REHOMED_LLM_LOGS_OWNER_TABLES, source, toUserId: newId, log }),
            )(),
          );
        } else {
          logger.warn('LLM-logs database is not open; its rows move at the next start', {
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
