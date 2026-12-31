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
 * @module mount-index/link-caption
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import type { DocMountBlobWithLink } from '@/lib/database/repositories/doc-mount-blobs.repository';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import { findFileEntry } from './indexed-place';
import { isStoredSvgDocument } from './path-utils';
import { sameStorePath } from './store-path-fold';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';

const logger = createServiceLogger('MountIndex:LinkCaption');

type CaptionRepos = Pick<RepositoryContainer, 'docMountBlobs' | 'docMountFileLinks'>;

/** A link that may carry a caption. `blobId` is null for an SVG kept as a document. */
export interface CaptionTarget {
  linkId: string;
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
  if (blob) return { linkId: blob.linkId, blobId: blob.id };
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
  return { linkId: link.id, blobId: null };
}

/** {@link captionTargetAt} for a link already in hand. */
export async function captionTargetOf(
  link: Pick<DocMountFileLinkWithContent, 'id' | 'fileId' | 'relativePath' | 'fileType' | 'source'>,
  repos: Pick<CaptionRepos, 'docMountBlobs'>,
): Promise<CaptionTarget | null> {
  const blob = await repos.docMountBlobs.findByFileId(link.fileId);
  if (blob) return { linkId: link.id, blobId: blob.id };
  if (!isStoredSvgDocument(link)) return null;
  logger.debug('Caption target is an SVG kept as a document', { linkId: link.id });
  return { linkId: link.id, blobId: null };
}

/**
 * Set (or, with `''`, clear) the caption of a link {@link captionTargetAt} or
 * {@link captionTargetOf} found. Answers the blob as it now is; null for an SVG kept as a document,
 * which has no blob to show.
 *
 * @throws when the caption was not stored: the write failed, or the link has
 * gone or holds another file by now, for which the repositories answer null.
 */
export async function writeCaption(
  target: CaptionTarget,
  description: string,
  repos: CaptionRepos,
): Promise<DocMountBlobWithLink | null> {
  let blob: DocMountBlobWithLink | null = null;
  if (target.blobId) {
    blob = await repos.docMountBlobs.updateDescription(target.blobId, description, target.linkId);
    if (!blob) throw captionNotSaved(target);
  } else {
    const link = await repos.docMountFileLinks.update(target.linkId, {
      description,
      descriptionUpdatedAt: new Date().toISOString(),
    });
    if (!link) throw captionNotSaved(target);
  }
  logger.debug('Wrote a caption', { linkId: target.linkId, blobId: target.blobId, length: description.length });
  return blob;
}

function captionNotSaved(target: CaptionTarget): Error {
  logger.warn('A caption was not saved', { linkId: target.linkId, blobId: target.blobId });
  return new Error(`The description could not be saved on link ${target.linkId}`);
}
