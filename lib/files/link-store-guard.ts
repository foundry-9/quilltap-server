/**
 * The writers' guard for what is recorded beside a stored file: its tags, what it
 * is filed for, its caption. Such a write goes by the file's link and not through
 * a door of its store, so whoever makes one asks here first (#1507).
 *
 * @module files/link-store-guard
 */

import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { guardStoreWriteById, storeTakesWrites } from '@/lib/mount-index/store-write-guard';

async function storeOf(linkId: string): Promise<string | null> {
  const link = await withStrictRepositoryFailures(() => getRepositories().docMountFileLinks.findByIdWithContent(linkId));
  return link?.mountPointId ?? null;
}

/**
 * Refuse a person's change of a file's record while its store takes no write. A
 * link that is not there is the caller's to answer.
 *
 * @throws StoreShutError
 */
export async function guardLinkStore(linkId: string, door: string): Promise<void> {
  const mountPointId = await storeOf(linkId);
  if (mountPointId) await guardStoreWriteById(mountPointId, 'write', { door });
}

/**
 * Whether Quilltap may file something beside a file right now, for a record that
 * nothing is refused for (which message a picture is in): false when the file's
 * store is switched off or being converted.
 */
export async function linkStoreTakesWrites(linkId: string, door: string): Promise<boolean> {
  const mountPointId = await storeOf(linkId);
  return mountPointId === null || storeTakesWrites(mountPointId, door);
}
