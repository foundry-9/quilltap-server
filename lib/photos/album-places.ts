/**
 * Where a store's album is filed.
 *
 * An album is the store's `photos/` folder. In a folder-backed store `photos`
 * can be a symbolic link, and the index files a picture where that folder really
 * is (#1135, #1145), so `isPhotosRelativePath` alone does not know it for an
 * album picture. A reader that may meet such a store asks here. A character's
 * album does not need to: its vault is always kept in the database.
 *
 * @module photos/album-places
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { getRepositories } from '@/lib/repositories/factory';
import { diskPathOf } from '@/lib/mount-index/indexed-place';
import { searchDocumentChunks } from '@/lib/mount-index/document-search';
import { isInsideStoreFolder, sameStorePath } from '@/lib/mount-index/store-path-fold';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { isPhotosRelativePath, PHOTOS_FOLDER } from './photos-paths';

type AlbumStore = Pick<DocMountPoint, 'id' | 'mountType' | 'basePath'>;

/**
 * The folder a store's `photos` link leads to, or null when `photos` is an
 * ordinary folder, is not there, or leads out of the store. A link to the
 * store's own folder is not one either: it would make the whole store an album.
 */
export async function linkedAlbumFolder(store: AlbumStore | null): Promise<string | null> {
  if (!store?.basePath || store.mountType === 'database') return null;
  try {
    const folder = await diskPathOf(store, PHOTOS_FOLDER);
    if (folder === '' || sameStorePath(folder, PHOTOS_FOLDER)) return null;
    logger.debug('A store\'s photos folder is a link', { context: 'photos.album-places', mountPointId: store.id, folder });
    return folder;
  } catch (error) {
    logger.debug('A store\'s photos folder leads nowhere in it', {
      context: 'photos.album-places', mountPointId: store.id, error: getErrorMessage(error),
    });
    return null;
  }
}

/** A test for the paths of one store: is the picture there in its album? */
export async function albumPathTester(store: AlbumStore | null): Promise<(relativePath: string) => boolean> {
  const linked = await linkedAlbumFolder(store);
  return (relativePath) => isPhotosRelativePath(relativePath) || (linked !== null && isInsideStoreFolder(relativePath, linked));
}

/** Whether a link is a picture in its store's album. */
export async function isInAlbum(
  link: { mountPointId: string; relativePath: string },
  repos: Pick<ReturnType<typeof getRepositories>, 'docMountPoints'> = getRepositories(),
): Promise<boolean> {
  if (isPhotosRelativePath(link.relativePath)) return true;
  return (await albumPathTester(await repos.docMountPoints.findById(link.mountPointId)))(link.relativePath);
}

/** `searchDocumentChunks` over the albums of these stores, wherever each is filed. */
export async function searchAlbums(
  embedding: Parameters<typeof searchDocumentChunks>[0],
  { mountPointIds, ...options }: Omit<NonNullable<Parameters<typeof searchDocumentChunks>[1]>, 'mountPointIds' | 'pathPrefix'> & { mountPointIds: string[] },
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
