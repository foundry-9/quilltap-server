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
import { likelyLinkOf, type CandidateLink, type MountBlobOwner } from './legacy-row-link';
import { getErrorMessage } from '@/lib/error-utils';
import type { LinkMetaWrite } from '@/lib/schemas/mount-index.types';
import { writeLinkMeta } from './link-meta-write';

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
  /**
   * The `doc_mount_file_links` row this write created or re-pointed — what a
   * `files` row records as `mountLinkId`, so its delete takes this path only.
   */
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
   * Write even though the store is disabled; a conversion in flight still
   * refuses (`guardStoreWrite`, #424). Quilltap's own writers set it (a
   * generated image, an avatar, a restored or imported upload), because they
   * have always written whatever the store's `enabled` flag says. A bridge
   * that carries an operator's or a character's write into a store they chose
   * (the project upload, `doc_write_blob`) leaves it off.
   */
  allowDisabledStore?: boolean;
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
    // Stays a blob even when it is text, so a `files` row can address it by
    // `mount-blob:` key.
    treatNativeTextAsDocument: false,
    transcodeImages: true,
    extractText: indexText,
    enqueueEmbedding: indexText,
    assetStorage: 'database',
    allowDisabledStore: input.allowDisabledStore === true,
  });
  if (!stored.blobId || !stored.linkId) {
    throw new Error(`Blob write to ${stored.relativePath} produced no blob link`);
  }
  // The link's meta and subjects, written with it, here in the parent
  // (refactor 4.17 Phase 7).
  await writeLinkMeta(stored.linkId, input);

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

/** The `files` row a mount-blob delete is for: who it is, and which link is its own. */
export type { MountBlobOwner };

/**
 * The link the 4.17 reference rewrite matched a row (with no `mountLinkId`)
 * to, from the alias table (`doc_mount_link_aliases`): `undefined` when the
 * row has no alias that names one of the key's links (the caller guesses as
 * before), `null` when it does but that link may not be taken (in
 * `photos/`, outside the key's store, recorded by another row, or the alias
 * of another row of this key too: shared between rows, so not plainly this
 * one's), else the link.
 */
async function aliasedLinkOf(
  owner: MountBlobOwner,
  otherRows: ReadonlyArray<Pick<MountBlobOwner, 'id' | 'mountLinkId'>>,
  links: ReadonlyArray<CandidateLink>,
  candidates: ReadonlyArray<CandidateLink>,
): Promise<CandidateLink | null | undefined> {
  const aliases = getRepositories().docMountLinkAliases;
  const linkId = await aliases.findLinkIdByLegacyFileId(owner.id);
  if (!linkId || !links.some(link => link.id === linkId)) return undefined;
  const target = candidates.find(link => link.id === linkId) ?? null;
  let shared = false;
  for (const other of otherRows) {
    if (!other.mountLinkId && (await aliases.findLinkIdByLegacyFileId(other.id)) === linkId) {
      shared = true;
      break;
    }
  }
  logger.debug('Mount-blob row matched to its link through its alias', {
    context: LOG_CONTEXT,
    fileId: owner.id,
    linkId,
    takeable: !!target && !shared,
    shared,
  });
  return target && !shared ? target : null;
}

/**
 * Delete what a `files` row with this mount-blob storageKey owns in its store.
 *
 * The key names a blob, and a blob is content: the store keeps one copy of
 * identical bytes however many paths hold them. A row owns one path — the
 * link its write created, which it records as `mountLinkId` — and only that
 * link goes (#401). Every other holder of the same bytes survives: a copy
 * elsewhere in the store, a second upload of the same bytes, the same bytes
 * linked into another store, a picture kept in a photo album (`photos/`).
 *
 *   - **A row that names its link** deletes that link, provided it is still
 *     in the key's store, outside `photos/`, still holds the key's bytes, and
 *     no other row names it too. A link that is gone, or that a later write
 *     re-pointed at other bytes, is not the row's any more: nothing is taken.
 *   - **A row written before the column** (`mountLinkId` null) takes the link
 *     its file name and age point to ({@link likelyLinkOf}) among the key's
 *     links in the key's store that no other row names. When another such
 *     row would point to the same link, the delete cannot tell whose it is
 *     and leaves it: a stray link is visible and can be deleted, a file taken
 *     from its owner cannot be put back. A row the 4.17 rewrite aliased takes
 *     its alias's link instead of the guess (`aliasedLinkOf`).
 *
 * A link's content is collected with it only when it was the last link
 * (`deleteWithGC`). No-op when the key is malformed or the blob is gone.
 *
 * @param owner the `files` row being deleted
 */
export async function deleteMountBlob(storageKey: string, owner: MountBlobOwner): Promise<void> {
  const parsed = parseMountBlobStorageKey(storageKey);
  if (!parsed) return;
  const repos = getRepositories();

  const blob = await repos.docMountBlobs.findById(parsed.blobId);
  if (!blob) return;

  const otherRows = (await repos.files.findAllByStorageKey(storageKey)).filter(f => f.id !== owner.id);
  const links = await repos.docMountFileLinks.findByFileId(blob.fileId);
  const claimedByOthers = new Set(otherRows.map(f => f.mountLinkId).filter((id): id is string => !!id));
  const inKeyStore = (link: CandidateLink) =>
    link.mountPointId === parsed.mountPointId && !isPhotosRelativePath(link.relativePath);

  let target: CandidateLink | null = null;
  if (owner.mountLinkId) {
    const own = links.find(link => link.id === owner.mountLinkId) ?? null;
    if (!own || !inKeyStore(own)) {
      logger.debug('Mount-blob row\'s own link is gone or no longer holds its bytes; nothing taken', {
        context: LOG_CONTEXT,
        storageKey,
        fileId: owner.id,
        mountLinkId: owner.mountLinkId,
      });
      return;
    }
    if (claimedByOthers.has(own.id)) {
      logger.debug('Mount-blob link left in place: another file row names it too', {
        context: LOG_CONTEXT,
        storageKey,
        fileId: owner.id,
        mountLinkId: own.id,
      });
      return;
    }
    target = own;
  } else {
    const candidates = links.filter(link => inKeyStore(link) && !claimedByOthers.has(link.id));
    // The 4.17 reference rewrite matched this row to one link and recorded
    // it as an alias (one to one between twins). That match decides before
    // any guess; it is read only, and never written into `mountLinkId`.
    const aliased = await aliasedLinkOf(owner, otherRows, links, candidates);
    if (aliased !== undefined) {
      if (!aliased) return;
      target = aliased;
    } else {
      target = likelyLinkOf(owner, candidates);
      const contested = target
        ? otherRows.filter(f => !f.mountLinkId).some(f => likelyLinkOf(f, candidates)?.id === target!.id)
        : false;
      if (!target || contested) {
        logger.debug('Mount-blob left in place: no link is plainly this older row\'s', {
          context: LOG_CONTEXT,
          storageKey,
          fileId: owner.id,
          candidates: candidates.length,
          contested,
        });
        return;
      }
    }
  }

  await repos.docMountFileLinks.deleteWithGC(target.id);
  repos.docMountPoints.refreshStats(parsed.mountPointId).catch(() => { /* best-effort */ });

  logger.debug('Deleted the link a mount-blob row owned', {
    context: LOG_CONTEXT,
    storageKey,
    fileId: owner.id,
    linkId: target.id,
    relativePath: target.relativePath,
    recorded: !!owner.mountLinkId,
    linksKept: links.length - 1,
  });
}
