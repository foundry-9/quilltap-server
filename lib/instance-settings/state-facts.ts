/**
 * What a change of the whole instance's data does to the `state` keys of
 * `instance_settings`. The one place that decides it, from the registry: each
 * key there says whose fact it is (`StateFact`, `keys.ts`).
 *
 * | | wipe (Delete All Data) | replace | merge (Import as New Data) |
 * |---|---|---|---|
 * | `database` | stays | stays | stays |
 * | `data`, `follow` | deleted | the archive's, else deleted | moves to the store that arrived |
 * | `data`, `keep` | deleted | the archive's, else deleted | stays |
 * | `data`, `reopen` | deleted | the archive's, else deleted | deleted, unless the archive's pass was done |
 *
 * A `data` key with a `whenNone` says that instead of being deleted.
 *
 * A key that the registry does not name, one that an older version retired or
 * that a newer one added, counts as `database`: it is not written from an
 * archive. A `.qtap` import carries no state keys and does not come here.
 *
 * @module instance-settings/state-facts
 */

import { unitOfWork } from '@/lib/database/unit-of-work';
import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';
import { publicErrorMessage } from '@/lib/public-error-text';
import { noteDataChange } from './data-changes';
import { INSTANCE_SETTING_KEYS, STATE_KEYS, classOfInstanceSettingKey, type StateFact } from './keys';
import type { StoredSettingRow } from './preference-rows';

/** What a one-time pass records once it has done everything. */
const PASS_DONE = 'true';

export type DataChange =
  /** Everything of the person's was deleted, and nothing takes its place. */
  | { readonly kind: 'wipe' }
  /** Everything was deleted, and an archive's data is in its place. */
  | { readonly kind: 'replace' }
  /** An archive's data came in beside what was here, under new ids. */
  | {
      readonly kind: 'merge';
      /** The ids, as they are here, of the stores that were written. */
      readonly restoredStoreIds: ReadonlySet<string>;
      /** The id here of a store that the archive's pointer names. */
      readonly remap: (key: string, value: string) => string;
    };

export interface StateFactsResult {
  /** Keys that took the archive's value. */
  written: number;
  /** Archived state rows that were not written. */
  skipped: number;
  /** Keys that were there and were deleted. */
  cleared: number;
  failed: Array<{ key: string; error: string }>;
}

type Deed = { do: 'nothing' } | { do: 'delete' } | { do: 'write' | 'settle'; value: string };

function deedFor(key: string, fact: StateFact, archived: string | undefined, change: DataChange): Deed {
  if (fact.owner === 'database') return { do: 'nothing' };
  if (change.kind !== 'merge') {
    if (archived !== undefined) return { do: 'write', value: archived };
    return fact.whenNone === undefined ? { do: 'delete' } : { do: 'settle', value: fact.whenNone };
  }
  switch (fact.merge) {
    case 'keep':
      return { do: 'nothing' };
    case 'reopen':
      return archived === PASS_DONE ? { do: 'nothing' } : { do: 'delete' };
    case 'follow': {
      // A remapped id alone does not say that the store arrived: its row may have failed.
      const id = archived ? change.remap(key, archived) : undefined;
      return id && change.restoredStoreIds.has(id) ? { do: 'write', value: id } : { do: 'nothing' };
    }
  }
}

/**
 * Put the state keys right after `change`. `archivedRows` are the archive's
 * `instance_settings` rows; those of another class are passed over. Values are
 * written as archived, and each key's reader judges its own.
 *
 * One transaction, and part of the caller's when one is open. After a restore,
 * a key that cannot be written is reported in `failed` and the rest go on. In a
 * wipe it throws, so that the wipe is all or nothing.
 */
export function applyStateFacts(change: DataChange, archivedRows: readonly StoredSettingRow[]): StateFactsResult {
  const result: StateFactsResult = { written: 0, skipped: 0, cleared: 0, failed: [] };
  // By key, so that one the archive holds twice has one value: the last.
  const archived = new Map(
    archivedRows.filter((row) => classOfInstanceSettingKey(row.key) === 'state').map((row) => [row.key, row.value]),
  );
  unitOfWork('main', 'Instance state facts', ({ db }) => {
    const upsert = db.prepare(
      'INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?) ON CONFLICT("key") DO UPDATE SET "value" = excluded."value"',
    );
    const remove = db.prepare('DELETE FROM "instance_settings" WHERE "key" = ?');
    for (const key of STATE_KEYS) {
      try {
        const deed = deedFor(key, INSTANCE_SETTING_KEYS[key].fact, archived.get(key), change);
        if (deed.do === 'write') {
          upsert.run(key, deed.value);
          result.written++;
          archived.delete(key);
        } else if (deed.do === 'settle') {
          upsert.run(key, deed.value);
        } else if (deed.do === 'delete') {
          result.cleared += remove.run(key).changes;
        }
      } catch (error) {
        // SQLite has ended the transaction itself: a later key would be saved on its own.
        if (change.kind === 'wipe' || !db.inTransaction) throw error;
        archived.delete(key);
        result.failed.push({ key, error: publicErrorMessage(error) });
        logger.warn('[InstanceSettings] Could not put a state key right', { key, change: change.kind, error: getErrorMessage(error) });
      }
    }
  });
  result.skipped = archived.size;
  noteDataChange();
  logger.debug('[InstanceSettings] Put the state keys right', {
    change: change.kind,
    written: result.written,
    cleared: result.cleared,
    failed: result.failed.length,
    notWritten: [...archived.keys()],
  });
  return result;
}
