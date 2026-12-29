/**
 * Bring every document store's name into line with the naming rules in
 * `store-names.ts`: one case-insensitive namespace, each live character vault
 * named after its character, and every vault no character points at retired to
 * `"<Name> Version <timestamp> Store"`.
 *
 * Runs at boot (after the character-vault backfill, so a vault awaiting
 * adoption is adopted first), at the end of a backup restore and a `.qtap`
 * import, and whenever a character is renamed or deleted. A no-op when the
 * instance already conforms: a few reads and a pure plan.
 *
 * A character or a store that cannot be read throws, and nothing is renamed: an
 * empty list of characters would retire every vault. A character whose row is
 * damaged is there, so its vault keeps its name until the row can be used.
 *
 * Parent-process only. The renames go through the repository's one rename
 * door, `DocMountPointsRepository.renameStores`: one transaction on the
 * mount-index database, in two phases so a swap of names can never trip the
 * unique name index, with each store's former names kept in step (a vault
 * renamed with its character still answers to its old name). The same call
 * repairs former names that drifted from the rules, so it runs when there is
 * nothing to rename too. In the job child — whose database is read-only — it
 * does nothing; the parent's next pass picks up whatever the child changed.
 *
 * @module mount-index/reconcile-store-names
 */

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { getRawMountIndexDatabase, isMountIndexDegraded } from '@/lib/database/backends/sqlite/mount-index-client';
import { publishRealtime } from '@/lib/realtime/bus';
import { planFormerNames, planStoreNames, type StoreRename } from './store-names';
import { isJobChild } from '@/lib/process/runtime';

const log = logger.child({ module: 'mount-index:reconcile-store-names' });

export interface StoreNameReconcileResult {
  renamed: StoreRename[];
  skippedReason: 'job-child' | 'mount-index-unavailable' | null;
}

export async function reconcileStoreNames(trigger: string): Promise<StoreNameReconcileResult> {
  if (isJobChild()) {
    log.debug('Store-name reconcile skipped in the job child', { trigger });
    return { renamed: [], skippedReason: 'job-child' };
  }
  if (isMountIndexDegraded() || !getRawMountIndexDatabase()) {
    log.warn('Store-name reconcile skipped: mount-index database unavailable', { trigger });
    return { renamed: [], skippedReason: 'mount-index-unavailable' };
  }

  const repos = getRepositories();
  const [stores, everyCharacter] = await Promise.all([
    repos.docMountPoints.readEvery().then((every) => every.rows),
    repos.characters.readEveryRaw(),
  ]);
  const characters = everyCharacter.rows;
  // Asked of the pointer column alone, and only when a row could not be used.
  const linkedStoreIds = new Set(everyCharacter.skipped.length > 0 ? await repos.characters.findStorePointers() : []);
  const renames = planStoreNames(stores, characters, { linkedStoreIds, count: everyCharacter.skipped.length });
  const formerNameChanges = planFormerNames(stores, renames.map((r) => ({ id: r.id, to: r.to }))).size;
  log.debug('Store-name reconcile planned', {
    trigger,
    storeCount: stores.length,
    characterCount: characters.length,
    damagedCharacters: everyCharacter.skipped.length,
    renameCount: renames.length,
    formerNameChanges,
  });
  if (renames.length === 0 && formerNameChanges === 0) return { renamed: [], skippedReason: null };

  await repos.docMountPoints.renameStores(renames.map((r) => ({ id: r.id, to: r.to })));
  if (renames.length === 0) return { renamed: [], skippedReason: null };

  for (const rename of renames) {
    log.info('Renamed document store to its rightful name', { trigger, ...rename });
  }
  publishRealtime('mountPoints');
  return { renamed: renames, skippedReason: null };
}
