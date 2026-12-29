/**
 * Blobs in document stores, written for the storage bridges.
 *
 * Every upload, generated image and avatar since the store cutover is a blob
 * in a database-backed document store, recorded by its link
 * (`doc_mount_file_links`) and the link's meta. This module is the one place
 * that writes such a blob for the storage bridges. Reading and deleting go by
 * link id (`lib/files/stored-file-ref.ts`, `deleteStoredFile`), never by key.
 *
 * The bridges beside it (project, uploads, Lantern, character vault, wardrobe)
 * differ in how they find their store and how they name the path. What they do
 * with the bytes once they have both is {@link writeStoreBlob}.
 *
 * Parent process only, like `storeMountFile` beneath it; a bridge reachable
 * from the job child bounces to the host before calling in.
 *
 * @module file-storage/store-blob
 */

import type { DocumentPolicy } from '@/lib/doc-edit/document-policy';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { getBuiltInStoreIdOrThrow, type BuiltInStorePointerKey } from '@/lib/instance-settings';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { storeMountFile, type PendingLinkChanges, type StoreFileInput } from '@/lib/mount-index/store-file';
import { convertWrittenSvgBlobs } from '@/lib/mount-index/svg-blob-conversion';
import { isSvgFilePath } from '@/lib/mount-index/text-file-types';
import { buildMountBlobStorageKey } from './mount-blob-key';
import { getErrorMessage } from '@/lib/error-utils';
import type { LinkMetaWrite } from '@/lib/schemas/mount-index.types';
import { writeLinkMeta } from './link-meta-write';

const LOG_CONTEXT = 'file-storage.store-blob';

// ============================================================================
// Write
// ============================================================================

/**
 * A blob as stored: where it is, and what the bytes on record are.
 *
 * For an SVG that `svgAsDocument` made a document, `storageKey` and `blobId`
 * describe the write only: the blob they name is gone. The rest still holds,
 * and `linkId` is the stored file's id either way.
 */
export interface StoredBlob {
  /** `mount-blob:<mountPointId>:<blobId>`, the blob's key. */
  storageKey: string;
  mountPointId: string;
  blobId: string;
  /** The `doc_mount_file_links` row this write created or re-pointed: the stored file's id. */
  linkId: string;
  /** The path actually written (after any transcode rename or ` (2)` bump). */
  relativePath: string;
  /** Of the stored bytes, which a transcode may have changed. */
  storedMimeType: string;
  sizeBytes: number;
  sha256: string;
}

export interface WriteStoreBlobInput extends LinkMetaWrite {
  mountPointId: string;
  /** The path wanted, before any transcode rename or collision bump. */
  relativePath: string;
  content: Buffer;
  contentType: string;
  /** Recorded on the link; defaults to the path's leaf. */
  originalFileName?: string;
  /**
   * The link's caption. Omitted means "no opinion": a new link gets none and
   * an overwritten one keeps what it had.
   */
  description?: string;
  /**
   * What to do when the path is taken: pick a free ` (2)`, ` (3)`… name, or
   * re-point the link that is there at the new bytes.
   */
  collision: 'unique-suffix' | 'overwrite';
  /**
   * Extract the file's text and index it, so `doc_read_file`, `doc_grep` and
   * search can read an uploaded `.md` / `.txt` / PDF / DOCX (bug 260). Off for
   * pictures, which have none.
   */
  indexText?: boolean;
  /**
   * Keep a plain `.svg` (UTF-8 XML of at most 1 MB) as a document, as every
   * other write into a store does, so it can be drawn, edited and searched
   * (#1014). Set by the two bridges that carry a person's uploads and an
   * import's files; the consoles' attachments, which do not come through here,
   * make the same conversion. Off for a picture Quilltap files for itself (a background,
   * an avatar, a wardrobe picture), and for `doc_write_blob`, which refuses to
   * overwrite a document and whose reader finds only blobs.
   */
  svgAsDocument?: boolean;
  /**
   * Write even though the store is disabled; a conversion in flight still
   * refuses (`guardStoreWrite`, #424). Quilltap's own writers set it (a
   * generated image, an avatar, a restored or imported upload), because they
   * have always written whatever the store's `enabled` flag says. A bridge
   * that carries an operator's or a character's write into a store they chose
   * (the project upload, `doc_write_blob`) leaves it off.
   */
  allowDisabledStore?: boolean;
  /** What closed an imported file where it came from (`StoreFileInput.closedAs`); its link is made closed. */
  closedAs?: DocumentPolicy;
  /** The running turn's own moves and deletes that have not landed (`StoreFileInput.pendingInTurn`). */
  pendingInTurn?: PendingLinkChanges | null;
  /** The stored file these bytes replace (`StoreFileInput.onto`); `collision` is not read then. */
  onto?: StoreFileInput['onto'];
}

/**
 * Store bytes as a blob in a database-backed store. Images are transcoded to
 * WebP by the pipeline beneath; the result describes the bytes as stored.
 * The input's `meta` and `subjects` are written beside the new link as soon
 * as the store has it (`writeLinkMeta`).
 */
export async function writeStoreBlob(input: WriteStoreBlobInput): Promise<StoredBlob> {
  const indexText = input.indexText ?? false;
  const stored = await storeMountFile({
    mountPointId: input.mountPointId,
    relativePath: input.relativePath,
    data: input.content,
    originalMimeType: input.contentType,
    originalFileName: input.originalFileName,
    description: input.description,
    collisionStrategy: input.collision,
    // Stays a blob even when it is text: the bridges' callers read it back as
    // bytes, never as a document. An SVG is converted below instead, once its
    // link and what is recorded beside it are there.
    treatNativeTextAsDocument: false,
    transcodeImages: true,
    extractText: indexText,
    enqueueEmbedding: indexText,
    assetStorage: 'database',
    allowDisabledStore: input.allowDisabledStore === true,
    ...(input.closedAs ? { closedAs: input.closedAs } : {}),
    ...(input.pendingInTurn ? { pendingInTurn: input.pendingInTurn } : {}),
    ...(input.onto ? { onto: input.onto } : {}),
  });
  if (!stored.blobId || !stored.linkId) {
    throw new Error(`Blob write to ${stored.relativePath} produced no blob link`);
  }
  // The link's meta and subjects, written with it, here in the parent
  // (refactor 4.17 Phase 7).
  await writeLinkMeta(stored.linkId, input);
  if (input.svgAsDocument && isSvgFilePath(stored.relativePath)) {
    // Awaited, so that it is settled before a caller has the picture described.
    // It never throws: an SVG that cannot be a document stays a picture.
    const { converted, failed } = await convertWrittenSvgBlobs([stored.linkId]);
    logger.debug('Asked for a stored SVG to be kept as a document', {
      context: LOG_CONTEXT,
      linkId: stored.linkId,
      converted: converted > 0,
      failed: failed > 0,
    });
  }

  logger.debug('Stored a blob in a document store', {
    context: LOG_CONTEXT,
    mountPointId: stored.mountPointId,
    relativePath: stored.relativePath,
    blobId: stored.blobId,
    sizeBytes: stored.sizeBytes,
    storedMimeType: stored.storedMimeType,
  });

  return {
    storageKey: buildMountBlobStorageKey(stored.mountPointId, stored.blobId),
    mountPointId: stored.mountPointId,
    blobId: stored.blobId,
    linkId: stored.linkId,
    relativePath: stored.relativePath,
    storedMimeType: stored.storedMimeType,
    sizeBytes: stored.sizeBytes,
    sha256: stored.sha256,
  };
}

/**
 * Resolve one of the instance-wide database-backed stores (Quilltap Uploads,
 * Lantern Backgrounds) from the setting that names it. Null when the setting
 * is unset, the store is gone, or it is not database-backed.
 */
export async function resolveInstanceStore(
  getMountPointId: () => Promise<string | null | undefined>,
  label: string,
): Promise<{ mountPointId: string } | null> {
  try {
    const id = await getMountPointId();
    if (!id) return null;
    const mp = await getRepositories().docMountPoints.findById(id);
    if (!mp) return null;
    if (mp.mountType !== 'database') return null;
    return { mountPointId: mp.id };
  } catch (error) {
    logger.warn(`Failed to resolve ${label} store`, {
      context: LOG_CONTEXT,
      error: getErrorMessage(error),
    });
    return null;
  }
}

/**
 * {@link resolveInstanceStore} for a writer: the store the setting names, or an
 * error that says what is in the way. A store in a folder (an earlier version
 * could move one there) is a `FileOpError('CONFLICT')`, which a route answers
 * with its own words: the person can bring the store back.
 *
 * @throws when there is no such store, when it is in a folder, and when the
 *   setting or the store could not be read
 */
export async function requireInstanceStore(
  pointer: BuiltInStorePointerKey,
  label: string,
): Promise<{ mountPointId: string }> {
  const id = await getBuiltInStoreIdOrThrow(pointer);
  const store = id ? await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(id)) : null;
  if (!store) throw new Error(`${label} mount has not been provisioned`);
  if (store.mountType !== 'database') {
    logger.warn('A built-in store is in a folder and cannot take a file', {
      context: LOG_CONTEXT,
      pointer,
      mountPointId: store.id,
      mountType: store.mountType,
    });
    throw new FileOpError(
      `The document store "${store.name}" is in a folder, and Quilltap can use it only in the database. ` +
        'Click Convert on its card in the Scriptorium to bring it back, then try again.',
      'CONFLICT',
    );
  }
  logger.debug('Found a built-in store to write to', { context: LOG_CONTEXT, pointer, mountPointId: store.id });
  return { mountPointId: store.id };
}
