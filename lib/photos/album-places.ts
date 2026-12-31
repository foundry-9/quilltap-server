/**
 * Where a store's album is filed.
 *
 * An album is the store's `photos/` folder. In a folder-backed store `photos`
 * can be a symbolic link, and the index files a picture where that folder really
 * is (#1135, #1145), so `isPhotosRelativePath` alone does not know it for an
 * album picture. A reader that may meet such a store asks here. A character's
 * album does not need to: its vault is always kept in the database.
 *
 * Each question has a strict form (`{ strict: true }`) for a caller that
 * deletes, writes or leaves something out on the answer. The plain form is for
 * a screen or a search: a disk that does not answer reads there as "no linked
 * album".
 *
 * A store that is out of sight (`storeMayBeRead`) is not looked at: its album is what is
 * under `photos/`, and with `strict` every picture in it counts as one, so that nothing is
 * deleted on a guess.
 *
 * @module photos/album-places
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { getRepositories } from '@/lib/repositories/factory';
import { checkBasePathAvailability } from '@/lib/mount-index/base-path-availability';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { storeMayBeRead } from '@/lib/mount-index/capabilities';
import { diskPathOf, leadsNowhere, type StoreFolder } from '@/lib/mount-index/indexed-place';
import { searchDocumentChunks, type DocumentSearchOptions } from '@/lib/mount-index/document-search';
import { isInsideStoreFolder, sameStorePath } from '@/lib/mount-index/store-path-fold';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { isPhotosRelativePath, PHOTOS_FOLDER } from './photos-paths';

type AlbumStore = StoreFolder & Pick<DocMountPoint, 'id'>;

/** `strict`: throw when the disk could not be asked, and do not answer "no linked album". */
export interface AlbumQuestion {
  strict?: boolean;
}

/**
 * The folder a store's `photos` link leads to, or null when `photos` is an
 * ordinary folder, is not there, or leads out of the store. A link to the
 * store's own folder is not one either: it would make the whole store an album.
 *
 * @throws with `strict`, when the disk does not say which of these it is: its
 *   own error, or a `FileOpError` `CONFLICT` while the store's folder is away
 *   (an unplugged drive), since everything in it then reads as not there
 */
export async function linkedAlbumFolder(store: AlbumStore | null, { strict = false }: AlbumQuestion = {}): Promise<string | null> {
  if (!store?.basePath || store.mountType === 'database' || !storeMayBeRead(store)) return null;
  const context = { context: 'photos.album-places', mountPointId: store.id, strict };
  try {
    if (strict) {
      const root = await checkBasePathAvailability(store.basePath);
      if (!root.available) throw new FileOpError(root.storeMessage, 'CONFLICT');
    }
    const folder = await diskPathOf(store, PHOTOS_FOLDER, { strict });
    if (folder === '' || sameStorePath(folder, PHOTOS_FOLDER)) return null;
    logger.debug('A store\'s photos folder is a link', { ...context, folder });
    return folder;
  } catch (error) {
    if (strict && !leadsNowhere(error)) {
      logger.debug('Where a store\'s photos folder leads could not be read', { ...context, error: getErrorMessage(error) });
      throw error;
    }
    logger.debug('A store\'s photos folder leads nowhere in it', { ...context, error: getErrorMessage(error) });
    return null;
  }
}

/** A test for the paths of one store: is the picture there in its album? `strict` as for {@link linkedAlbumFolder}. */
export async function albumPathTester(store: AlbumStore | null, question: AlbumQuestion = {}): Promise<(relativePath: string) => boolean> {
  if (question.strict && store && !storeMayBeRead(store)) return () => true;
  const linked = await linkedAlbumFolder(store, question);
  return (relativePath) => isPhotosRelativePath(relativePath) || (linked !== null && isInsideStoreFolder(relativePath, linked));
}

/** Whether a link is a picture in its store's album. `strict` as for {@link linkedAlbumFolder}. */
export async function isInAlbum(
  link: { mountPointId: string; relativePath: string },
  repos: Pick<ReturnType<typeof getRepositories>, 'docMountPoints'> = getRepositories(),
  question: AlbumQuestion = {},
): Promise<boolean> {
  if (isPhotosRelativePath(link.relativePath)) return true;
  return (await albumPathTester(await repos.docMountPoints.findById(link.mountPointId), question))(link.relativePath);
}

/** `searchDocumentChunks` over the albums of these stores, wherever each is filed. */
export async function searchAlbums(
  embedding: Parameters<typeof searchDocumentChunks>[0],
  { mountPointIds, ...options }: Omit<DocumentSearchOptions, 'pathPrefix'> & { mountPointIds: string[] },
  repos: Pick<ReturnType<typeof getRepositories>, 'docMountPoints'> = getRepositories(),
): Promise<Awaited<ReturnType<typeof searchDocumentChunks>>> {
  const hits = [...await searchDocumentChunks(embedding, { ...options, mountPointIds, pathPrefix: `${PHOTOS_FOLDER}/` })];
  for (const mountPointId of mountPointIds) {
    const folder = await linkedAlbumFolder(await repos.docMountPoints.findById(mountPointId));
    if (folder === null) continue;
    hits.push(...await searchDocumentChunks(embedding, { ...options, mountPointIds: [mountPointId], pathPrefix: `${folder}/` }));
  }
  return hits;
}
