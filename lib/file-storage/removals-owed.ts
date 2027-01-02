/**
 * What is to be taken out of a document store and is still there, because the store
 * took no write when it was to go: it was frozen, or being converted.
 *
 * Three kinds of removal are owed, on one list:
 *
 * - `summary`: the copy of a conversation's summary in a character's vault. It goes
 *   when its chat is deleted, or when a message it covers was changed. Left at that,
 *   the words of a deleted chat would stay for good, and once the vault takes writes
 *   again recall would offer them. The entry names the file by its link's id, because
 *   the chat may live on and get a new summary: that one stays. Only when the copies
 *   could not be told from the other files is it `null`, for every copy that is there;
 *   the next summary that is written replaces such an entry with the copies it could
 *   not remove. A removal that failed for another reason is owed as well.
 * - `tag` and `project`: the id of a deleted tag or project, on the files of a store
 *   (`deleted-ids.ts`). Until it is taken off, a reader that shows what a file is
 *   filed under leaves it out ({@link idsOfThingsGone}).
 *
 * The one settler is `settleOwedRemovals` (`settle-removals.ts`): at every start, and
 * when a store is unfrozen. The list is the only ground for a removal later. That a
 * summary's chat is not here is none: an imported character rightly brings summaries
 * of chats that stayed where they were. And what has come back under its id since (an
 * import, a restore) is not removed: `gone` of a summary says that its chat was
 * deleted, and not only its summary withdrawn, which is owed while the chat lives.
 *
 * A store whose contents were replaced since owes nothing: they are not the ones the
 * removal was for ({@link forgetRemovalsOwedBy}, and a wipe).
 *
 * The key is still named for the summaries, the first kind it held, so that a list
 * written before the other two is read where it is, in a database and in a backup. An
 * entry of that time is a tuple of chat, store and link, and is a summary's.
 *
 * Written by the parent only, and synchronously: nothing comes between the read and
 * the write.
 *
 * @module file-storage/removals-owed
 */

import { logger } from '@/lib/logger';
import { INSTANCE_SETTING_KEYS } from '@/lib/instance-settings/keys';
import { getRepositories } from '@/lib/repositories/factory';
import { readEach } from '@/lib/database/repositories/read-each';
import { parseJsonOr } from '@/lib/utils/safe-json';
import { deleteInstanceSettingSync, readInstanceSettingTextSync, writeInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';

const log = logger.child({ module: 'file-storage:removals-owed' });

/** The setting's key in `instance_settings`. */
export const REMOVALS_OWED = 'summary_removals_owed_v1';

/** A copy of a chat's summary: `linkId` null for every copy in the store; `gone` when the chat was deleted. */
export interface OwedSummary { kind: 'summary'; id: string; mountPointId: string; linkId: string | null; gone?: boolean }

/** The id of a deleted thing on the files of a store. */
export interface OwedId { kind: 'tag' | 'project'; id: string; mountPointId: string }

export type OwedRemoval = OwedSummary | OwedId;

/** The removals that are owed. An entry that is damaged is passed over, and the others are kept. */
export function owedRemovals(): OwedRemoval[] {
  const text = readInstanceSettingTextSync(REMOVALS_OWED);
  if (text === null) return [];
  const stored = parseJsonOr<unknown>(text, null);
  if (!Array.isArray(stored)) {
    log.warn('The list of owed removals is not a list; it is started again');
    return [];
  }
  const { schema } = INSTANCE_SETTING_KEYS[REMOVALS_OWED];
  const owed = stored.flatMap((entry): OwedRemoval[] => {
    const read = schema.safeParse([entry]);
    if (!read.success) return [];
    const [sound] = read.data as [readonly [string, string, string | null] | OwedRemoval];
    return ['kind' in sound ? sound : { kind: 'summary', id: sound[0], mountPointId: sound[1], linkId: sound[2] }];
  });
  if (owed.length < stored.length) {
    log.warn('Damaged entries of the owed removals were dropped', { dropped: stored.length - owed.length, owed: owed.length });
  }
  return owed;
}

const keyOf = (removal: OwedRemoval): string =>
  [removal.kind, removal.id, removal.mountPointId, removal.kind === 'summary' ? removal.linkId : ''].join('\n');

/** Take off the list what `goes` names, and put `added` on it. One read, and one write when anything changed. */
function change(goes: (removal: OwedRemoval) => boolean, added: readonly OwedRemoval[] = []): void {
  const list = owedRemovals();
  const next = [...list.filter((removal) => !goes(removal)), ...added];
  if (JSON.stringify(next) === JSON.stringify(list)) return;
  if (next.length === 0) deleteInstanceSettingSync(REMOVALS_OWED);
  else writeInstanceSettingTextSync(REMOVALS_OWED, JSON.stringify(next));
  log.debug('The owed removals changed', { before: list.length, owed: next.length });
}

/** What is owed of a chat's summary in a store from now on, whatever was before. */
export function setSummaryRemovalsOwed(chatId: string, mountPointId: string, linkIds: readonly (string | null)[], { gone = false } = {}): void {
  change(
    (removal) => removal.kind === 'summary' && removal.id === chatId && removal.mountPointId === mountPointId,
    [...new Set(linkIds)].map((linkId): OwedSummary => ({ kind: 'summary', id: chatId, mountPointId, linkId, ...(gone && { gone }) })),
  );
}

/** The id of a deleted tag or project is still on files of a store. */
export const oweId = (removal: OwedId): void => oweIds([removal]);

/** {@link oweId} for several stores. May be called in the transaction that deletes the thing. */
export function oweIds(removals: readonly OwedId[]): void {
  if (removals.length === 0) return;
  const keys = new Set(removals.map(keyOf));
  change((other) => keys.has(keyOf(other)), removals);
}

/** These have been made, or there is nothing left to make them for. */
export function removalsSettled(settled: readonly OwedRemoval[]): void {
  if (settled.length === 0) return;
  const keys = new Set(settled.map(keyOf));
  change((removal) => keys.has(keyOf(removal)));
}

/** The store holds other contents now, or is gone. */
export function forgetRemovalsOwedBy(mountPointId: string): void {
  change((removal) => removal.mountPointId === mountPointId);
}

/** What a removal is owed for, if it is there again under its id. */
async function thingOf({ kind, id }: Pick<OwedRemoval, 'kind' | 'id'>): Promise<object | null> {
  const { chats, tags, projects } = getRepositories();
  switch (kind) {
    case 'summary': return chats.findById(id);
    case 'tag': return tags.findById(id);
    case 'project': return projects.findByIdRaw(id);
  }
}

/**
 * Of some removals, those whose thing is there again, which must not be made, and those
 * of which that could not be read. A summary that was only withdrawn is never "back":
 * its chat did not go.
 */
export async function thingsBack(removals: readonly OwedRemoval[]): Promise<{ back: Set<OwedRemoval>; unread: Set<OwedRemoval> }> {
  const { rows, unread } = await readEach(removals.filter((removal) => removal.kind !== 'summary' || removal.gone === true), thingOf);
  return { back: new Set(rows.keys()), unread: new Set(unread.map(({ key }) => key)) };
}

/**
 * The ids of deleted tags and projects that some file still carries because its store
 * is frozen. A reader that shows or passes on what a file is filed under leaves these
 * out; one that looks up what an id names finds nothing and needs no filter. An id of
 * which it cannot be read whether its thing is there again counts as gone.
 */
export async function idsOfThingsGone(): Promise<ReadonlySet<string>> {
  const owed = owedRemovals().filter((removal) => removal.kind !== 'summary');
  if (owed.length === 0) return new Set();
  const { back } = await thingsBack(owed);
  return new Set(owed.filter((removal) => !back.has(removal)).map(({ id }) => id));
}

/** A list of ids without those of things that are gone. */
export const withoutGone = (ids: readonly string[], gone: ReadonlySet<string>): string[] => ids.filter((id) => !gone.has(id));
