/**
 * What an album will hold of a picture, known before the picture is saved.
 *
 * `linkBlobContent` converts a bitmap as it stores it, so the bytes a save is
 * handed are often not the bytes the album ends up with: they have another
 * hash and another extension. "Is it here already?" and "is this name free?"
 * are questions about the stored picture. The three album saves (a character's
 * album, the user's gallery, any store's `photos/`) ask them through here.
 *
 * Nothing is converted here. The blob normalization module says what the store
 * would keep (`transcodeBlobForStore`), and `linkBlobContent` takes that
 * answer as it is.
 *
 * @module photos/album-picture
 */

import { logger } from '@/lib/logger';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { transcodeBlobForStore } from '@/lib/mount-index/normalize-blob-image';
import { normaliseBlobRelativePath } from '@/lib/mount-index/blob-transcode';
import { reserveNewUploadPath } from '@/lib/mount-index/store-file';
import { guardStoreWriteById, type StoreWriteGuardContext } from '@/lib/mount-index/store-write-guard';
import { writeAtFreePath } from '@/lib/mount-index/unique-path-reservation';
import type { PathTaken } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import type { getRepositories } from '@/lib/database/repositories';
import { readPhotoLinkSummaryBySha256, type PhotoLinker } from './photo-link-summary';
import { buildPhotosRelativePath, PHOTOS_FOLDER } from './photos-paths';

export interface AlbumPicture {
  /** The bytes the store will keep, their type and their hash. */
  data: Buffer;
  storedMimeType: string;
  sha256: string;
  /**
   * Every hash the album may already hold this picture under: the stored
   * form's first, then that of the bytes as given (a copy filed unconverted,
   * by a sync or a restore).
   */
  knownHashes: string[];
}

/** What the store at `mountPointId` will keep of `data`. */
export async function albumPictureFor(mountPointId: string, data: Buffer, mimeType: string): Promise<AlbumPicture> {
  const stored = await transcodeBlobForStore({ mountPointId, relativePath: PHOTOS_FOLDER, data, mimeType });
  const givenSha256 = sha256OfBuffer(data);
  logger.debug('Album save: what the store will keep of the picture', {
    context: 'photos.album-picture',
    mountPointId,
    mimeType,
    storedMimeType: stored.storedMimeType,
    converted: stored.sha256 !== givenSha256,
  });
  return {
    data: stored.data,
    storedMimeType: stored.storedMimeType,
    sha256: stored.sha256,
    knownHashes: Array.from(new Set([stored.sha256, givenSha256])),
  };
}

const oneSaveAtATime = createKeyedLock('photos.album-picture.saves');

/**
 * One save at a time per store, from the "already here?" check through the
 * link write, so two simultaneous saves of one picture cannot both find the
 * album without it. Not re-entrant: nothing inside may start another album
 * save into the same store.
 *
 * An album save links its picture itself, beneath the store doors that ask the
 * writers' guard, so the guard is asked here (#424): once before the save waits
 * its turn, and again when its turn comes, since a conversion may have begun or
 * the store been switched off meanwhile. `save` has written nothing by then.
 *
 * `allowDisabled` is for the two albums that are Quilltap's own records, in
 * stores whose other writers pass it too: My Photos (Quilltap Uploads) and the
 * album of a character's vault. They take a picture while their store is
 * switched off. A save whose store comes from a request, or from a character's
 * tool, never passes it.
 *
 * @throws FileOpError `CONFLICT` when the store takes no write right now, and
 *   `MOUNT_NOT_FOUND` when it is not there
 */
export async function runAlbumSave<T>(
  mountPointId: string,
  ctx: Pick<StoreWriteGuardContext, 'door' | 'allowDisabled'>,
  save: () => Promise<T>,
): Promise<T> {
  await guardStoreWriteById(mountPointId, 'write', ctx);
  return oneSaveAtATime(mountPointId, async () => {
    await guardStoreWriteById(mountPointId, 'write', ctx);
    logger.debug('Album save: the store takes the picture', { context: 'photos.album-picture', mountPointId, door: ctx.door });
    return save();
  });
}

/**
 * Run `write` with a free path in the store's `photos/` folder, under the
 * extension the stored picture has. The path is claimed until `write` settles,
 * so no other save or upload can pick it before the link exists. Where `photos`
 * is a symbolic link the path is in the folder it leads to (#1145): `write` files
 * the picture, and its folder row, at the path it is given.
 *
 * `write` is create-only (`createOnly` on `linkBlobContent`): a claim says
 * nothing to a writer that names its own path, so a file can still arrive there.
 * It is then left as it is, and `write` is run again with the next free name.
 */
export async function withAlbumPath<T extends object>(
  mountPointId: string,
  filename: string,
  picture: AlbumPicture,
  write: (relativePath: string) => Promise<T | PathTaken>
): Promise<T> {
  const wanted = normaliseBlobRelativePath(buildPhotosRelativePath(filename), picture.storedMimeType);
  return writeAtFreePath(() => reserveNewUploadPath(mountPointId, wanted), write);
}

/**
 * The link by which a store's album holds one of these hashes, or null: "does
 * this album hold the picture already?", for a picture an album may hold under
 * more than one hash (`AlbumPicture.knownHashes`). Only that store is asked
 * about, so another one that is damaged or away does not refuse the save.
 *
 * @throws when it could not be read: "no" would file a second copy
 */
export async function findPhotoLinkerByHashes(
  hashes: readonly string[],
  mountPointId: string,
  repos: ReturnType<typeof getRepositories>
): Promise<PhotoLinker | null> {
  for (const sha256 of hashes) {
    const { linkers } = await readPhotoLinkSummaryBySha256(sha256, repos, { onlyIn: mountPointId });
    const found = linkers.find((linker) => linker.isPhotoAlbum);
    if (found) return found;
  }
  logger.debug('Album save: the album does not hold the picture yet', { context: 'photos.album-picture', mountPointId });
  return null;
}
