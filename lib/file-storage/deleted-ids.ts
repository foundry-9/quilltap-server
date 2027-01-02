/**
 * Taking the id of a deleted tag or project off the files that carry it.
 *
 * **The one way an id leaves the files of every store.** A tag's id is in a file's
 * meta, a project's among its subjects. Nothing in a frozen store changes, so there
 * the id stays, and its removal is owed (`removals-owed.ts`) and made by the same
 * function when the store is unfrozen.
 *
 * **A tag or a project is deleted through {@link deleteWithItsId}**, which reads the
 * stores before and takes the id off after. Parent only: a tag and a project are
 * deleted by a person.
 *
 * @module file-storage/deleted-ids
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { getRepositories } from '@/lib/repositories/factory';
import { readEach } from '@/lib/database/repositories/read-each';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { storeIsFrozen, storeOutOfSight, storeWriteRefusal } from '@/lib/mount-index/capabilities';
import type { StillFiledUnder } from '@/lib/api/contract/responses';
import { oweId, oweIds, removalsSettled, type OwedId } from './removals-owed';

const log = logger.child({ module: 'file-storage:deleted-ids' });

/** A store whose files carry the id still, and why. */
export interface StoreThatOwes {
  mountPointId: string;
  reason: StillFiledUnder['reason'];
}

/**
 * Take the id off the files of every store that takes a write, and owe it for the
 * others, and for one whose files could not be changed. An archived character's vault
 * takes nothing new, but this takes something away. A store that an import is
 * still filling is not frozen, and nobody would settle a debt of it, so its files are
 * changed at once.
 *
 * @returns how many files it came off, and the stores that owe it now
 * @throws when the stores that have it cannot be read
 */
export async function takeIdOffFiles(kind: OwedId['kind'], id: string): Promise<{ files: number; owedBy: StoreThatOwes[] }> {
  return withStrictRepositoryFailures(async () => {
    const { docMountFileLinks, docMountPoints } = getRepositories();
    let files = 0;
    const owedBy: StoreThatOwes[] = [];
    for (const mountPointId of await docMountFileLinks.findStoresFiledUnder(kind, id)) {
      let reason: StillFiledUnder['reason'] = 'unwritable';
      try {
        const store = await docMountPoints.findById(mountPointId);
        if (!store || storeOutOfSight(store) === 'being-built' || !storeWriteRefusal(store, 'delete')) {
          files += await docMountFileLinks.removeFiledUnder(kind, id, mountPointId);
          continue;
        }
        // One that is both is settled when it is unfrozen, and not before.
        reason = storeIsFrozen(store) ? 'frozen' : 'converting';
      } catch (error) {
        log.warn('The id of a deleted thing could not be taken off the files of a store; it is owed', { kind, id, mountPointId, error: getErrorMessage(error) });
      }
      oweId({ kind, id, mountPointId });
      owedBy.push({ mountPointId, reason });
    }
    log.debug('Took the id of a deleted thing off the files that carry it', { kind, id, files, owedBy });
    return { files, owedBy };
  });
}

/**
 * Delete a tag or a project, `remove` being its delete, and take its id off the files.
 *
 * The stores that carry the id are read before, so that when they cannot be, nothing has
 * changed and the delete can be asked for again. Nothing is taken off before the thing has
 * gone: a delete that fails leaves its files filed as they were. From then on the id is
 * owed by those stores until it is off their files, so a stop in between loses nothing.
 *
 * `remove` may call `owe` in the transaction that deletes the thing, and then the one does
 * not happen without the other. When it does not, the debt is written as soon as it is done.
 *
 * @returns what `remove` answered, how many files the id came off, and the stores whose
 *   files carry it still
 */
export async function deleteWithItsId<R>(
  kind: OwedId['kind'], id: string, remove: (owe: () => void) => Promise<R>,
): Promise<{ removed: R; files: number; owedBy: StillFiledUnder[] }> {
  const filedIn = await getRepositories().docMountFileLinks.findStoresFiledUnder(kind, id);
  const debts = filedIn.map((mountPointId): OwedId => ({ kind, id, mountPointId }));
  let owes = false;
  const owe = (): void => {
    oweIds(debts);
    owes = true;
  };
  const removed = await remove(owe);

  let after: { files: number; owedBy: StoreThatOwes[] } = {
    files: 0, owedBy: filedIn.map((mountPointId) => ({ mountPointId, reason: 'unwritable' as const })),
  };
  try {
    if (!owes) owe();
    after = await takeIdOffFiles(kind, id);
    removalsSettled(debts.filter((debt) => !after.owedBy.some(({ mountPointId }) => mountPointId === debt.mountPointId)));
  } catch (error) {
    // The thing is gone, so this is no failure of its delete. What is owed stays owed.
    log.warn(`The id of a deleted thing could not be taken off its files; the removals ${owes ? 'stay owed' : 'could not be written down either, so its files keep it'}`, { kind, id, stores: filedIn.length, error: getErrorMessage(error) });
  }
  const { rows } = await readEach(after.owedBy.map(({ mountPointId }) => mountPointId), (store) => getRepositories().docMountPoints.findById(store));
  return {
    removed,
    files: after.files,
    owedBy: after.owedBy.map(({ mountPointId, reason }) => ({ id: mountPointId, name: rows.get(mountPointId)?.name ?? 'a store that cannot be read', reason })),
  };
}
