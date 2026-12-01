/**
 * Blobs in document stores, addressed by a `mount-blob:` storage key.
 *
 * Every upload, generated image and avatar since the store cutover is a blob
 * in a database-backed document store, and the `files` row that describes it
 * holds `mount-blob:<mountPointId>:<blobId>` as its storageKey. This module is
 * the one place that writes such a blob for the storage bridges, and the one
 * place that reads, checks and deletes by key.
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

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { isPhotosRelativePath } from '@/lib/photos/photos-paths';
import { buildMountBlobStorageKey, parseMountBlobStorageKey } from './mount-blob-key';

const LOG_CONTEXT = 'file-storage.store-blob';

// ============================================================================
// Write
// ============================================================================

/** A blob as stored: where it is, and what the bytes on record are. */
export interface StoredBlob {
  /** `mount-blob:<mountPointId>:<blobId>` — what a `files` row records. */
  storageKey: string;
  mountPointId: string;
  blobId: string;
  /** The `doc_mount_file_links` row this write created or re-pointed. */
  linkId: string;
  /** The path actually written (after any transcode rename or ` (2)` bump). */
  relativePath: string;
  /** Of the stored bytes, which a transcode may have changed. */
  storedMimeType: string;
  sizeBytes: number;
  sha256: string;
}

export interface WriteStoreBlobInput {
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
}

/**
 * Store bytes as a blob in a database-backed store. Images are transcoded to
 * WebP by the pipeline beneath; the result describes the bytes as stored.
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
    // Stays a blob even when it is text, so a `files` row can address it by
    // `mount-blob:` key.
    treatNativeTextAsDocument: false,
    transcodeImages: true,
    extractText: indexText,
    enqueueEmbedding: indexText,
    assetStorage: 'database',
  });
  if (!stored.blobId || !stored.linkId) {
    throw new Error(`Blob write to ${stored.relativePath} produced no blob link`);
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
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

// ============================================================================
// Read / exists / delete by storage key
// ============================================================================

/**
 * Read the bytes for a mount-blob storageKey. Returns null if the key is
 * malformed or the blob no longer exists.
 */
export async function readMountBlob(storageKey: string): Promise<Buffer | null> {
  const parsed = parseMountBlobStorageKey(storageKey);
  if (!parsed) return null;
  return getRepositories().docMountBlobs.readData(parsed.blobId);
}

/**
 * True when the blob for a mount-blob storageKey exists.
 */
export async function mountBlobExists(storageKey: string): Promise<boolean> {
  const parsed = parseMountBlobStorageKey(storageKey);
  if (!parsed) return false;
  const metadata = await getRepositories().docMountBlobs.findById(parsed.blobId);
  return !!metadata;
}

/**
 * Delete what a `files` row with this mount-blob storageKey owns in its store.
 *
 * The key names a blob, and a blob is content: the store keeps one copy of
 * identical bytes however many places hold them. So the key alone does not
 * say which link is this row's, and three kinds of other holder must survive
 * the row's deletion:
 *
 *   - **another store.** The same bytes linked into a different store (a chat
 *     image saved to a project, a file moved by the operator) are that store's.
 *     Only links in the store the key names are considered.
 *   - **a photo album.** A picture the operator kept is a second link under
 *     `photos/` in the same vault as the roll it was kept from.
 *   - **another `files` row.** The same bytes uploaded twice into one store
 *     dedupe onto one blob, so two rows carry one key. While another row still
 *     uses it, nothing is removed; the last row to go takes the links.
 *
 * A link's content is collected with it only when it was the last link
 * (`deleteWithGC`). No-op when the key is malformed or the blob is gone.
 *
 * @param ownerFileId the `files` row being deleted, so it is not counted as
 *                    "another row" using the key
 */
export async function deleteMountBlob(storageKey: string, ownerFileId?: string): Promise<void> {
  const parsed = parseMountBlobStorageKey(storageKey);
  if (!parsed) return;
  const repos = getRepositories();

  const blob = await repos.docMountBlobs.findById(parsed.blobId);
  if (!blob) return;

  const otherRows = (await repos.files.findAllByStorageKey(storageKey)).filter(f => f.id !== ownerFileId);
  if (otherRows.length > 0) {
    logger.debug('Mount-blob left in place: another file row still uses its key', {
      context: LOG_CONTEXT,
      storageKey,
      otherRows: otherRows.length,
    });
    return;
  }

  const links = await repos.docMountFileLinks.findByFileId(blob.fileId);
  const own = links.filter(
    link => link.mountPointId === parsed.mountPointId && !isPhotosRelativePath(link.relativePath),
  );
  for (const link of own) {
    await repos.docMountFileLinks.deleteWithGC(link.id);
  }
  if (own.length > 0) {
    repos.docMountPoints.refreshStats(parsed.mountPointId).catch(() => { /* best-effort */ });
  }

  logger.debug('Deleted the links a mount-blob key owned', {
    context: LOG_CONTEXT,
    storageKey,
    linksDeleted: own.length,
    linksKept: links.length - own.length,
  });
}
