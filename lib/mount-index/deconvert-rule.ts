/**
 * Which stores may leave the database.
 *
 * A character's vault and a project's or a group's own store are read from
 * `doc_mount_documents` and nowhere else. Written out to a folder, their
 * readers find nothing. The stores every instance must have (`BUILT_IN_STORES`,
 * each known by its pointer and never by its name) stay for the same reason:
 * Quilltap General's state, scenarios, wardrobe, Atlas and Inventory are read
 * there, and new uploads and backgrounds have nowhere else to go. Such a store
 * may be copied out, but nothing turns it into another kind of store.
 *
 * `store-admin.ts` refuses by {@link databaseOnlyReason}, and the store routes
 * answer `mayDeconvert` from {@link storesThatMayDeconvert}: one rule, asked
 * of one store and of a whole list.
 *
 * An earlier version let a built-in store go. {@link storesStrandedInFolder}
 * says which are in a folder now, so that the store card can say why they do
 * not work and that Convert brings them back.
 *
 * @module mount-index/deconvert-rule
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { getErrorMessage } from '@/lib/error-utils';
import { builtInStoreNames } from './built-in-store-ids';
import { getArchivedCharacterVaultMountPointIds } from './character-vault';
import { classifyMountOrThrow } from './reach';
import { inOneList, nameHolders } from './store-holders';

const logger = createServiceLogger('MountIndex:DeconvertRule');

type StoreKind = Pick<DocMountPoint, 'id' | 'mountType'>;

/**
 * Why the store has to stay in the database, as the start of a sentence ("This
 * vault belongs to Ada"), with every holder named; null when it may leave. An
 * archived character's vault stays too: the character can be woken.
 *
 * @throws whatever a read threw: an owner that could not be read is not "no owner"
 */
export async function databaseOnlyReason(mountPointId: string): Promise<string | null> {
  const builtIn = (await builtInStoreNames()).get(mountPointId);
  if (builtIn !== undefined) return `This is ${builtIn}, a store that every Quilltap instance must have`;
  const owner = await classifyMountOrThrow(mountPointId);
  if (owner === null) return null;
  const { scope, ownerName, holders } = owner;
  if (holders.length === 0) return `This store belongs to ${ownerName}`;
  const kinds = [...new Set(holders.map(({ kind }) => kind))];
  if (kinds.length === 1 && scope === 'character') return `This vault belongs to ${(await nameHolders(holders)).label}`;
  const named = await Promise.all(kinds.map(async (kind) => {
    const ofKind = holders.filter((holder) => holder.kind === kind);
    return `the ${kind}${ofKind.length > 1 ? 's' : ''} ${(await nameHolders(ofKind)).label}`;
  }));
  return `This store belongs to ${inOneList(named)}`;
}

/**
 * The ids of those of `stores` that {@link databaseOnlyReason} would let go to
 * a folder, for a listing: a fixed number of queries, however many stores there
 * are. Null when it could not be worked out, so that a list of stores still
 * answers; the caller then leaves the fact out, and nothing is offered.
 */
export async function storesThatMayDeconvert(stores: ReadonlyArray<StoreKind>): Promise<Set<string> | null> {
  try {
    const { characters, projects, groups } = getRepositories();
    const mustStay = new Set([
      ...(await builtInStoreNames()).keys(),
      ...(await characters.findStorePointers()),
      ...(await projects.findStorePointers()),
      ...(await groups.findStorePointers()),
    ]);
    const may = new Set(stores.filter((s) => s.mountType === 'database' && !mustStay.has(s.id)).map((s) => s.id));
    logger.debug('Worked out which stores may leave the database', { stores: stores.length, may: may.size });
    return may;
  } catch (error) {
    logger.warn('Could not work out which stores may leave the database; Deconvert is not offered', {
      stores: stores.length,
      error: getErrorMessage(error),
    });
    return null;
  }
}

/**
 * The ids of those of `stores` that are built-in and in a folder, where
 * Quilltap does not use them. Null when the pointers could not be read; the
 * caller then leaves the fact out.
 */
export async function storesStrandedInFolder(stores: ReadonlyArray<StoreKind>): Promise<Set<string> | null> {
  try {
    const builtIn = await builtInStoreNames();
    const stranded = new Set(stores.filter((s) => s.mountType !== 'database' && builtIn.has(s.id)).map((s) => s.id));
    logger.debug('Looked for built-in stores in a folder', { stores: stores.length, stranded: [...stranded] });
    return stranded;
  } catch (error) {
    logger.warn('Could not tell whether a built-in store is in a folder', {
      stores: stores.length,
      error: getErrorMessage(error),
    });
    return null;
  }
}

/**
 * The ids of those of `stores` that are built-in, for the store lists: none of them
 * can be frozen (`built-in-stores.ts`), and one that an older version switched off
 * is said to be. Null when the pointers could not be read; the caller then leaves
 * the fact out.
 */
export async function storesBuiltIn(stores: ReadonlyArray<Pick<DocMountPoint, 'id'>>): Promise<Set<string> | null> {
  try {
    const builtIn = await builtInStoreNames();
    return new Set(stores.filter(({ id }) => builtIn.has(id)).map(({ id }) => id));
  } catch (error) {
    logger.warn('Could not tell which stores are built in', { stores: stores.length, error: getErrorMessage(error) });
    return null;
  }
}

/**
 * Those of the stores that are the vault of an archived character, for the store
 * routes: such a vault takes nothing new (`archived-owner.ts`). Null when the
 * characters could not be read.
 */
export async function storesOfArchivedCharacters(
  stores: ReadonlyArray<Pick<DocMountPoint, 'id' | 'storeType'>>,
): Promise<Set<string> | null> {
  const vaults = stores.filter(({ storeType }) => storeType === 'character');
  if (vaults.length === 0) return new Set();
  try {
    const archived = new Set(await getArchivedCharacterVaultMountPointIds());
    return new Set(vaults.filter(({ id }) => archived.has(id)).map(({ id }) => id));
  } catch (error) {
    logger.warn('Could not tell which vaults belong to archived characters', { vaults: vaults.length, error: getErrorMessage(error) });
    return null;
  }
}
