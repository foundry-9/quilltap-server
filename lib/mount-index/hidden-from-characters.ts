/**
 * Whether a file in a document store is hidden from characters: the one
 * question for a caller that would name it to them or hand them its bytes
 * (a Librarian note, an attachment). The `doc_*` gates ask more, of a path
 * they have resolved (`lib/tools/handlers/doc-edit/shared.ts`).
 *
 * @module mount-index/hidden-from-characters
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getErrorMessage } from '@/lib/error-utils';
import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { isUnderDisguisesFolder } from '@/lib/disguises/folders';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { storeMayBeRead, storeOutOfSight, type StoreOutOfSight } from './capabilities';
import { pathsThroughLinks } from './indexed-place';
import { policyOfFileChangedSince, policyOfUnindexedFile } from './unindexed-file-policy';

const logger = createServiceLogger('MountIndex:HiddenFromCharacters');

const storeOf = (mountPointId: string): Promise<DocMountPoint | null> =>
  withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(mountPointId));

/**
 * Why nothing of a store may be given to a character or a model, what the database
 * holds of it included; null when it may be read (`storeOutOfSight`), and for one that
 * is gone: what is asked of it next says so.
 */
export async function whyOutOfSight(mountPointId: string): Promise<StoreOutOfSight | null> {
  const store = await storeOf(mountPointId);
  return store && storeOutOfSight(store);
}

/**
 * True when the indexed document at (mountPointId, relativePath) is
 * `character_read:false`. Returns false for non-mount scopes and missing links.
 * A lookup that fails says nothing of the file, so it counts as hidden: a note
 * left out is a smaller loss than the name of a closed file in a chat.
 *
 * Everything in a store that is out of sight (`storeMayBeRead`) is hidden, what the
 * database holds of it included, and its folder is not looked at.
 *
 * In a folder-backed store the entry is under the path as the disk has it, so
 * a file named through a symbolic link, or in other letters than the disk's, is
 * looked up there too (#1135), as the `doc_*` gates do (`policyLinkFor`). A file
 * under `Disguises/` is hidden before any scan has indexed it, and a Markdown file
 * the index has no row for, or an older one, by its own frontmatter
 * (`policyOfUnindexedFile`, `policyOfFileChangedSince`).
 */
export async function documentHiddenFromCharacters(
  mountPointId: string | null | undefined,
  relativePath: string | null | undefined,
): Promise<boolean> {
  if (!mountPointId || !relativePath) return false;
  if (isUnderDisguisesFolder(relativePath)) return true;
  try {
    const repos = getRepositories();
    const link = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath));
    if (link?.allowCharacterRead === false) return true;
    const store = await storeOf(mountPointId);
    if (store && !storeMayBeRead(store)) {
      logger.debug('A document is hidden: its store is out of sight', { mountPointId, relativePath });
      return true;
    }
    if (!store || store.mountType === 'database') return false;
    const { diskRelativePath, entryRelativePath } = await pathsThroughLinks(store, relativePath);
    let own = link;
    for (const at of [entryRelativePath, diskRelativePath]) {
      if (at === undefined) continue;
      own = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointAndPath(mountPointId, at));
      if (isUnderDisguisesFolder(at) || own?.allowCharacterRead === false) {
        logger.debug('A document is hidden under its path on disk', { mountPointId, relativePath, at });
        return true;
      }
    }
    const fileAt = diskRelativePath ?? relativePath;
    const now = own ? await policyOfFileChangedSince(store, { ...own, relativePath: fileAt }) : await policyOfUnindexedFile(store, fileAt);
    if (now?.characterRead !== false) return false;
    logger.debug('A document is hidden by its own text, which the index has not read yet', { mountPointId, relativePath, indexed: own !== null });
    return true;
  } catch (error) {
    logger.warn('Could not tell whether a document is hidden from characters; it is not announced', {
      mountPointId, relativePath, error: getErrorMessage(error),
    });
    return true;
  }
}
