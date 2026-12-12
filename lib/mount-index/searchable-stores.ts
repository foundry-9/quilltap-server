/**
 * Which stores a search of "everything" covers.
 *
 * Three searches look across all the operator's stores when no narrower scope
 * is given: the search bar's keyword search, the composer's `#` document
 * menu, and semantic search. They share one rule: every enabled store, less
 * the vaults of archived characters. An archived character is a tombstone,
 * and its vault's contents are not to surface anywhere until the character is
 * brought back.
 *
 * The rule fails closed. If the archived vaults cannot be told apart, no
 * character vault is searched at all; ordinary stores still are.
 *
 * @module mount-index/searchable-stores
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { getArchivedCharacterVaultMountPointIds } from './character-vault';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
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
  /** How many enabled stores there were before anything was left out. */
  enabledCount: number;
  /** How many stores were left out (archived vaults and the caller's own exclusions). */
  excludedCount: number;
}

export async function resolveSearchableStores(
  options: SearchableStoresOptions = {},
): Promise<SearchableStores> {
  const enabled = await getRepositories().docMountPoints.findEnabled();

  const excluded = new Set<string>(options.exclude ?? []);
  try {
    for (const id of await getArchivedCharacterVaultMountPointIds()) excluded.add(id);
  } catch (error) {
    logger.error(
      'Could not resolve archived character vaults; leaving every character vault out of the search',
      { error: getErrorMessage(error) },
    );
    for (const mp of enabled) {
      if (mp.storeType === 'character') excluded.add(mp.id);
    }
  }

  const wanted = options.only && options.only.length > 0 ? new Set(options.only) : null;
  const stores = enabled.filter(mp => !excluded.has(mp.id) && (!wanted || wanted.has(mp.id)));

  logger.debug('Resolved the stores a search covers', {
    enabled: enabled.length,
    excluded: excluded.size,
    requested: wanted?.size ?? null,
    inScope: stores.length,
  });
  return { stores, enabledCount: enabled.length, excludedCount: excluded.size };
}
