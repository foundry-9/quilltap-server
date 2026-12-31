/**
 * The copies of a conversation's summary that were to be removed and are still there.
 *
 * A summary goes when its chat is deleted, or when a message it covers was
 * changed. The copy in a character's vault goes with it, but not from a vault that
 * is switched off or being converted: such a store takes no write. Left at that,
 * the words of a deleted chat would stay for good, and once the vault is on again
 * recall would offer them. So the removal is owed: it goes on this list,
 * `summary_removals_owed_v1` in `instance_settings`, as the chat, the store and the
 * file (its link's id), and is made at the next start or when a store is switched on
 * (`settleOwedSummaryRemovals`). One that failed for another reason is owed as well.
 *
 * It names the file, because the chat may live on and get a new summary: that one
 * stays. Only when the copies could not be told from the other files is the file
 * `null`, for every copy that is there; the next summary that is written replaces
 * such an entry with the copies it could not remove.
 *
 * The list is the only ground for removing a copy later. That its chat is not here
 * is none: an imported character rightly brings summaries of chats that stayed
 * where they were.
 *
 * A store whose contents were replaced since owes nothing: they are not the ones
 * the removal was for ({@link forgetSummaryRemovalsOwedBy}, and a wipe).
 *
 * Parent only, and synchronous: nothing comes between the read and the write.
 *
 * @module file-storage/summary-removals-owed
 */

import { logger } from '@/lib/logger';
import { INSTANCE_SETTING_KEYS } from '@/lib/instance-settings/keys';
import { parseJsonOr } from '@/lib/utils/safe-json';
import { deleteInstanceSettingSync, readInstanceSettingTextSync, writeInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';

const log = logger.child({ module: 'file-storage:summary-removals-owed' });

/** The setting's key in `instance_settings`. */
export const SUMMARY_REMOVALS_OWED = 'summary_removals_owed_v1';

/** A chat, a store that holds a copy of its summary, and the link id of that copy; null for every copy there. */
export type OwedRemoval = readonly [chatId: string, mountPointId: string, linkId: string | null];

/** The removals that are owed. An entry that is damaged is passed over, and the others are kept. */
export function owedSummaryRemovals(): OwedRemoval[] {
  const text = readInstanceSettingTextSync(SUMMARY_REMOVALS_OWED);
  if (text === null) return [];
  const stored = parseJsonOr<unknown>(text, null);
  if (!Array.isArray(stored)) {
    log.warn('The list of owed summary removals is not a list; it is started again');
    return [];
  }
  const { schema } = INSTANCE_SETTING_KEYS[SUMMARY_REMOVALS_OWED];
  const owed = stored.filter((entry) => schema.safeParse([entry]).success) as OwedRemoval[];
  if (owed.length < stored.length) {
    log.warn('Damaged entries of the owed summary removals were dropped', { dropped: stored.length - owed.length, owed: owed.length });
  }
  return owed;
}

/** Take off the list what `goes` names, and put `added` on it. One read, and one write when anything changed. */
function change(goes: (removal: OwedRemoval) => boolean, added: readonly OwedRemoval[] = []): void {
  const list = owedSummaryRemovals();
  const next = [...list.filter((removal) => !goes(removal)), ...added];
  if (JSON.stringify(next) === JSON.stringify(list)) return;
  if (next.length === 0) deleteInstanceSettingSync(SUMMARY_REMOVALS_OWED);
  else writeInstanceSettingTextSync(SUMMARY_REMOVALS_OWED, JSON.stringify(next));
  log.debug('The owed summary removals changed', { before: list.length, owed: next.length });
}

/** What is owed of a chat in a store from now on, whatever was before. */
export function setSummaryRemovalsOwed(chatId: string, mountPointId: string, linkIds: readonly (string | null)[]): void {
  change(([chat, store]) => chat === chatId && store === mountPointId, [...new Set(linkIds)].map((linkId) => [chatId, mountPointId, linkId] as const));
}

const keyOf = (removal: OwedRemoval): string => removal.join('\n');

/** These have been made, or their files are gone. */
export function summaryRemovalsSettled(settled: readonly OwedRemoval[]): void {
  if (settled.length === 0) return;
  const keys = new Set(settled.map(keyOf));
  change((removal) => keys.has(keyOf(removal)));
}

/** The store holds other contents now, or is gone. */
export function forgetSummaryRemovalsOwedBy(mountPointId: string): void {
  change(([, store]) => store === mountPointId);
}
