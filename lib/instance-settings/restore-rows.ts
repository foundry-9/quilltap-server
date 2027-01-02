/**
 * Restore's writes to `instance_settings`, under the key classes of the
 * registry (refactor 4.17 spec 6, §5.1 and §5.4).
 *
 *  - A **replace** restore clears the preference keys first
 *    ({@link deleteInstancePreferences}, inside the wipe's transaction) and then
 *    writes every archived key but the mark of an unfinished restore, which
 *    is about the restore under way here (`unfinished-restore.ts`).
 *  - A **new-account** restore writes a preference key only where the
 *    instance has none, so the instance keeps its own preferences; upserts
 *    every `setting` key; and writes no `state` key but the three store
 *    pointers ({@link STORE_POINTER_KEYS}). A state key describes the
 *    database it sits in (maintenance stamps, one-time markers), so another
 *    instance's value would describe the wrong database: an archived "done"
 *    marker would mark the instance's own pending work as done.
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
import { RESTORE_UNFINISHED } from './unfinished-restore';
import { PREFERENCE_KEYS, classOfInstanceSettingKey, type StateKey } from './keys';
import type { StoredSettingRow } from './preference-rows';
import { publishSettingsChanged } from './realtime';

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
  /** State keys not written (the instance keeps its own, or none): in new-account mode, and the mark of an unfinished restore in both. */
  skippedState: number;
  /** Keys that could not be written, each with its error. */
  failed: Array<{ key: string; error: string }>;
}

/**
 * State keys a new-account restore still writes: the pointers to the General,
 * Uploads and Lantern stores. They follow the restored stores (the restore's
 * remapper rewrites the id), as they did before 4.20, so the files the backup
 * kept in those stores stay where the app looks for them.
 */
const STORE_POINTER_KEYS: ReadonlySet<string> = new Set([
  'lanternBackgroundsMountPointId',
  'userUploadsMountPointId',
  'generalMountPointId',
]);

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
  const result: RestoreInstanceSettingRowsResult = { written: 0, kept: 0, skippedState: 0, failed: [] };
  if (rows.length === 0) {
    logger.debug('[InstanceSettings] Restore carried no instance settings');
    return result;
  }
  const changedKeys: string[] = [];
  unitOfWork('main', 'Instance settings restore', ({ db }) => {
    const upsert = db.prepare(UPSERT);
    const insertIfAbsent = db.prepare(INSERT_IF_ABSENT);
    for (const row of rows) {
      try {
        const keyClass = classOfInstanceSettingKey(row.key);
        if (row.key === RESTORE_UNFINISHED || (options.mode === 'new-account' && keyClass === 'state' && !STORE_POINTER_KEYS.has(row.key))) {
          result.skippedState++;
          logger.debug('[InstanceSettings] Restore left the instance’s own state key alone', { key: row.key });
          continue;
        }
        const value = options.remapper ? options.remapper(row.key, row.value) : row.value;
        const keepExisting = options.mode === 'new-account' && keyClass === 'preference';
        const changes = (keepExisting ? insertIfAbsent : upsert).run(row.key, value).changes;
        if (changes > 0) {
          result.written++;
          if (keyClass !== 'state') changedKeys.push(row.key);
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
  });
  logger.debug('[InstanceSettings] Restored instance settings', {
    mode: options.mode,
    rows: rows.length,
    written: result.written,
    kept: result.kept,
    skippedState: result.skippedState,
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
