/**
 * Restore's writes to `instance_settings`, under the key classes of the
 * registry (refactor 4.17 spec 6, §5.1 and §5.4).
 *
 *  - A **replace** restore clears the preference keys first
 *    ({@link deleteInstancePreferences}, from the delete service) and then
 *    writes every archived key.
 *  - A **new-account** restore writes a preference key only where the
 *    instance has none, so the instance keeps its own preferences, and
 *    upserts every other key.
 *
 * The values are written as archived (after the restore's id remap, when it
 * passes one); the reader validates each one when it is read.
 *
 * Server-only: writes through the parent's main connection.
 *
 * @module instance-settings/restore-rows
 */

import { sqlInList } from '@/lib/database/backends/sqlite/in-list';
import { runAtomicallyOnMainDb } from '@/lib/database/repositories/main-db';
import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';
import { PREFERENCE_KEYS, classOfInstanceSettingKey } from './keys';
import type { StoredSettingRow } from './preference-rows';

/**
 * Rewrites the ids inside one archived value for the restoring instance: the
 * stored text in, the stored text out. Restore's new-account remap supplies
 * it (`lib/backup/restore/uuid-remap.ts`).
 */
export type InstanceSettingValueRemapper = (key: string, value: string) => string;

export interface RestoreInstanceSettingRowsOptions {
  mode: 'replace' | 'new-account';
  /** New-account mode: the remap of the ids inside each value. */
  remapper?: InstanceSettingValueRemapper;
}

export interface RestoreInstanceSettingRowsResult {
  /** Keys written (created or overwritten). */
  written: number;
  /** Preference keys a new-account restore left as the instance had them. */
  kept: number;
  /** Keys that could not be written, each with its error. */
  failed: Array<{ key: string; error: string }>;
}

const UPSERT =
  'INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?) ' +
  'ON CONFLICT("key") DO UPDATE SET "value" = excluded."value"';
const INSERT_IF_ABSENT =
  'INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?) ON CONFLICT("key") DO NOTHING';

/**
 * Write a restore's `instance_settings` rows in one transaction. A row that
 * fails (its remap or its write) is reported in `failed` and the rest go on.
 */
export async function restoreInstanceSettingRows(
  rows: readonly StoredSettingRow[],
  options: RestoreInstanceSettingRowsOptions,
): Promise<RestoreInstanceSettingRowsResult> {
  const result: RestoreInstanceSettingRowsResult = { written: 0, kept: 0, failed: [] };
  if (rows.length === 0) {
    logger.debug('[InstanceSettings] Restore carried no instance settings');
    return result;
  }
  runAtomicallyOnMainDb('Instance settings restore', (db) => {
    const upsert = db.prepare(UPSERT);
    const insertIfAbsent = db.prepare(INSERT_IF_ABSENT);
    for (const row of rows) {
      try {
        const value = options.remapper ? options.remapper(row.key, row.value) : row.value;
        const keepExisting = options.mode === 'new-account' && classOfInstanceSettingKey(row.key) === 'preference';
        const changes = (keepExisting ? insertIfAbsent : upsert).run(row.key, value).changes;
        if (changes > 0) {
          result.written++;
        } else {
          result.kept++;
          logger.debug('[InstanceSettings] Restore kept the instance’s own preference', { key: row.key });
        }
      } catch (error) {
        result.failed.push({ key: row.key, error: getErrorMessage(error) });
        logger.warn('[InstanceSettings] Failed to restore an instance setting', { key: row.key, error: getErrorMessage(error) });
      }
    }
  });
  logger.debug('[InstanceSettings] Restored instance settings', {
    mode: options.mode,
    rows: rows.length,
    written: result.written,
    kept: result.kept,
    failed: result.failed.length,
  });
  return result;
}

/**
 * Delete every preference key, ahead of a replace restore (and with the rest
 * of the user's data in an account reset). Answers how many were stored.
 */
export async function deleteInstancePreferences(): Promise<number> {
  const keys = sqlInList(PREFERENCE_KEYS);
  const deleted = runAtomicallyOnMainDb(
    'Instance settings delete',
    (db) => db.prepare(`DELETE FROM "instance_settings" WHERE "key" IN ${keys.sql}`).run(...keys.params).changes,
  );
  logger.debug('[InstanceSettings] Deleted the instance preferences', { deleted });
  return deleted;
}
