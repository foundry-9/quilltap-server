/**
 * Whether a store is the vault of an archived character, for the writers' guard
 * (refactor 5.1, S10.P8). Such a vault is an ordinary open store, and takes nothing new
 * until the character is back (`capabilities.ts` has the rule).
 *
 * The question is asked of the character's own row each time and kept nowhere, so an
 * archive and a wake count from the write after them. Reads only, so the job child
 * asks it too.
 *
 * @module mount-index/archived-owner
 */

import { logger } from '@/lib/logger';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { putsIn, storeWriteRefusal, type StoreOwner, type StoreWriteVerb } from './capabilities';
import { holdersOfStore, type StoreHolder } from './store-holders';

const LOG_CONTEXT = 'mount-index.archived-owner';

/**
 * The archived character whose vault the store is, or null. Where two characters
 * point at one store, one of them archived is enough
 * (`holdersOfStore` answers them all). Only a store of type
 * `character` is anybody's vault: the type of an owned one cannot be changed
 * (`updateStore`), so no other store costs a read.
 *
 * @throws when the owner cannot be read: unknown is not awake
 */
export async function archivedOwnerOf(store: Pick<DocMountPoint, 'id' | 'storeType'>): Promise<StoreHolder | null> {
  if (store.storeType !== 'character') return null;
  const holders = await holdersOfStore(store.id, ['character']);
  const archived = holders.find((holder) => holder.archived) ?? null;
  logger.debug('Asked whose vault a store is', { context: LOG_CONTEXT, mountPointId: store.id, characterIds: holders.map(({ id }) => id), archivedId: archived?.id ?? null });
  return archived;
}

/** {@link archivedOwnerOf} as the capability flags take it. */
export async function storeOwnerOf(store: Pick<DocMountPoint, 'id' | 'storeType'>): Promise<StoreOwner> {
  return { ownerArchived: (await archivedOwnerOf(store)) !== null };
}

/**
 * Why a store refuses `verb` right now, or null: `storeWriteRefusal` with its owner
 * asked. For whoever wants the reason and does not write; a writer asks the guard
 * (`store-write-guard.ts`), which logs and throws it.
 *
 * @throws when the owner cannot be read
 */
export async function storeRefusalNow(store: DocMountPoint, verb: StoreWriteVerb): Promise<string | null> {
  // What the row says goes first, and needs no other read.
  return storeWriteRefusal(store, verb, { ownerArchived: false })
    ?? (putsIn(verb) ? storeWriteRefusal(store, verb, await storeOwnerOf(store)) : null);
}
