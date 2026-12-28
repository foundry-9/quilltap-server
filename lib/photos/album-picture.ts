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
import { writeAtFreePath } from '@/lib/mount-index/unique-path-reservation';
import type { PathTaken } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import type { getRepositories } from '@/lib/database/repositories';
import { getPhotoLinkSummaryBySha256, type PhotoLinker } from './photo-link-summary';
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

/**
 * One save at a time per store, from the "already here?" check through the
 * link write, so two simultaneous saves of one picture cannot both find the
 * album without it. Not re-entrant: nothing inside may start another album
 * save into the same store.
 */
export const runAlbumSave = createKeyedLock('photos.album-picture.saves');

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
 * The first link to any of these hashes that `matches`, or null: "does this
 * album hold the picture already?", for a picture an album may hold under
 * more than one hash (`AlbumPicture.knownHashes`).
 */
export async function findPhotoLinkerByHashes(
  hashes: readonly string[],
  matches: (linker: PhotoLinker) => boolean,
  repos: ReturnType<typeof getRepositories>
): Promise<PhotoLinker | null> {
  for (const sha256 of hashes) {
    const found = (await getPhotoLinkSummaryBySha256(sha256, repos)).linkers.find(matches);
    if (found) return found;
  }
  return null;
}
