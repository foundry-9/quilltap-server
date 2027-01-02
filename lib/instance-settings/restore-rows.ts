/**
 * Restore's writes to `instance_settings`, under the key classes of the
 * registry (refactor 4.17 spec 6, §5.1 and §5.4).
 *
 *  - A **replace** restore clears the preference keys first
 *    ({@link deleteInstancePreferences}, inside the wipe's transaction) and then
 *    writes every archived preference and setting.
 *  - A **new-account** restore writes a preference key only where the
 *    instance has none, so the instance keeps its own preferences, and upserts
 *    every `setting` key.
 *  - The `state` keys are put right in either mode by `applyStateFacts`
 *    (`state-facts.ts`), which asks the registry whose fact each one is.
 *
 * The values are written as archived (after the restore's id remap, when it
 * passes one); the reader validates each one when it is read.
 *
 * Server-only: writes through the parent's main connection.
 *
 * @module instance-settings/restore-rows
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { sqlInList } from '@/lib/database/backends/sqlite/in-list';
import { unitOfWork } from '@/lib/database/unit-of-work';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { logger } from '@/lib/logger';
import { PREFERENCE_KEYS, classOfInstanceSettingKey, type StateKey } from './keys';
import type { StoredSettingRow } from './preference-rows';
import { publishSettingsChanged } from './realtime';
import { applyStateFacts } from './state-facts';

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
  /** New-account mode: the ids of the stores this restore wrote. A store pointer moves only to one of them. */
  restoredStoreIds?: ReadonlySet<string>;
}

export interface RestoreInstanceSettingRowsResult {
  /** Keys written (created or overwritten). */
  written: number;
  /** Preference keys a new-account restore left as the instance had them. */
  kept: number;
  /** Archived state keys not written: the instance keeps its own, or none (`applyStateFacts`). */
  skippedState: number;
  /** State keys deleted, since they spoke of data that is gone or of a pass that is due again. */
  clearedState: number;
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
 * With no rows the state keys are put right all the same: what they say of the
 * data that was here is no longer so.
 */
export async function restoreInstanceSettingRows(
  rows: readonly StoredSettingRow[],
  options: RestoreInstanceSettingRowsOptions,
): Promise<RestoreInstanceSettingRowsResult> {
  const result: RestoreInstanceSettingRowsResult = { written: 0, kept: 0, skippedState: 0, clearedState: 0, failed: [] };
  if (rows.length === 0) logger.debug('[InstanceSettings] Restore carried no instance settings');
  const remap = (key: string, value: string): string => (options.remapper ? options.remapper(key, value) : value);
  const changedKeys: string[] = [];
  unitOfWork('main', 'Instance settings restore', ({ db }) => {
    const upsert = db.prepare(UPSERT);
    const insertIfAbsent = db.prepare(INSERT_IF_ABSENT);
    for (const row of rows) {
      try {
        const keyClass = classOfInstanceSettingKey(row.key);
        if (keyClass === 'state') continue;
        const value = remap(row.key, row.value);
        const keepExisting = options.mode === 'new-account' && keyClass === 'preference';
        const changes = (keepExisting ? insertIfAbsent : upsert).run(row.key, value).changes;
        if (changes > 0) {
          result.written++;
          changedKeys.push(row.key);
        } else {
          result.kept++;
          logger.debug('[InstanceSettings] Restore kept the instance’s own preference', { key: row.key });
        }
      } catch (error) {
        // SQLite has ended the transaction itself: a later row would be saved on its own.
        if (!db.inTransaction) throw error;
        result.failed.push({ key: row.key, error: publicErrorMessage(error) });
        logger.warn('[InstanceSettings] Failed to restore an instance setting', { key: row.key, error: getErrorMessage(error) });
      }
    }
    const state = applyStateFacts(
      options.mode === 'replace' ? { kind: 'replace' } : { kind: 'merge', restoredStoreIds: options.restoredStoreIds ?? new Set(), remap },
      rows,
    );
    result.written += state.written;
    result.skippedState = state.skipped;
    result.clearedState = state.cleared;
    result.failed.push(...state.failed);
  });
  logger.debug('[InstanceSettings] Restored instance settings', {
    mode: options.mode,
    rows: rows.length,
    written: result.written,
    kept: result.kept,
    skippedState: result.skippedState,
    clearedState: result.clearedState,
    failed: result.failed.length,
  });
  if (changedKeys.length > 0) publishSettingsChanged(changedKeys);
  return result;
}

/**
 * Delete every preference key, as part of a wipe: ahead of a replace restore,
 * and with the rest of the person's data in Delete All Data. Answers how many
 * were stored.
 *
 * The list of removals still owed to a store goes with them, uncounted: the
 * stores it names are wiped, and a backup can bring back a store of the same id
 * whose summary copy, tag or project is here again.
 *
 * Synchronous, and on the connection it is given, so that it stands or falls
 * with the transaction the wipe has open (`lib/backup/restore/wipe.ts`). It
 * publishes nothing for the same reason: the wipe's caller announces the
 * changed settings once everything is committed.
 */
export function deleteInstancePreferences(db: DatabaseType): number {
  const keys = sqlInList(PREFERENCE_KEYS);
  const deleted = db.prepare(`DELETE FROM "instance_settings" WHERE "key" IN ${keys.sql}`).run(...keys.params).changes;
  db.prepare('DELETE FROM "instance_settings" WHERE "key" = ?').run('summary_removals_owed_v1' satisfies StateKey);
  logger.debug('[InstanceSettings] Deleted the instance preferences', { deleted });
  return deleted;
}
