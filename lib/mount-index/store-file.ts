/**
 * Canonical mount-point write/ingest pipeline.
 *
 * `storeMountFile()` is the single chokepoint every *fresh* file write funnels
 * through — the per-file REST item route (`PUT`), the blob upload route, and
 * the four file-storage bridges (project / user-uploads / Lantern / character
 * vault). It unifies what used to be duplicated four-plus times:
 *
 *   - native-text vs binary routing,
 *   - image transcode to WebP,
 *   - PDF/DOCX text extraction + chunk/embedding enqueue,
 *   - content-addressed dedup (by sha256) and folder-row ensure,
 *   - the caller's precondition (`expectedMtime`, create-only), for text and uploads,
 *   - the `emitDocumentWritten` store event.
 *
 * `file-ops` (the store browser's copy, move and write) hands its bytes here
 * too whenever the destination is database-backed, so a file that arrives by a
 * move is stored exactly as the same file uploaded would be. The one writer
 * that does not come through is the document-store sync, a mirror, which
 * keeps bytes exactly (`sync/apply-store.ts`). See `docs/developer/API.md`.
 *
 * Runs in the parent (DB-writer) process only: the REST routes are parent-side,
 * and the bridges bounce to the host before calling in here when invoked from a
 * background-job child. A defensive guard logs if that invariant is violated.
 *
 * @module mount-index/store-file
 */

import path from 'path';
import { promises as fs } from 'fs';
import { createHash } from 'crypto';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { publicErrorMessage } from '@/lib/public-error-text';
import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import type { MtimeConflict, PathTaken } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import type { DocMountFile, DocMountPoint } from '@/lib/schemas/mount-index.types';
import { FileOpError } from './file-op-error';
import type { DocumentPolicy } from '@/lib/doc-edit/document-policy';
import { flagsToClose } from './hard-link-names';
import { normaliseRelativePath, detectNativeText, mimeForExtension, detectBlobFileType, isExtractableBlobPath, textDocumentTypeOf } from './path-utils';
import { destExists, writeFsFileBytes, resolveFsAbsolute } from './file-ops';
import { resolveFsEntry, assertStoreFolderReachable } from './resolve-fs-absolute';
import { assertNoUploadAbove, findHeldUpload, findUploadHoldingPath, indexedEntryPathAt } from './indexed-place';
import { isPathHeld } from './move-file-on-disk';
import { sameStorePath } from './store-path-fold';
import { isSvgFilePath } from './text-file-types';
import { normaliseBlobRelativePath } from './blob-transcode';
import { transcodeBlobForStore } from './normalize-blob-image';
import { convertBufferToPlainText } from './converters';
import { ensureFolderPath } from './folder-paths';
import { emitDocumentWritten } from './db-store-events';
import { DatabaseStoreError, writeDatabaseDocument } from './database-store';
import { reindexSingleFile } from '@/lib/doc-edit/reindex-file';
import { enqueueEmbeddingJobsForMountPoint } from './embedding-scheduler';
import { reserveUniquePath, writeAtFreePath, type PathReservation } from './unique-path-reservation';
import { guardStoreWrite } from './store-write-guard';
import { isJobChild } from '@/lib/process/runtime';
import { getErrorMessage } from '@/lib/error-utils';
import { runDetached } from '@/lib/process/stoppable-runs';

const logger = createServiceLogger('MountIndex:StoreFile');

/**
 * Collision policy when the destination path is already occupied.
 *  - `error-if-exists`: throw `DEST_EXISTS` unless `force` (then overwrite).
 *  - `overwrite`: upsert in place; rely on `expectedMtime` for conflict detection.
 *  - `unique-suffix`: pick a free ` (2)`, ` (3)`… path (bridges/attachments).
 *
 * The first (without `force`) and the last never replace a file: the store is
 * asked again with the write, so one that arrived since the check is kept.
 */
export type CollisionStrategy = 'error-if-exists' | 'overwrite' | 'unique-suffix';

/**
 * Where binary bytes land.
 *  - `auto`: mount-type aware — filesystem/obsidian mounts write to disk,
 *    database mounts write to `doc_mount_blobs` (or `doc_mount_documents` for
 *    native text). This is the canonical behaviour for the REST item route.
 *  - `database`: always store in the mount-index DB even on filesystem mounts.
 *    Preserves the legacy `/blobs` upload behaviour (and keeps the persisted
 *    `<img src=".../blobs/<path>">` URLs resolvable for filesystem mounts).
 */
export type AssetStorageMode = 'auto' | 'database';

/**
 * What an autonomous room's turn has deleted or moved so far, none of which has
 * landed: the job child holds it back until the turn commits.
 */
export interface PendingLinkChanges {
  /** The links it deleted, and those it moved. Each is still at its old path. */
  leavingLinkIds: string[];
  /** Where in this store the files it moved are going. */
  arrivingPaths: string[];
}

export interface StoreFileInput {
  mountPointId: string;
  /** Caller-chosen virtual/relative path (e.g. `notes/intro.md`). */
  relativePath: string;
  /** Raw bytes — any transport encoding (base64 etc.) already decoded. */
  data: Buffer;
  originalMimeType?: string;
  originalFileName?: string;
  description?: string;
  /** Overwrite an existing destination (for `error-if-exists`). */
  force?: boolean;
  /**
   * The mtime (ms) the caller read the file at, for a write that may replace it:
   * a file that has changed since is a `CONFLICT`, whatever kind it is. A path
   * that holds nothing is written. Not read by a write that may not replace a
   * file in a database store, since any file there refuses that.
   */
  expectedMtime?: number;
  /** Transcode bitmap images to WebP (default true). */
  transcodeImages?: boolean;
  /** Extract text from PDF/DOCX and native-text blobs and enqueue chunks (default true). */
  extractText?: boolean;
  /** Enqueue embedding jobs after a text write (default true). */
  enqueueEmbedding?: boolean;
  /** Route native-text into `doc_mount_documents` (default true). Bridges set
   *  false so chat attachments etc. stay binary blobs with a storageKey. */
  treatNativeTextAsDocument?: boolean;
  collisionStrategy?: CollisionStrategy;
  assetStorage?: AssetStorageMode;
  /**
   * Write even though the store is disabled (a conversion in flight still
   * refuses). For Quilltap's own record-keeping only: generated images,
   * avatars, restored and imported uploads. Set by the bridge in code, never
   * from a request body or a tool's input; an operator's upload or a
   * character's `doc_write_blob` leaves it off and is refused (#424).
   */
  allowDisabledStore?: boolean;
  /**
   * What closed the file the bytes were copied or moved from. Under a name that
   * is not Markdown nothing else says so; the entry is made closed, before its
   * chunks are queued for embedding. It never opens a file.
   */
  closedAs?: DocumentPolicy;
  /**
   * For a write on behalf of a turn that has deletes or moves waiting: a blob is
   * not stored at a path one of them is leaving or going to.
   */
  pendingInTurn?: PendingLinkChanges;
}

export interface StoreFileResult {
  mountPointId: string;
  /** The path actually written (may differ from the input after transcode
   *  extension rewrite or a `unique-suffix` collision bump, and for an upload a
   *  folder-backed store keeps in the database when the path runs through a
   *  linked folder: it is filed where that folder really is). */
  relativePath: string;
  /**
   * How the store holds the file after the write. An `.svg` written over a
   * picture with an album record stays a `blob`, though its bytes could have
   * been a document (#1008).
   */
  kind: 'document' | 'blob' | 'filesystem';
  fileType: DocMountFile['fileType'];
  sha256: string;
  /**
   * True when the store re-encoded a picture, so `sha256` is not of the bytes
   * given. The path alone does not say so: a large lossless WebP is
   * re-compressed under the name it came with (#1097).
   */
  converted: boolean;
  sizeBytes: number;
  storedMimeType: string;
  /** The stored one (ms): sent back as `expectedMtime`, it matches until the next write. */
  mtime: number;
  /** Present for database mounts (document + blob paths). */
  fileId?: string;
  linkId?: string;
  /** Present when `kind` is `blob`; callers build their own storageKey from it. */
  blobId?: string;
}

function isFilesystemMount(mp: DocMountPoint): boolean {
  return mp.mountType === 'filesystem' || mp.mountType === 'obsidian';
}

/**
 * Derive a blob's plain text and record it on its link (`extractedText`,
 * `extractionStatus`, `conversionStatus`). The one place blob text extraction
 * lives: `storeMountFile` calls it on ingest and the startup backfill
 * (`lib/startup/backfill-upload-blob-text.ts`) on uploads that predate it.
 * Does not chunk or embed — callers run `reindexSingleFile` after. Never
 * throws; a failed conversion is recorded as `failed` and returns false.
 *
 * Returns true when usable text was stored.
 */
export async function extractBlobText(args: {
  blobId: string;
  linkId: string;
  relativePath: string;
  data: Buffer;
  mountPointId: string;
}): Promise<boolean> {
  const { blobId, linkId, relativePath, data, mountPointId } = args;
  if (!isExtractableBlobPath(relativePath)) return false;

  const repos = getRepositories();
  const blobType = detectBlobFileType(relativePath);
  try {
    const text = blobType === 'pdf' || blobType === 'docx'
      ? await convertBufferToPlainText(data, blobType)
      : data.toString('utf-8');
    if (text && text.trim().length > 0) {
      const sha = createHash('sha256').update(text, 'utf-8').digest('hex');
      await repos.docMountBlobs.updateExtractedText(blobId, {
        extractedText: text,
        extractedTextSha256: sha,
        extractionStatus: 'converted',
        extractionError: null,
      }, linkId);
      await repos.docMountFileLinks.update(linkId, {
        conversionStatus: 'converted',
        conversionError: null,
        plainTextLength: text.length,
        chunkCount: 0,
      });
      logger.debug('extractBlobText: stored extracted text', {
        mountPointId,
        relativePath,
        blobType,
        textLength: text.length,
      });
      return true;
    }
    await repos.docMountBlobs.updateExtractedText(blobId, {
      extractedText: null,
      extractedTextSha256: null,
      extractionStatus: 'failed',
      extractionError: 'Converter produced no text',
    }, linkId);
    await repos.docMountFileLinks.update(linkId, {
      conversionStatus: 'skipped',
      conversionError: 'Converter produced no text',
      plainTextLength: null,
      chunkCount: 0,
    });
    return false;
  } catch (err) {
    const msg = getErrorMessage(err);
    logger.warn('extractBlobText: text extraction failed', {
      mountPointId,
      relativePath,
      blobType,
      error: msg,
    });
    try {
      await repos.docMountBlobs.updateExtractedText(blobId, {
        extractedText: null,
        extractedTextSha256: null,
        extractionStatus: 'failed',
        extractionError: publicErrorMessage(err),
      }, linkId);
      await repos.docMountFileLinks.update(linkId, {
        conversionStatus: 'skipped',
        conversionError: publicErrorMessage(err),
        plainTextLength: null,
        chunkCount: 0,
      });
    } catch (recordErr) {
      logger.warn('extractBlobText: could not record the failure', {
        mountPointId,
        relativePath,
        error: getErrorMessage(recordErr),
      });
    }
    return false;
  }
}

/**
 * Where a folder-backed store files an upload whose bytes it keeps in the
 * database: where the path really is, as a file on disk is filed, never under a
 * linked folder (#1145). An upload that is already there to be written over, one
 * an earlier version filed under a link included, keeps the path it has.
 *
 * @throws FileOpError `CONFLICT` when the store's folder is not there, so that
 *   neither a link nor a file at the path could be seen
 */
async function settleUploadPath(mp: DocMountPoint, relativePath: string, strategy: CollisionStrategy): Promise<string> {
  const held = strategy === 'unique-suffix' ? null : await findHeldUpload(mp, relativePath);
  if (held) return held.relativePath;
  await assertStoreFolderReachable(mp, relativePath);
  const settled = await indexedEntryPathAt(mp, relativePath);
  if (settled !== relativePath) {
    logger.debug('storeMountFile: an upload through a linked folder is filed where the folder really is', {
      mountPointId: mp.id, relativePath, filedAt: settled,
    });
  }
  return settled;
}

/**
 * Whether something in a folder-backed store other than an upload has the path
 * of one: a file, a folder or a link on disk, or a folder that is only a row. An
 * upload there would be hidden from every read. So does another upload whose
 * accented name is this one in other letter case or Unicode form, since a file
 * that later takes either name would hide the other. A path below a file or below
 * another upload is refused, since no folder can be there (#1144).
 *
 * @throws FileOpError `INVALID_PATH`
 */
async function isHeldAgainstUpload(mp: DocMountPoint, relativePath: string): Promise<boolean> {
  if (await isPathHeld(await resolveFsEntry(mp, relativePath))) return true;
  await assertNoUploadAbove(mp, relativePath);
  const holder = await findUploadHoldingPath(mp, relativePath);
  if (holder && !sameStorePath(holder.relativePath, relativePath)) return true;
  return (await getRepositories().docMountFolders.findByMountPointAndPath(mp.id, relativePath)) !== null;
}

/**
 * {@link reserveUniquePath}, past the names that only the disk of a
 * folder-backed store shows are taken. The ones passed over stay claimed while
 * it looks, so that each try is offered the next.
 */
async function reserveUploadPath(mp: DocMountPoint, desired: string): Promise<PathReservation> {
  const passedOver: PathReservation[] = [];
  try {
    for (;;) {
      const reservation = await reserveUniquePath(mp.id, desired);
      try {
        if (!isFilesystemMount(mp) || !(await isHeldAgainstUpload(mp, reservation.relativePath))) return reservation;
      } catch (err) {
        reservation.release();
        throw err;
      }
      passedOver.push(reservation);
    }
  } finally {
    for (const reservation of passedOver) reservation.release();
  }
}

/**
 * A free path for a new file whose bytes the database is to keep, claimed until
 * it is linked: for a writer that calls `linkBlobContent` itself (the album
 * saves), create-only and through `writeAtFreePath`. In a folder-backed store
 * it is the place an upload to that path is filed at ({@link settleUploadPath}),
 * so the caller goes on with the reservation's path and not the one it asked for.
 */
export async function reserveNewUploadPath(mountPointId: string, desired: string): Promise<PathReservation> {
  const mp = await getRepositories().docMountPoints.findById(mountPointId);
  if (!mp || !isFilesystemMount(mp)) return reserveUniquePath(mountPointId, desired);
  return reserveUploadPath(mp, await settleUploadPath(mp, desired, 'unique-suffix'));
}

/**
 * Refuse a path the running turn's own delete or move still has to do with. The
 * link there would take the new bytes under its old id, and the delete or move,
 * which names that id, would then delete them or carry them off. The path is
 * the one the store will keep, a picture's `.webp` name included.
 *
 * @throws FileOpError `CONFLICT`
 */
async function assertNotPendingInTurn(mountPointId: string, relativePath: string, pending: PendingLinkChanges): Promise<void> {
  const arriving = pending.arrivingPaths.some((p) => sameStorePath(p, relativePath));
  // The strict read: one that failed must not pass for a path that is free.
  const leaving = arriving || pending.leavingLinkIds.length === 0
    ? []
    : await getRepositories().docMountFileLinks.findByIdsWithContentOrThrow(pending.leavingLinkIds);
  const link = leaving.find((l) => l.mountPointId === mountPointId && sameStorePath(l.relativePath, relativePath));
  if (!arriving && !link) return;
  logger.debug('storeMountFile: refused a path that a delete or a move of the same turn has yet to settle', {
    mountPointId, relativePath, arriving, linkId: link?.id ?? null,
  });
  throw new FileOpError(
    `The file at ${relativePath} is still being moved or deleted in this turn, so nothing was written there. ` +
      `Use another path, or write it in a later turn.`,
    'CONFLICT'
  );
}

const pathHeld = (relativePath: string) =>
  new FileOpError(`Destination already exists: ${relativePath}. Use force to overwrite.`, 'DEST_EXISTS');

const changedSinceRead = () =>
  new FileOpError(`File was modified by another process (mtime mismatch). Reload and try again.`, 'CONFLICT');

/**
 * The `expectedMtime` check of a write to a folder-backed store: of the file on
 * disk or, where there is none, of the upload the store keeps in the database,
 * which is what a read of the path answered with. Nothing at all is no conflict.
 *
 * @throws FileOpError `CONFLICT`
 */
async function assertUnchangedInFolderStore(mp: DocMountPoint, relativePath: string, expectedMtime: number): Promise<void> {
  let currentMtime: number;
  let held = false;
  try {
    currentMtime = (await fs.stat(resolveFsAbsolute(mp, relativePath))).mtime.getTime();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    // The strict read: one that failed must not pass for a path that is free.
    const upload = await withStrictRepositoryFailures(() => findHeldUpload(mp, relativePath));
    if (!upload) return;
    held = true;
    currentMtime = new Date(upload.lastModified).getTime();
  }
  if (currentMtime === expectedMtime) return;
  logger.debug('storeMountFile: the file changed since the caller read it; nothing written', {
    mountPointId: mp.id, relativePath, expectedMtime, currentMtime, held,
  });
  throw changedSinceRead();
}

/**
 * Store a freshly-supplied file into a mount point, ingesting it the same way
 * regardless of which surface (REST / bridge / CLI) called in.
 */
export async function storeMountFile(input: StoreFileInput): Promise<StoreFileResult> {
  if (isJobChild()) {
    // Raw mount-index DB writes (linkBlobContent etc.) bypass the child's
    // buffered repo proxy, so they must run in the parent. Bridges bounce to
    // the host before reaching here; if we ever see a child context it's a
    // wiring bug worth surfacing rather than silently corrupting state.
    logger.warn('storeMountFile invoked inside a background-job child — bytes may not persist', {
      mountPointId: input.mountPointId,
      relativePath: input.relativePath,
    });
  }

  const repos = getRepositories();
  const mp = await repos.docMountPoints.findById(input.mountPointId);
  if (!mp) {
    throw new FileOpError(`Mount point not found: ${input.mountPointId}`, 'MOUNT_NOT_FOUND');
  }

  const rel = normaliseRelativePath(input.relativePath);
  // Before anything is read, transcoded or deleted: a store that is being
  // converted, or is disabled, takes no bytes (#424).
  guardStoreWrite(mp, 'write', {
    door: 'storeMountFile',
    relativePath: rel,
    allowDisabled: input.allowDisabledStore === true,
  });
  const strategy: CollisionStrategy = input.collisionStrategy ?? 'error-if-exists';
  const createOnly = strategy === 'error-if-exists' && !input.force;
  const assetStorage: AssetStorageMode = input.assetStorage ?? 'auto';
  const transcodeImages = input.transcodeImages ?? true;
  const extractText = input.extractText ?? true;
  const enqueueEmbedding = input.enqueueEmbedding ?? true;
  const treatNativeTextAsDocument = input.treatNativeTextAsDocument ?? true;

  // ---------------------------------------------------------------------------
  // Filesystem mounts (auto storage): bytes go to disk, indexed by the scanner.
  // ---------------------------------------------------------------------------
  if (assetStorage === 'auto' && isFilesystemMount(mp)) {
    // Optimistic concurrency: reject when the on-disk file changed under us.
    if (input.expectedMtime !== undefined) await assertUnchangedInFolderStore(mp, rel, input.expectedMtime);
    let replace = false;
    if (strategy === 'error-if-exists' && (await destExists(mp, rel))) {
      if (!input.force) {
        throw pathHeld(rel);
      }
      // Forced: replaced where it stands (a checked rename over it), never
      // deleted first, so a failed write leaves it and its index entry whole.
      replace = true;
      logger.debug('storeMountFile: forced overwrite of a file on disk', { mountPointId: mp.id, relativePath: rel });
    }
    const fsResult = await writeFsFileBytes(mp, rel, input.data, {
      replace,
      // Not asked to overwrite: a file that arrived since the check is kept.
      createOnly,
      closedAs: input.closedAs,
    });
    // Written through a symbolic link, the file's entry is under its own path.
    const link = await repos.docMountFileLinks.findByMountPointAndPath(mp.id, fsResult.indexedPath);
    return {
      mountPointId: mp.id,
      relativePath: rel,
      kind: 'filesystem',
      // If processMountFile failed to index (no link row), still report a
      // sensible type: native text by extension before the binary fallback,
      // so a freshly-written .md/.txt isn't mislabelled as 'blob'.
      fileType: link?.fileType ?? detectNativeText(rel) ?? detectBlobFileType(rel),
      sha256: fsResult.sha256,
      converted: false,
      sizeBytes: fsResult.sizeBytes,
      storedMimeType: input.originalMimeType || mimeForExtension(rel),
      mtime: fsResult.mtime,
      fileId: link?.fileId,
      linkId: link?.id,
    };
  }

  // ---------------------------------------------------------------------------
  // Database storage — native-text documents.
  // ---------------------------------------------------------------------------
  // A text file that is not valid UTF-8 (Latin-1, a stray byte) cannot be a
  // document: decoding it replaces what it cannot read, and the store would
  // hold different bytes from the ones it was given. Nor can a standalone SVG
  // over the size cap (#768). Either is kept whole as a blob below.
  const namedText = detectNativeText(rel);
  const nativeText = textDocumentTypeOf(rel, input.data);
  if (namedText && !nativeText) {
    logger.debug('storeMountFile: text-named file cannot be a document (not UTF-8, or an SVG over the cap); storing its bytes as a blob', {
      mountPointId: mp.id,
      relativePath: rel,
      bytes: input.data.length,
    });
  }
  if (treatNativeTextAsDocument && nativeText && mp.mountType === 'database') {
    // Any file at the path counts, not only a document: an uploaded text file
    // is kept as a blob, and the document would replace it.
    if (createOnly && (await destExists(mp, rel))) {
      logger.debug('storeMountFile: refused a text write over an existing file', { mountPointId: mp.id, relativePath: rel });
      throw pathHeld(rel);
    }
    const text = input.data.toString('utf-8');
    // writeDatabaseDocument upserts + enforces the expectedMtime check (throws
    // DatabaseStoreError 'CONFLICT' → 409 via fileOpStatus), chunks what it
    // wrote and emits the event.
    // An SVG is a picture as well as text: it keeps the caption, name and type
    // it came with, as it would as a blob. As there, an omitted one is "no
    // opinion", and an overwrite keeps what the link has.
    const linkFacts = isSvgFilePath(rel)
      ? {
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.originalFileName ? { originalFileName: input.originalFileName } : {}),
          originalMimeType: input.originalMimeType || mimeForExtension(rel),
        }
      : null;
    if (linkFacts) {
      logger.debug('storeMountFile: storing an SVG as a document, with its caption and origin', {
        mountPointId: mp.id,
        relativePath: rel,
        captionGiven: input.description !== undefined,
      });
    }
    const closing = flagsToClose(rel, input.closedAs);
    const facts = linkFacts || Object.keys(closing).length > 0 ? { linkFacts: { ...linkFacts, ...closing } } : {};
    // The store asks again with the write: a file that arrived since is kept.
    const createDocumentAt = async (at: string): Promise<{ at: string; mtime: number } | PathTaken> => {
      try {
        return { at, mtime: (await writeDatabaseDocument(mp.id, at, text, undefined, { createOnly: true, ...facts })).mtime };
      } catch (err) {
        if (err instanceof DatabaseStoreError && err.code === 'PATH_TAKEN') return { pathTaken: true };
        throw err;
      }
    };
    let written: { at: string; mtime: number } | PathTaken;
    if (strategy === 'unique-suffix') {
      written = await writeAtFreePath(() => reserveUploadPath(mp, rel), createDocumentAt);
    } else if (createOnly) {
      written = await createDocumentAt(rel);
    } else {
      written = { at: rel, mtime: (await writeDatabaseDocument(mp.id, rel, text, input.expectedMtime, facts)).mtime };
    }
    if ('pathTaken' in written) {
      logger.debug('storeMountFile: a file arrived at the path of a new document; it was kept', { mountPointId: mp.id, relativePath: rel });
      throw pathHeld(rel);
    }
    const { at: storedAt, mtime } = written;

    // The document is already chunked (`writeDatabaseDocument` does it inline
    // in this process); a second pass here deleted and rebuilt the same
    // chunks, discarding their ids. What is left is to queue them.
    const followUp = enqueueEmbedding
      ? Promise.all([enqueueEmbeddingJobsForMountPoint(mp.id), repos.docMountPoints.refreshStats(mp.id)])
      : repos.docMountPoints.refreshStats(mp.id);
    Promise.resolve(followUp).catch(err => {
      logger.warn('storeMountFile: follow-up failed after a native-text write', {
        mountPointId: mp.id,
        relativePath: storedAt,
        error: getErrorMessage(err),
      });
    });

    const link = await repos.docMountFileLinks.findByMountPointAndPath(mp.id, storedAt);
    const sizeBytes = Buffer.byteLength(text, 'utf-8');
    // The link says what the store holds: text written over a picture with an
    // album record leaves it a picture (`linkDocumentContent`).
    const keptAsPicture = link?.fileType === 'blob';
    const blobId = keptAsPicture ? (await repos.docMountBlobs.findByFileId(link.fileId))?.id : undefined;
    if (keptAsPicture) {
      logger.debug('storeMountFile: the picture here has an album record; its bytes were replaced and it is still a blob', {
        mountPointId: mp.id,
        relativePath: storedAt,
        linkId: link.id,
        blobId,
      });
    }
    return {
      mountPointId: mp.id,
      relativePath: storedAt,
      kind: keptAsPicture ? 'blob' : 'document',
      fileType: link?.fileType ?? nativeText,
      sha256: link?.sha256 ?? createHash('sha256').update(text, 'utf-8').digest('hex'),
      converted: false,
      sizeBytes,
      storedMimeType: mimeForExtension(rel),
      mtime,
      fileId: link?.fileId,
      linkId: link?.id,
      ...(blobId ? { blobId } : {}),
    };
  }

  // ---------------------------------------------------------------------------
  // Database storage — binary/blob mirror (with optional transcode + extract).
  // ---------------------------------------------------------------------------
  const originalMimeType = input.originalMimeType || mimeForExtension(rel);
  const transcoded = transcodeImages
    ? await transcodeBlobForStore({ mountPointId: mp.id, relativePath: rel, data: input.data, mimeType: originalMimeType })
    : {
        data: input.data,
        storedMimeType: originalMimeType,
        sizeBytes: input.data.length,
        sha256: sha256OfBuffer(input.data),
      };

  // A transcoder that declines hands back the very buffer it was given.
  const converted = transcoded.data !== input.data;

  const askedPath = normaliseBlobRelativePath(rel, transcoded.storedMimeType);
  const wantedPath = isFilesystemMount(mp) ? await settleUploadPath(mp, askedPath, strategy) : askedPath;

  if (strategy === 'error-if-exists' && (await destExists(mp, wantedPath))) {
    if (!input.force) throw pathHeld(wantedPath);
    // Forced: `linkBlobContent` below re-points the link already at the path,
    // as 'overwrite' does. Deleting it first lost the file when the write then
    // failed, and a new link lost the old one's chunks, caption and policy.
    logger.debug('storeMountFile: forced overwrite of a database blob in place', {
      mountPointId: mp.id,
      relativePath: wantedPath,
    });
  }

  if (strategy !== 'unique-suffix' && isFilesystemMount(mp) && (await isHeldAgainstUpload(mp, wantedPath))) {
    logger.debug('storeMountFile: something other than an upload to replace has the path; nothing stored', {
      mountPointId: mp.id, relativePath: wantedPath,
    });
    throw new FileOpError(
      `Destination already exists: ${wantedPath}. It is a file or a folder in the store's own folder, or an upload whose name differs only in letter case or accents, which this upload cannot replace.`,
      'DEST_EXISTS'
    );
  }

  const blobInputAt = async (at: string) => {
    if (input.pendingInTurn) await assertNotPendingInTurn(mp.id, at, input.pendingInTurn);
    const folderDir = path.posix.dirname(at);
    const folderId = folderDir !== '.' && folderDir !== '' ? await ensureFolderPath(mp.id, folderDir) : null;
    return {
      mountPointId: mp.id,
      relativePath: at,
      fileName: path.posix.basename(at),
      folderId,
      fileType: detectBlobFileType(at),
      originalFileName: input.originalFileName ?? path.posix.basename(at),
      originalMimeType,
      storedMimeType: transcoded.storedMimeType,
      sha256: transcoded.sha256,
      // Passed through as given: omitted is "no opinion", and an overwrite
      // then keeps the caption the link already has (bug 155).
      description: input.description,
      data: transcoded.data,
      // What to convert was decided above, by the path asked for. Asked again
      // here, of the path the upload is filed at, the answer could be another one.
      ...(transcodeImages ? { normalizeImages: false } : {}),
      // Whatever the new name is: a blob tool gives a character the bytes of any file.
      ...flagsToClose(at, input.closedAs),
    };
  };
  const { docMountFileLinks } = repos;
  const createBlobAt = async (at: string) => docMountFileLinks.linkBlobContent({ ...(await blobInputAt(at)), createOnly: true });

  // What the caller expects of the path is checked by the store, with the write:
  // the checks above were made before other work, and a file can have arrived or
  // changed since.
  //
  // An overwrite re-points an existing link at the new content. Its stale
  // chunks need no delete here: `linkBlobContent` retires the text and
  // chunks derived from the old bytes in its own transaction, and keeps
  // what was never derived from them (bug 155); the re-chunk below then
  // runs behind the indexing lock (`reindexSingleFile`).
  let finalPath = wantedPath;
  let linked: Awaited<ReturnType<typeof createBlobAt>> | MtimeConflict;
  if (strategy === 'unique-suffix') {
    // A reservation makes the path visible to the next one that looks for a
    // free name, until the link does; it says nothing to a write to that path.
    linked = await writeAtFreePath(() => reserveUploadPath(mp, wantedPath), (at) => {
      finalPath = at;
      return createBlobAt(at);
    });
  } else if (createOnly) {
    linked = await createBlobAt(wantedPath);
  } else if (input.expectedMtime !== undefined) {
    linked = await docMountFileLinks.linkBlobContent({ ...(await blobInputAt(wantedPath)), expectedMtime: input.expectedMtime });
  } else {
    linked = await docMountFileLinks.linkBlobContent(await blobInputAt(wantedPath));
  }
  if ('pathTaken' in linked) {
    logger.debug('storeMountFile: a file arrived at the path of a new one; it was kept', { mountPointId: mp.id, relativePath: wantedPath });
    throw pathHeld(wantedPath);
  }
  if ('mtimeConflict' in linked) {
    logger.debug('storeMountFile: the upload changed since the caller read it; nothing written', {
      mountPointId: mp.id, relativePath: wantedPath, expectedMtime: input.expectedMtime, currentMtime: linked.currentMtime,
    });
    throw changedSinceRead();
  }
  const { link, file, blobId } = linked;

  // Text the doc tools can read, grep and search: PDF/DOCX are converted from
  // the ORIGINAL bytes (transcode only touches bitmaps, so for these types
  // transcoded.data === input.data); native text is the bytes themselves.
  const hasExtractedText = extractText
    ? await extractBlobText({ blobId, linkId: link.id, relativePath: finalPath, data: input.data, mountPointId: mp.id })
    : false;

  emitDocumentWritten({ mountPointId: mp.id, relativePath: finalPath });
  logger.debug('storeMountFile: stored a database blob', {
    mountPointId: mp.id,
    relativePath: finalPath,
    converted,
    bytesGiven: input.data.length,
    bytesStored: transcoded.sizeBytes,
  });

  if (enqueueEmbedding && hasExtractedText) {
    runDetached('document-reindex', () => reindexSingleFile(mp.id, finalPath, '')
      .then(() => Promise.all([
        enqueueEmbeddingJobsForMountPoint(mp.id),
        repos.docMountPoints.refreshStats(mp.id),
      ]))
      .catch(err => {
        logger.warn('storeMountFile: background reindex failed for blob', {
          mountPointId: mp.id,
          relativePath: finalPath,
          error: getErrorMessage(err),
        });
      }));
  } else {
    repos.docMountPoints.refreshStats(mp.id).catch(() => { /* best-effort */ });
  }

  return {
    mountPointId: mp.id,
    relativePath: finalPath,
    kind: 'blob',
    fileType: detectBlobFileType(finalPath),
    sha256: transcoded.sha256,
    converted,
    sizeBytes: transcoded.sizeBytes,
    storedMimeType: transcoded.storedMimeType,
    // The link's own, which a read of the file answers too. The clock is later,
    // and a caller that sent it back was told that its own write was another's.
    mtime: new Date(link.lastModified).getTime(),
    fileId: file.id,
    linkId: link.id,
    blobId,
  };
}
