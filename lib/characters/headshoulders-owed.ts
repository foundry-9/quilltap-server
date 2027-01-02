/**
 * The characters that a restore brought here and that the head-and-shoulders
 * pass has still to look at, `headshoulders_owed_v1`.
 *
 * The pass (`lib/startup/enqueue-headshoulders-backfill.ts`) looks at every
 * character once in the life of an instance. A restore can bring characters
 * that no such pass has seen, and only those are owed one: a character who was
 * here, or is made later, may have been left without the text on purpose, and
 * each one queued costs a model call.
 *
 * A restore puts the ids on the list before it writes the characters, so that
 * one that is cut short owes them too. An id comes off when its character is
 * queued, needs nothing, or is gone. The list is in the database, so it waits
 * for the next start.
 *
 * Parent process only, like the restore and the pass.
 *
 * @module characters/headshoulders-owed
 */

import { INSTANCE_SETTING_KEYS } from '@/lib/instance-settings/keys';
import {
  deleteInstanceSettingSync,
  readInstanceSettingTextSync,
  writeInstanceSettingTextSync,
  type RawInstanceSettingRow,
} from '@/lib/instance-settings/raw-sync';
import { logger } from '@/lib/logger';

/** The list's key in `instance_settings`. */
export const HEADSHOULDERS_OWED = 'headshoulders_owed_v1';
/** The key that says the pass has looked at every character once. */
export const HEADSHOULDERS_PASS = 'headshoulders_backfill_enqueued_v1';

function parseList(text: string | null | undefined): string[] {
  if (!text) return [];
  try {
    return INSTANCE_SETTING_KEYS[HEADSHOULDERS_OWED].schema.parse(JSON.parse(text)) as string[];
  } catch {
    logger.warn('The list of characters owed a head-and-shoulders pass is not a list; it is started again');
    return [];
  }
}

function writeList(ids: readonly string[]): void {
  if (ids.length === 0) deleteInstanceSettingSync(HEADSHOULDERS_OWED);
  else writeInstanceSettingTextSync(HEADSHOULDERS_OWED, JSON.stringify(ids));
}

/** @throws when the list cannot be read */
export const headShouldersOwed = (): string[] => parseList(readInstanceSettingTextSync(HEADSHOULDERS_OWED));

/**
 * Which of an archive's characters are owed the pass: all of them, unless the
 * archive says that its own instance had run it. Then it is the ones that were
 * still owed it there. `arriving` are the characters' ids here, and `idHere`
 * turns an id of the archive into one.
 */
export function headShouldersOwedByArchive(
  archivedSettings: readonly RawInstanceSettingRow[],
  arriving: readonly string[],
  idHere: (id: string) => string | undefined,
): string[] {
  const archived = new Map(archivedSettings.map((row) => [row.key, row.value]));
  if (archived.get(HEADSHOULDERS_PASS) !== 'true') return [...arriving];
  const here = new Set(arriving);
  return parseList(archived.get(HEADSHOULDERS_OWED)).map(idHere).filter((id): id is string => id !== undefined && here.has(id));
}

/** Put characters on the list, or make them the whole of it when everybody else is gone. */
export function oweHeadShoulders(ids: readonly string[], mode: 'beside' | 'instead'): void {
  const before = mode === 'beside' ? headShouldersOwed() : [];
  writeList([...new Set([...before, ...ids])]);
  logger.debug('Characters are owed a head-and-shoulders pass', { added: ids.length, before: before.length });
}

/** Take a character off the list. */
export function settleHeadShoulders(id: string): void {
  const list = headShouldersOwed();
  if (list.includes(id)) writeList(list.filter((other) => other !== id));
}
