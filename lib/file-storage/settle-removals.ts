/**
 * The settler of the owed removals (`removals-owed.ts`): every start runs it, and so
 * does unfreezing a store. Each kind has its own remover; what is common to them is
 * asked here, once: whether the store is still there, whether it takes a write, and
 * whether the thing that had gone is back.
 *
 * A folder store that is unfrozen before its first scan is settled without waiting for
 * that scan. The ids are in the index and not on the disk, and a scan neither reads
 * nor writes them, so neither order changes what the other finds.
 *
 * @module file-storage/settle-removals
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { storeTakesWrites } from '@/lib/mount-index/store-write-guard';
import { throwIfRunStopped } from '@/lib/process/stoppable-runs';
import { forEachRow } from '@/lib/utils/for-each-row';
import { oneChangePerVault, removeOwedSummaries } from './conversation-summary-vault-bridge';
import { takeIdOffFiles } from './deleted-ids';
import { forgetRemovalsOwedBy, owedRemovals, removalsSettled, thingsBack, type OwedRemoval, type OwedSummary } from './removals-owed';

const log = logger.child({ module: 'file-storage:settle-removals' });

/** Make what one store owes. The caller holds the store, so that no summary is written meanwhile. */
async function settleStore(mountPointId: string): Promise<void> {
  const owed = owedRemovals().filter((removal) => removal.mountPointId === mountPointId);
  if (owed.length === 0) return;
  if (!(await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(mountPointId)))) return forgetRemovalsOwedBy(mountPointId);
  if (!(await storeTakesWrites(mountPointId, 'settle-removals', 'delete'))) return;

  const { back, unread } = await thingsBack(owed);
  const settled: OwedRemoval[] = [];
  const summaries: OwedSummary[] = [];
  try {
    await forEachRow(owed, async (removal) => {
      throwIfRunStopped();
      try {
        if (unread.has(removal)) {
          log.warn('It could not be read whether what an owed removal is for is there again; the next start tries again', { ...removal });
        } else if (back.has(removal)) {
          log.debug('An owed removal is dropped: what had gone is there again', { ...removal });
          settled.push(removal);
        } else if (removal.kind === 'summary') {
          summaries.push(removal);
        } else {
          // Off every store: a copy made from this one meanwhile carries the id too.
          const { owedBy } = await takeIdOffFiles(removal.kind, removal.id);
          if (!owedBy.some((store) => store.mountPointId === mountPointId)) settled.push(removal);
        }
      } catch (error) {
        log.warn('An owed removal could not be made; the next start tries again', { ...removal, error: getErrorMessage(error) });
      }
    });
    if (summaries.length > 0) await removeOwedSummaries(mountPointId, summaries, (removal) => settled.push(removal));
  } finally {
    // Once for the store: the list can be long.
    removalsSettled(settled);
  }
}

/**
 * Make the removals that are owed. What still cannot be made, because its store is
 * frozen still or for a failure, stays owed. Parent only.
 */
export async function settleOwedRemovals(): Promise<void> {
  const owed = owedRemovals();
  if (owed.length === 0) return;
  await forEachRow(new Set(owed.map(({ mountPointId }) => mountPointId)), async (mountPointId) => {
    throwIfRunStopped();
    try {
      await oneChangePerVault(mountPointId, () => settleStore(mountPointId));
    } catch (error) {
      throwIfRunStopped();
      log.warn('What a store owes of removals could not be looked at; the next start tries again', { mountPointId, error: getErrorMessage(error) });
    }
  });
  log.info('Looked at the removals that were owed', { owed: owed.length, left: owedRemovals().length });
}
