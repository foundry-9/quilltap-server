/**
 * Chat Settings Repository — the frozen `chat_settings` table.
 *
 * Until 4.17 the instance-wide preferences were a row of this table.
 * `fold-chat-settings-into-instance-settings-v1` moved them into
 * `instance_settings` keys, read with `getInstanceSettings()` and written
 * with `updateInstanceSettings()` (`lib/instance-settings/`). The table stays
 * one release, frozen, beside the keys for inspection; nothing calls this
 * repository (`settings-store-chokepoint.test.ts`), and it goes with the
 * table in `drop-chat-settings-table-v1` (4.18, refactor 4.17 spec 6 Phase 7).
 */

import { logger } from '@/lib/logger';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { defaultInstanceSettings } from '@/lib/instance-settings/keys';
import {
  LegacyChatSettingsRowSchema,
  pickInstanceRow,
  repairLegacyRow,
  type LegacyChatSettingsRow,
} from '@/lib/instance-settings/legacy-row';

type ChatSettings = LegacyChatSettingsRow;
const ChatSettingsSchema = LegacyChatSettingsRowSchema;
import { AbstractBaseRepository } from './base.repository';
import { TypedQueryFilter } from '../interfaces';
import { isUniqueConstraintError } from '../sqlite-errors';
import { createKeyedLock } from '@/lib/utils/keyed-lock';

const settingsChain = createKeyedLock('chat-settings.updateForUser');

/**
 * The settings a user has before they have saved any: what `updateForUser`
 * writes on first save. The values are the instance-settings registry's
 * defaults (`lib/instance-settings/keys.ts`).
 */
export function defaultChatSettings(userId: string): Omit<ChatSettings, 'id' | 'createdAt' | 'updatedAt'> {
  return { userId, ...defaultInstanceSettings() };
}

/**
 * Chat Settings Repository
 * Implements CRUD operations for chat settings with user-scoping.
 * Uses AbstractBaseRepository since we override findByUserId with different return type.
 */
export class ChatSettingsRepository extends AbstractBaseRepository<ChatSettings> {
  constructor() {
    super('chat_settings', ChatSettingsSchema);
  }

  /**
   * Find chat settings by ID
   */
  async findById(id: string): Promise<ChatSettings | null> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        const row = await collection.findOne({ id } as TypedQueryFilter<ChatSettings>);
        return row ? repairLegacyRow(row) : null;
      },
      'Error finding chat settings by ID',
      { chatSettingsId: id },
      null
    );
  }

  /**
   * Find chat settings by user ID.
   *
   * Newest row first: an instance can hold more than one row for a user
   * (#120 minted one per load), and an un-ordered `LIMIT 1` kept answering
   * the oldest. The first row that validates wins; if none does, the newest
   * is repaired in memory rather than dropped (`pickInstanceRow`), so callers (and
   * `updateForUser`, which then writes the repair back) never mistake a
   * refused row for "no settings".
   */
  async findByUserId(userId: string): Promise<ChatSettings | null> {
    return this.safeQuery(
      () => this.readByUserId(userId),
      'Error finding chat settings by user ID',
      { userId },
      null
    );
  }

  /**
   * This instance's chat settings: the single user's row, through the same
   * lenient read as {@link findByUserId} (newest valid row, a refused field
   * repaired in memory). Null when no settings have been saved yet.
   *
   * What `getInstanceSettings()` read until the fold. Never enumerate the table for the instance. `UNIQUE(userId)` lets it keep rows for retired user
   * ids, and a row there is not a user; a stale one once decided how long the
   * instance kept its LLM logs.
   */
  async findForInstance(): Promise<ChatSettings | null> {
    const settings = await this.findByUserId(SINGLE_USER_ID);
    logger.debug('Read the instance chat settings', {
      found: settings !== null,
      chatSettingsId: settings?.id ?? null,
    });
    return settings;
  }

  /** {@link findByUserId} without the null fallback: a read failure throws. */
  private async findByUserIdStrict(userId: string): Promise<ChatSettings | null> {
    return this.safeQuery(
      () => this.readByUserId(userId),
      'Error finding chat settings by user ID',
      { userId }
    );
  }

  private async readByUserId(userId: string): Promise<ChatSettings | null> {
    const collection = await this.getCollection();
    const rows = await collection.find(
      { userId } as TypedQueryFilter<ChatSettings>,
      { sort: { updatedAt: -1 } }
    );
    if (rows.length > 1) {
      logger.debug('Multiple chat settings rows for user; reading newest valid', {
        userId,
        rowCount: rows.length,
      });
    }
    // Which row wins, and how a refused field is repaired, is decided in one
    // place: `lib/instance-settings/legacy-row.ts`.
    return pickInstanceRow(rows);
  }

  /**
   * Find all chat settings
   */
  async findAll(): Promise<ChatSettings[]> {
    return this.safeQuery(
      () => this._findAll(),
      'Error finding all chat settings',
      {},
      []
    );
  }

  /**
   * Update chat settings for a user (creates if not exists)
   * @param userId The user ID
   * @param data Partial chat settings data to update
   * @returns Promise<ChatSettings | null> The updated/created chat settings
   */
  async updateForUser(userId: string, data: Partial<ChatSettings>): Promise<ChatSettings | null> {
    // One settings write per user at a time, a strict read (a failed read
    // throws rather than reading as "no settings" and inserting a second
    // row), and a lost race on UNIQUE("userId") resolved to the winner (#207).
    return settingsChain(userId, () => this.safeQuery(
      async () => {
        const existing = await this.findByUserIdStrict(userId);

        if (existing) {
          return await this.update(existing.id, data);
        }

        const defaultSettings: Omit<ChatSettings, 'id' | 'createdAt' | 'updatedAt'> = {
          ...defaultChatSettings(userId),
          ...data,
        };
        try {
          return await this.create(defaultSettings);
        } catch (error) {
          if (!isUniqueConstraintError(error)) throw error;
          const winner = await this.findByUserIdStrict(userId);
          if (!winner) throw error;
          logger.debug('Reconciled concurrent chat settings create to the existing row', {
            userId,
            chatSettingsId: winner.id,
          });
          return await this.update(winner.id, data);
        }
      },
      'Error updating chat settings for user',
      { userId }
    ));
  }
}
