/**
 * Which stores a search of "everything" covers.
 *
 * Three searches look across all the operator's stores when no narrower scope
 * is given: the search bar's keyword search, the composer's `#` document
 * menu, and semantic search. They share one rule: every store that
 * may be read, frozen ones included (`storeMayBeRead`, `capabilities.ts`), less
 * the vaults of archived characters. An archived character is a tombstone,
 * and its vault's contents are not to surface anywhere until the character is
 * brought back.
 *
 * The rule fails closed. If the archived vaults cannot be told apart, no
 * character vault is searched at all; ordinary stores still are. Whoever asks
 * hands on what was left out (`search-says-what-it-left-out.test.ts`).
 *
 * @module mount-index/searchable-stores
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { getArchivedCharacterVaultMountPointIds } from './character-vault';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import type { StoresNotSearched } from '@/lib/schemas/search.types';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createServiceLogger('MountIndex:SearchableStores');

export interface SearchableStoresOptions {
  /** Keep only these stores, when given and non-empty. */
  only?: readonly string[];
  /** Leave these stores out as well. */
  exclude?: readonly string[];
}

export interface SearchableStores {
  stores: DocMountPoint[];
  /** How many stores that may be read there were before anything was left out. */
  readableCount: number;
  /** How many stores were left out (archived vaults and the caller's own exclusions). */
  excludedCount: number;
  /** Set when every character vault was left out because the archived ones could not be told apart. */
  vaultsUnread?: true;
  /**
   * The ids of the stores that belong to the search and whose rows
   * could not be read, when there are any: the search does not cover them.
   */
  unread?: string[];
}

/** What the search does not cover because it could not be read, as an answer says it: empty when it covers all. */
export function storesNotSearched({ unread, vaultsUnread }: Pick<SearchableStores, 'unread' | 'vaultsUnread'>): StoresNotSearched {
  return {
    ...(unread ? { unreadStores: unread.length } : {}),
    ...(vaultsUnread ? { vaultsUnread } : {}),
  };
}

export async function resolveSearchableStores(
  options: SearchableStoresOptions = {},
): Promise<SearchableStores> {
  const { stores: readable, unread: damaged } = await getRepositories().docMountPoints.findReadableWithUnread();

  const excluded = new Set<string>(options.exclude ?? []);
  let vaultsUnread: true | undefined;
  try {
    for (const id of await getArchivedCharacterVaultMountPointIds()) excluded.add(id);
  } catch (error) {
    logger.error(
      'Could not resolve archived character vaults; leaving every character vault out of the search',
      { error: getErrorMessage(error) },
    );
    vaultsUnread = true;
    for (const mp of readable) {
      if (mp.storeType === 'character') excluded.add(mp.id);
    }
  }

  const wanted = options.only && options.only.length > 0 ? new Set(options.only) : null;
  const covered = (id: string): boolean => !excluded.has(id) && (!wanted || wanted.has(id));
  const stores = readable.filter(mp => covered(mp.id));
  const unread = damaged.filter(covered);

  logger.debug('Resolved the stores a search covers', {
    readable: readable.length,
    excluded: excluded.size,
    requested: wanted?.size ?? null,
    inScope: stores.length,
    unread: unread.length,
  });
  return {
    stores,
    readableCount: readable.length + damaged.length,
    excludedCount: excluded.size,
    ...(vaultsUnread ? { vaultsUnread } : {}),
    ...(unread.length > 0 ? { unread } : {}),
  };
}
