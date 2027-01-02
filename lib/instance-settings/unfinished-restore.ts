/**
 * The mark of a restore that has not ended: `restore_unfinished_v1`.
 *
 * A restore writes the characters before the stores that hold their vaults.
 * One that is cut short leaves characters without a vault, and the next start
 * makes the built-in stores beside them: what a start before 5.1 left when the
 * mount index was missing. The mark tells the two apart, so that start-up goes
 * on and the restore can be run again (`lib/startup/mount-index-gate.ts`, its
 * one reader, through `readNamedStores`).
 *
 * Set by the wipe of a Replace, in the main database's transaction, and by an
 * Import as New Data before its first row. Cleared when a restore ends, unless
 * it ended without the vaults, and by Delete All Data. A restore that throws
 * leaves it. It is about this database alone: a backup does not hold it, and a
 * restore writes none that an archive holds.
 *
 * @module instance-settings/unfinished-restore
 */

import { deleteInstanceSettingSync, writeInstanceSettingTextSync } from './raw-sync';
import type { StateKey } from './keys';

export const RESTORE_UNFINISHED = 'restore_unfinished_v1' satisfies StateKey;

/** On the main connection, so inside a transaction that is open on it. Throws when it cannot be written. */
export function markRestoreUnfinished(): void {
  writeInstanceSettingTextSync(RESTORE_UNFINISHED, new Date().toISOString());
}

/** As {@link markRestoreUnfinished}. */
export function clearRestoreUnfinished(): void {
  deleteInstanceSettingSync(RESTORE_UNFINISHED);
}
