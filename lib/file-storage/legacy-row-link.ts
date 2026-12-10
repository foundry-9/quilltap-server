/**
 * Which document-store link holds a legacy `files` row's bytes.
 *
 * A row written before `files.mountLinkId` existed (or whose recorded link is
 * gone) names its bytes only by `mount-blob:` key, which is content: every
 * link in any store holding the same bytes shares it. Two doors need to pick
 * the row's own link from those — the delete (`deleteMountBlob`,
 * `store-blob.ts`, which refuses to guess where two rows contend) and the
 * read (`resolveStoredFile`, `lib/files/stored-file-ref.ts`, which may guess:
 * every candidate holds the same bytes). Both judge by {@link likelyLinkOf};
 * this module is the one copy, kept free of the store write pipeline so the
 * resolver loads light.
 *
 * @module file-storage/legacy-row-link
 */

import { logger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { FileEntry } from '@/lib/schemas/file.types';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import { isPhotosRelativePath } from '@/lib/photos/photos-paths';
import { parseMountBlobStorageKey } from './mount-blob-key';

const LOG_CONTEXT = 'file-storage.legacy-row-link';

/** The `files` row a mount-blob delete is for: who it is, and which link is its own. */
export type MountBlobOwner = Pick<FileEntry, 'id'> &
  Partial<Pick<FileEntry, 'mountLinkId' | 'originalFilename' | 'createdAt'>>;

/** The slice of a link the delete judges by. */
export type CandidateLink = Pick<DocMountFileLinkWithContent, 'id' | 'mountPointId' | 'relativePath' | 'fileName' | 'originalFileName' | 'createdAt'>;

/**
 * The link a row written before `files.mountLinkId` most likely made: one
 * whose name is the row's file name if any is, and of those the one created
 * nearest the row (a write makes its link and its row together; a copy made
 * later is further off). Null when there are no candidates.
 */
export function likelyLinkOf<L extends CandidateLink>(row: MountBlobOwner, candidates: L[]): L | null {
  if (candidates.length === 0) return null;
  const named = row.originalFilename
    ? candidates.filter(l => l.originalFileName === row.originalFilename || l.fileName === row.originalFilename)
    : [];
  const pool = named.length > 0 ? named : candidates;
  const rowTime = row.createdAt ? Date.parse(row.createdAt) : NaN;
  const distance = (l: CandidateLink): number => {
    const linkTime = l.createdAt ? Date.parse(l.createdAt) : NaN;
    return Number.isNaN(rowTime) || Number.isNaN(linkTime) ? 0 : Math.abs(linkTime - rowTime);
  };
  return [...pool].sort((a, b) =>
    distance(a) - distance(b)
    || (a.createdAt ?? '').localeCompare(b.createdAt ?? '')
    || a.id.localeCompare(b.id),
  )[0];
}

/** A `files` row whose link a read wants: its key, its recorded link, and what {@link likelyLinkOf} judges by. */
export type LegacyFileRowRef = MountBlobOwner & Pick<FileEntry, 'storageKey'>;

/**
 * The link that holds a `mount-blob:` row's bytes, for a reader given the
 * row's id (`resolveStoredFile`'s `legacy-row` step). The row's recorded link
 * (`mountLinkId`) when it still exists and still holds the key's content;
 * otherwise the key's store's links to that content, judged by file name and
 * nearest creation time ({@link likelyLinkOf}), a `photos/` link only when the
 * store holds no other. Null when the key is not a `mount-blob:` key, or no
 * link anywhere holds the bytes.
 *
 * A read only: every candidate holds the same bytes, so a guess here can
 * never serve the wrong picture, and nothing is recorded (#401). Deleting
 * stays with {@link deleteMountBlob}, which refuses to guess where two rows
 * contend.
 */
export async function findLinkForLegacyFileRow(
  row: LegacyFileRowRef,
  repos: Pick<RepositoryContainer, 'docMountBlobs' | 'docMountFileLinks'>,
): Promise<DocMountFileLinkWithContent | null> {
  const parsed = parseMountBlobStorageKey(row.storageKey ?? '');
  if (!parsed) {
    logger.debug('Legacy file row has no mount-blob key; no link holds it', {
      context: LOG_CONTEXT,
      fileId: row.id,
    });
    return null;
  }
  const blob = await repos.docMountBlobs.findById(parsed.blobId);
  if (!blob) {
    logger.debug('Legacy file row\'s blob is gone; no link holds it', {
      context: LOG_CONTEXT,
      fileId: row.id,
      storageKey: row.storageKey,
    });
    return null;
  }
  const links = await repos.docMountFileLinks.findByFileId(blob.fileId);

  if (row.mountLinkId) {
    const own = links.find(link => link.id === row.mountLinkId);
    if (own) {
      logger.debug('Legacy file row resolved to its recorded link', {
        context: LOG_CONTEXT,
        fileId: row.id,
        linkId: own.id,
      });
      return own;
    }
  }

  const inStore = links.filter(link => link.mountPointId === parsed.mountPointId);
  const outsidePhotos = inStore.filter(link => !isPhotosRelativePath(link.relativePath));
  const target = likelyLinkOf(row, outsidePhotos.length > 0 ? outsidePhotos : inStore);
  logger.debug('Legacy file row resolved by store, content, name and time', {
    context: LOG_CONTEXT,
    fileId: row.id,
    linkId: target?.id ?? null,
    candidates: inStore.length,
    photosOnly: outsidePhotos.length === 0 && inStore.length > 0,
  });
  return target;
}
