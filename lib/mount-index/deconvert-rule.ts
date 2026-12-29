/**
 * Which stores may leave the database.
 *
 * A character's vault, a project's or a group's own store and Quilltap General
 * are read from `doc_mount_documents` and nowhere else. Written out to a folder,
 * their readers find nothing: for General, the state, scenarios, wardrobe, Atlas
 * and Inventory that every chat shares. One that an earlier version moved out
 * can still be converted back.
 *
 * `store-admin.ts` refuses by {@link databaseOnlyReason}, and the store routes
 * answer `mayDeconvert` from {@link storesThatMayDeconvert}: one rule, asked
 * of one store and of a whole list.
 *
 * @module mount-index/deconvert-rule
 */

import { getGeneralMountPointIdOrThrow } from '@/lib/instance-settings';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { getErrorMessage } from '@/lib/error-utils';
import { classifyMountOrThrow } from './reach';

const logger = createServiceLogger('MountIndex:DeconvertRule');

/**
 * The built-in stores that stay, each by the pointer that names it, never by the
 * store's name. Both functions below go by this list.
 */
const BUILT_IN_STORES_THAT_STAY: ReadonlyArray<{ storeId: () => Promise<string | null>; reason: string }> = [
  { storeId: () => getGeneralMountPointIdOrThrow(), reason: 'Quilltap General is shared by every chat' },
];

/**
 * Whose the store is, as the start of a sentence, when that keeps it in the
 * database ("This vault belongs to Ada"); null when it may leave. An archived
 * character's vault stays too: the character can be woken.
 *
 * @throws whatever a read threw: an owner that could not be read is not "no owner"
 */
export async function databaseOnlyReason(mountPointId: string): Promise<string | null> {
  for (const { storeId, reason } of BUILT_IN_STORES_THAT_STAY) {
    if ((await storeId()) === mountPointId) return reason;
  }
  const owner = await classifyMountOrThrow(mountPointId);
  if (owner === null) return null;
  return owner.scope === 'character'
    ? `This vault belongs to ${owner.ownerName}`
    : `This store belongs to the ${owner.scope} ${owner.ownerName}`;
}

/**
 * The ids of those of `stores` that {@link databaseOnlyReason} would let go to
 * a folder, for a listing: a fixed number of queries, however many stores there
 * are. Null when it could not be worked out, so that a list of stores still
 * answers; the caller then leaves the fact out, and nothing is offered.
 */
export async function storesThatMayDeconvert(
  stores: ReadonlyArray<Pick<DocMountPoint, 'id' | 'mountType'>>,
): Promise<Set<string> | null> {
  try {
    const { characters, projects, groups } = getRepositories();
    const owned = new Set<string | null>([
      ...(await Promise.all(BUILT_IN_STORES_THAT_STAY.map(({ storeId }) => storeId()))),
      ...(await characters.findStorePointersOrThrow()),
      ...(await projects.findStorePointersOrThrow()),
      ...(await groups.findStorePointersOrThrow()),
    ]);
    const may = new Set(
      stores.filter((s) => s.mountType === 'database' && !owned.has(s.id)).map((s) => s.id),
    );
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
