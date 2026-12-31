/**
 * The caption of a file in a store: the link's `description`.
 *
 * A caption belongs to a location, not to the bytes, so it is a field of the
 * link whatever the link holds. Which files may carry one is `carriesCaption`
 * (`text-file-types.ts`): everything kept whole as a blob, and a standalone
 * `.svg`, which is a picture whether the store keeps it as a blob or as a
 * document (#768). Any other text document is its own description.
 *
 * Both caption `PATCH` routes, the document-store sync and the file imports
 * find the link here and write here, so none of them has to know which of the two an SVG is.
 *
 * A picture kept in an album says its caption a second time, in its album record,
 * which the galleries, the photo tools and the search read. {@link writeCaption}
 * changes both.
 *
 * @module mount-index/link-caption
 */

import { guardLinkStore } from '@/lib/files/link-store-guard';
import { createServiceLogger } from '@/lib/logging/create-logger';
import type { DocMountBlobWithLink } from '@/lib/database/repositories/doc-mount-blobs.repository';
import type { RewriteAlbumRecord } from '@/lib/database/repositories/link-caption-write';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import { rechunkPictureText } from '@/lib/photos/chunk-extracted-text';
import { withCaption } from '@/lib/photos/keep-image-markdown';
import { afterChange } from './after-change';
import { emitDocumentWritten } from './db-store-events';
import { enqueueEmbeddingJobsForMountPoint } from './embedding-scheduler';
import { findFileEntry } from './indexed-place';
import { isExtractableBlobPath, isStoredSvgDocument } from './path-utils';
import { sameStorePath } from './store-path-fold';
import { isJobChild } from '@/lib/process/runtime';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';

const logger = createServiceLogger('MountIndex:LinkCaption');

type CaptionRepos = Pick<RepositoryContainer, 'docMountBlobs' | 'docMountFileLinks'>;

/**
 * A link that may carry a caption, and the content (`doc_mount_files.id`) it held
 * when it was found: a file can be replaced under its id. `blobId` is null for an
 * SVG kept as a document.
 */
export interface CaptionTarget {
  linkId: string;
  fileId: string;
  blobId: string | null;
}

/**
 * The link at a path, when the file there may carry a caption; else null. An
 * upload named through a linked folder has its link under its own path
 * (`findFileEntry`, #1147).
 */
export async function captionTargetAt(
  mountPointId: string,
  relativePath: string,
  repos: CaptionRepos & Pick<RepositoryContainer, 'docMountPoints'>,
): Promise<CaptionTarget | null> {
  const blob = await repos.docMountBlobs.findByMountPointAndPath(mountPointId, relativePath);
  if (blob) return { linkId: blob.linkId, fileId: blob.fileId, blobId: blob.id };
  const store = await withStrictRepositoryFailures(() => repos.docMountPoints.findById(mountPointId));
  const link = store ? await findFileEntry(store, relativePath, repos) : null;
  if (!link) return null;
  logger.debug('No blob at the path as typed; asking the file entry found for it', {
    mountPointId, relativePath, indexedAt: link.relativePath, linkId: link.id,
  });
  return captionTargetOf(link, repos);
}

/**
 * The target {@link captionTargetAt} found, once its file has moved to `relativePath`.
 * An upload whose folder has a file with the same bytes becomes that file's entry
 * when the file is indexed at its new name. It is a blob no more, and the link keeps
 * the caption it has, so the new one goes on the link too.
 */
export async function captionTargetAfterMove(
  before: CaptionTarget,
  mountPointId: string,
  relativePath: string,
  repos: CaptionRepos & Pick<RepositoryContainer, 'docMountPoints'>,
): Promise<CaptionTarget | null> {
  const target = await captionTargetAt(mountPointId, relativePath, repos);
  if (target) return target;
  const link = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByIdWithContent(before.linkId));
  if (link?.mountPointId !== mountPointId || !sameStorePath(link.relativePath, relativePath)) return null;
  logger.debug('The file that carries a caption is one on disk since it moved', { mountPointId, relativePath, linkId: link.id });
  return { linkId: link.id, fileId: link.fileId, blobId: null };
}

/** {@link captionTargetAt} for a link already in hand. */
export async function captionTargetOf(
  link: Pick<DocMountFileLinkWithContent, 'id' | 'fileId' | 'relativePath' | 'fileType' | 'source'>,
  repos: Pick<CaptionRepos, 'docMountBlobs'>,
): Promise<CaptionTarget | null> {
  const blob = await repos.docMountBlobs.findByFileId(link.fileId);
  if (blob) return { linkId: link.id, fileId: link.fileId, blobId: blob.id };
  if (!isStoredSvgDocument(link)) return null;
  logger.debug('Caption target is an SVG kept as a document', { linkId: link.id });
  return { linkId: link.id, fileId: link.fileId, blobId: null };
}

/**
 * Set (or, with `''`, clear) the caption of a link {@link captionTargetAt} or
 * {@link captionTargetOf} found, on the link and in its album record when it has
 * one, in one transaction. Then the store is announced and the record's search
 * text made again; a failure there is logged, and the caption stands.
 *
 * Answers the blob as it now is; null for an SVG kept as a document, which has
 * no blob to show. The store's writers' guard is asked here (`guardLinkStore`).
 *
 * Parent only: a job's writes are buffered, and the change of the record cannot
 * be sent with one.
 *
 * @throws StoreShutError when the store takes no write
 * @throws when the caption was not stored: the write failed, or the link has
 * gone or holds another file by now, for which the repositories answer null.
 */
export async function writeCaption(
  target: CaptionTarget,
  description: string,
  repos: RepositoryContainer,
): Promise<DocMountBlobWithLink | null> {
  if (isJobChild()) throw new Error('writeCaption runs in the parent; no job writes a caption through it');
  const { linkId, fileId, blobId } = target;
  await guardLinkStore(linkId, 'link-caption.writeCaption');
  let recordHasIt = false;
  const rewriteRecord: RewriteAlbumRecord = (before) => {
    // Text at such a path was read out of the file, whatever it says; it is no record.
    if (isExtractableBlobPath(before.relativePath)) return null;
    const record = withCaption(before.extractedText, description);
    recordHasIt = record !== null;
    if (!recordHasIt) logger.debug('The text of a picture has no caption sentence; it is left as it is', { linkId, length: before.extractedText.length });
    return record;
  };
  const blob = blobId ? await repos.docMountBlobs.updateDescription(blobId, description, linkId, rewriteRecord) : null;
  const written = blobId ? blob : await repos.docMountFileLinks.updateDescription(linkId, fileId, description, rewriteRecord);
  if (!written) throw captionNotSaved(target);
  logger.debug('Wrote a caption', { linkId, blobId, length: description.length, recordHasIt });

  const { mountPointId, relativePath } = written;
  if (recordHasIt) {
    await afterChange('make the search text of a captioned picture again', { linkId, mountPointId }, async () => {
      await rechunkPictureText({ id: linkId, mountPointId, relativePath }, repos, { force: true });
      await enqueueEmbeddingJobsForMountPoint(mountPointId);
    }, undefined);
  }
  emitDocumentWritten({ mountPointId, relativePath });
  return blob;
}

function captionNotSaved(target: CaptionTarget): Error {
  logger.warn('A caption was not saved', { linkId: target.linkId, blobId: target.blobId });
  return new Error(`The description could not be saved on link ${target.linkId}`);
}
