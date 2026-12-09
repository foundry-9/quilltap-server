/**
 * Where the instance-wide preferences are stored until the fold: the single
 * user's `chat_settings` row (refactor 4.17 spec 6, Phase 2).
 *
 * `getInstanceSettings()` and `updateInstanceSettings()` (`./index.ts`) reach
 * the row only through this file, and so do backup and restore, which still
 * archive and recreate the row whole. Nothing else touches the row's
 * repository (`settings-store-chokepoint.test.ts`). The fold (Phase 3)
 * replaces this file with reads and writes of `instance_settings` keys.
 *
 * Server-only. `./index.ts` loads it lazily: the repository factory reaches
 * back into `@/lib/instance-settings` through the stores it builds.
 *
 * @module instance-settings/row-store
 */

import { logger } from '@/lib/logger';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRepositories } from '@/lib/repositories/factory';
import type { ChatSettings } from '@/lib/schemas/settings.types';
import type { CreateOptions } from '@/lib/database/repositories/base.repository';
import type { InstanceSettingsPatch } from './keys';

/**
 * The row that speaks for the instance (the single user's, newest valid,
 * repaired in memory), or null before anything has been saved. A failed read
 * also answers null, as `findForInstance()` always has.
 */
export async function readInstanceRow(): Promise<ChatSettings | null> {
  return getRepositories().chatSettings.findForInstance();
}

/** Write a validated patch to the single user's row, creating it with defaults if absent. */
export async function writeInstanceRow(patch: InstanceSettingsPatch): Promise<ChatSettings | null> {
  logger.debug('[InstanceSettings] Writing the instance settings row', { fields: Object.keys(patch) });
  return getRepositories().chatSettings.updateForUser(SINGLE_USER_ID, patch);
}

/*
 * The three below are backup's and restore's, and are one-line delegations to
 * the repository, whose own methods log; the callers log what they archived,
 * recreated or deleted.
 */

/**
 * A user's whole settings row, identity fields included, for a backup to
 * archive. Null when the user has none.
 */
export async function readSettingsRowForBackup(userId: string): Promise<ChatSettings | null> {
  return getRepositories().chatSettings.findByUserId(userId);
}

/** Recreate an archived settings row under its own id (restore). */
export async function createSettingsRowFromBackup(
  data: Omit<ChatSettings, 'id' | 'createdAt' | 'updatedAt'>,
  options: CreateOptions,
): Promise<ChatSettings> {
  return getRepositories().chatSettings.create(data, options);
}

/** Delete a settings row by id (a replace-mode restore clears the old one). */
export async function deleteSettingsRow(id: string): Promise<boolean> {
  return getRepositories().chatSettings.delete(id);
}
