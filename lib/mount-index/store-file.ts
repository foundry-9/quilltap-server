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
import { readOr } from '@/lib/database/repositories/read-or';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { refreshStatsInBackground } from './refresh-stats';
import type { GroupSibling, MtimeConflict, PathGone, PathTaken } from '@/lib/database/repositories/doc-mount-file-links.repository';
import type { RefiledAs } from '@/lib/database/repositories/doc-mount-link-meta.repository';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import type { DocMountFile, DocMountFileLinkWithContent, DocMountPoint } from '@/lib/schemas/mount-index.types';
import { FileOpError } from './file-op-error';
import type { DocumentPolicy } from '@/lib/doc-edit/document-policy';
import { flagsToClose } from './hard-link-names';
import { normaliseRelativePath, detectNativeText, mimeForExtension, detectBlobFileType, isExtractableBlobPath, isValidUtf8, textDocumentTypeOf } from './path-utils';
import { readMountFileBytes } from './read-file';
import { destExists, writeFsFileBytes, resolveFsAbsolute } from './file-ops';
import { resolveFsEntry, assertStoreFolderReachable } from './resolve-fs-absolute';
import { assertNoUploadAbove, findHeldUpload, findUploadHoldingPath, indexedEntryPathAt } from './indexed-place';
import { isPathHeld } from './move-file-on-disk';
import { sameStorePath } from './store-path-fold';
import { isSvgFilePath } from './text-file-types';
import { normaliseBlobRelativePath } from './blob-transcode';
import { transcodeBlobForStore } from './normalize-blob-image';
import { convertBufferToPlainText } from './converters';
import { assertRoomToSave, ensureFolderPath } from './folder-paths';
import { isNameTakenError } from './database-store-error';
import { emitDocumentMoved, emitDocumentWritten } from './db-store-events';
import { DatabaseStoreError, writeDatabaseDocument } from './database-store';
import { reindexSingleFile } from '@/lib/doc-edit/reindex-file';
import { enqueueEmbeddingJobsForMountPoint } from './embedding-scheduler';
import { reserveUniquePath, writeAtFreePath, type PathReservation } from './unique-path-reservation';
import { missingStoreError } from './capabilities';
import { guardStoreWrite } from './store-write-guard';
import { reindexLinkGroupSiblings } from './link-groups';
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
 * In a database store none of them puts a file at the path of a folder or below
 * a file: `PATH_TAKEN`, or for `unique-suffix` the next name when a folder has it.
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
  /**
   * The bytes are text that the caller sent as a string, not as bytes. Such text
   * may come from a read of a file that is not valid UTF-8, with a replacement
   * character for whatever did not decode. With one in it, it does not replace a
   * file that is not valid UTF-8 (`NOT_UTF8`, L195).
   */
  sentAsText?: boolean;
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
  /**
   * Replace this stored file, whose bytes the database keeps, instead of writing
   * at a path: the link keeps its id and its folder, and `relativePath` gives only
   * the new file's name. The stored name stays unless its extension no longer
   * fits, and then the link moves to a free one in the write's own transaction.
   * What described the old bytes goes (`linkBlobContent`'s `onto`). The bytes are
   * kept as a blob. Neither `force`, `collisionStrategy`, `expectedMtime` nor
   * `description` is read. `replaceStoredFile` (`lib/files/replace-stored-file.ts`)
   * is the caller to use: it also serves a file on disk.
   */
  onto?: { linkId: string; filedAs: RefiledAs };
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
  /** Present for database mounts (document + blob paths). For a file on disk, only when it has an index entry of its own. */
  fileId?: string;
  linkId?: string;
  /** Present when `kind` is `blob`; callers build their own storageKey from it. */
  blobId?: string;
}

function isFilesystemMount(mp: DocMountPoint): boolean {
  return mp.mountType === 'filesystem' || mp.mountType === 'obsidian';
}

/** The text of a blob, or why there is none. Never throws. */
async function textOfBlob(data: Buffer, blobType: ReturnType<typeof detectBlobFileType>, where: Record<string, unknown>): Promise<{ text: string } | { error: string }> {
  try {
    const text = blobType === 'pdf' || blobType === 'docx'
      ? await convertBufferToPlainText(data, blobType)
      : data.toString('utf-8');
    return text && text.trim().length > 0 ? { text } : { error: 'Converter produced no text' };
  } catch (err) {
    logger.warn('extractBlobText: text extraction failed', { ...where, blobType, error: getErrorMessage(err) });
    return { error: publicErrorMessage(err) };
  }
}

/**
 * Derive a blob's plain text and record it on its link (`extractedText`,
 * `extractionStatus`, `conversionStatus`). The one place blob text extraction
 * lives: `storeMountFile` calls it on ingest and the startup backfill
 * (`lib/mount-index/backfill-upload-blob-text.ts`) on uploads that predate it.
 * Does not chunk or embed — callers run `reindexSingleFile` after. Never
 * throws; a failed conversion is recorded as `failed` and returns false. An
 * outcome that cannot be recorded is logged, and the link keeps the state it
 * has: the file is stored, and start-up reads an upload never extracted again.
 * Nothing is recorded, of text or of failure, when the link holds other bytes by
 * the time the conversion ends.
 *
 * A writer of new bytes passes the file's other names as `hardLinks`
 * (`linkBlobContent`'s `retiredSiblings`): the write took their text away too.
 * The bytes are converted once for all of them. The caller then runs
 * `reindexLinkGroupSiblings` as well.
 *
 * Returns true when usable text was stored, on the link or on one of the others.
 */
export async function extractBlobText(args: {
  blobId: string;
  linkId: string;
  relativePath: string;
  data: Buffer;
  mountPointId: string;
  hardLinks?: readonly GroupSibling[];
}): Promise<boolean> {
  const { blobId, linkId, relativePath, data, mountPointId, hardLinks = [] } = args;
  const { docMountBlobs } = getRepositories();
  const byType = new Map<string, Awaited<ReturnType<typeof textOfBlob>>>();
  let stored = false;
  for (const name of [{ id: linkId, mountPointId, relativePath }, ...hardLinks]) {
    if (!isExtractableBlobPath(name.relativePath)) continue;
    const blobType = detectBlobFileType(name.relativePath);
    const where = { mountPointId: name.mountPointId, linkId: name.id, relativePath: name.relativePath };
    const outcome = byType.get(blobType) ?? await textOfBlob(data, blobType, where);
    byType.set(blobType, outcome);
    const text = 'text' in outcome ? outcome.text : null;
    const error = 'error' in outcome ? outcome.error : null;
    // Text and conversion status in one write, made only while the link still
    // holds this blob: the file can be replaced under its id during a conversion,
    // and the writer of the new bytes then derives their text.
    // In a job the write is buffered and answers nothing yet; only `false` is a refusal.
    const written = false !== await docMountBlobs.updateExtractedText(blobId, {
      extractedText: text,
      extractedTextSha256: text === null ? null : createHash('sha256').update(text, 'utf-8').digest('hex'),
      extractionStatus: text === null ? 'failed' : 'converted',
      extractionError: error,
      conversion: { status: text === null ? 'skipped' : 'converted', error, plainTextLength: text?.length ?? null },
    }, name.id).catch((err: unknown) => {
      logger.warn('extractBlobText: the outcome could not be recorded', { ...where, blobType, error: getErrorMessage(err) });
      return false;
    });
    logger.debug(written ? 'extractBlobText: recorded the outcome' : 'extractBlobText: outcome not recorded', {
      ...where, blobType, textLength: text?.length ?? null, hardLink: name.id !== linkId,
    });
    stored ||= written && text !== null;
  }
  return stored;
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
  const mp = await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(mountPointId));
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

/** `write` for `writeAtFreePath`, which goes on to the next name when this one is taken, by a folder too. */
const orNameTaken = <T extends object>(write: (at: string) => Promise<T | PathTaken>) =>
  async (at: string): Promise<T | PathTaken> => {
    try {
      return await write(at);
    } catch (err) {
      if (isNameTakenError(err)) return { pathTaken: true };
      throw err;
    }
  };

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

/** What a decoder puts in place of bytes that are not UTF-8. */
const REPLACEMENT_CHARACTER = '\uFFFD';

/** A read that says nothing is there to be damaged: no such file, or a folder. The write itself answers for a path it cannot take. */
const NO_FILE_THERE: readonly unknown[] = ['SOURCE_NOT_FOUND', 'EISDIR', 'ENOTDIR'];

/**
 * Refuse text with a replacement character in it over a file that is not valid
 * UTF-8: it is most likely what was read from that file, and the write would lose
 * every character that could not be read. A read that fails throws.
 *
 * @throws FileOpError `NOT_UTF8`
 */
async function assertNoCharactersLost(mp: DocMountPoint, relativePath: string): Promise<void> {
  let current: Buffer;
  try {
    current = (await readMountFileBytes(mp.id, relativePath)).bytes;
  } catch (err) {
    if (NO_FILE_THERE.includes((err as NodeJS.ErrnoException).code)) return;
    throw err;
  }
  if (isValidUtf8(current)) return;
  logger.info('storeMountFile: refused text with replacement characters over a file that is not valid UTF-8', {
    mountPointId: mp.id, relativePath, currentBytes: current.length,
  });
  throw new FileOpError(
    `${relativePath} is not saved as UTF-8 text, and the text sent for it has the character ${REPLACEMENT_CHARACTER} in it, which stands for a character that could not be read. ` +
    'Saving it would lose those characters. Nothing was written. Save the file as UTF-8 in the program it came from, or replace it with a complete copy.',
    'NOT_UTF8'
  );
}

/**
 * The stored file that bytes are to replace.
 *
 * @throws FileOpError `SOURCE_NOT_FOUND` when it is not in this store
 */
async function replacedFileIn(mountPointId: string, linkId: string): Promise<DocMountFileLinkWithContent> {
  // The strict read: one that failed must not pass for a file that is gone.
  const link = await withStrictRepositoryFailures(() => getRepositories().docMountFileLinks.findByIdWithContent(linkId));
  if (link?.mountPointId === mountPointId) return link;
  throw replacedFileGone();
}

const replacedFileGone = () =>
  new FileOpError('The file to replace was deleted, renamed or moved in the meantime.', 'SOURCE_NOT_FOUND');

/**
 * Where a replaced file goes on: where it is, unless the new bytes need another
 * extension. Then it is the new file's name, in the same folder.
 *
 * @throws FileOpError `CONFLICT` for a hard link that would need one: its other
 *   names would hold bytes that they do not fit
 */
async function pathOnceReplaced(link: DocMountFileLinkWithContent, newPath: string): Promise<string> {
  if (path.posix.extname(newPath).toLowerCase() === path.posix.extname(link.relativePath).toLowerCase()) return link.relativePath;
  const names = link.linkGroupId
    ? await withStrictRepositoryFailures(() => getRepositories().docMountFileLinks.findByLinkGroupId(link.linkGroupId!))
    : [];
  if (names.length > 1) {
    logger.debug('storeMountFile: refused to replace a hard link by a file of another type', { linkId: link.id, names: names.length });
    throw new FileOpError(
      `${link.fileName} is a hard link: other files share its contents, and their names do not fit a file of another type. Keep both files instead.`,
      'CONFLICT'
    );
  }
  return path.posix.join(path.posix.dirname(link.relativePath), path.posix.basename(newPath));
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
  const mp = await withStrictRepositoryFailures(() => repos.docMountPoints.findById(input.mountPointId));
  if (!mp) throw missingStoreError('write');

  const rel = normaliseRelativePath(input.relativePath);
  // Before anything is read, transcoded or deleted: a store that is being
  // converted, or is disabled, takes no bytes (#424).
  await guardStoreWrite(mp, 'write', {
    door: 'storeMountFile',
    relativePath: rel,
  });
  const strategy: CollisionStrategy = input.collisionStrategy ?? 'error-if-exists';
  const createOnly = strategy === 'error-if-exists' && !input.force;
  const assetStorage: AssetStorageMode = input.assetStorage ?? 'auto';
  const transcodeImages = input.transcodeImages ?? true;
  const extractText = input.extractText ?? true;
  const enqueueEmbedding = input.enqueueEmbedding ?? true;
  const treatNativeTextAsDocument = input.treatNativeTextAsDocument ?? true;

  // A write that replaces nothing has nothing to damage.
  const assertNothingLost = input.sentAsText && !createOnly && strategy !== 'unique-suffix' && input.data.includes(REPLACEMENT_CHARACTER)
    ? () => assertNoCharactersLost(mp, rel)
    : undefined;

  // ---------------------------------------------------------------------------
  // Filesystem mounts (auto storage): bytes go to disk, indexed by the scanner.
  // ---------------------------------------------------------------------------
  if (assetStorage === 'auto' && isFilesystemMount(mp) && !input.onto) {
    // Optimistic concurrency: reject when the on-disk file changed under us.
    const { expectedMtime } = input;
    const assertUnchanged = expectedMtime === undefined ? undefined : () => assertUnchangedInFolderStore(mp, rel, expectedMtime);
    const assertReplaceable = assertUnchanged || assertNothingLost
      ? async () => {
          await assertUnchanged?.();
          await assertNothingLost?.();
        }
      : undefined;
    await assertReplaceable?.();
    let replace = false;
    if (strategy === 'error-if-exists' && (await destExists(mp, rel))) {
      if (!input.force) {
        throw pathHeld(rel);
      }
      // Forced: replaced where it stands (`writeOverFile`), never
      // deleted first, so a failed write leaves it and its index entry whole.
      replace = true;
      logger.debug('storeMountFile: forced overwrite of a file on disk', { mountPointId: mp.id, relativePath: rel });
    }
    const fsResult = await writeFsFileBytes(mp, rel, input.data, {
      replace,
      // Not asked to overwrite: a file that arrived since the check is kept.
      createOnly,
      closedAs: input.closedAs,
      // Asked again just before the file changes.
      check: assertReplaceable,
    });
    // Written through a symbolic link, the file's entry is under its own path.
    // One that is an upload's is not the file's: the upload stayed beside it.
    const entry = await readOr(null, () => repos.docMountFileLinks.findByMountPointAndPath(mp.id, fsResult.indexedPath), 'the file is stored; the answer leaves out its ids');
    const link = entry?.source === 'database' ? null : entry;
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

  await assertNothingLost?.();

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
  if (treatNativeTextAsDocument && nativeText && mp.mountType === 'database' && !input.onto) {
    // Any file at the path counts, not only a document: an uploaded text file
    // is kept as a blob, and the document would replace it.
    if (createOnly && (await destExists(mp, rel))) {
      logger.debug('storeMountFile: refused a text write over an existing file', { mountPointId: mp.id, relativePath: rel });
      throw pathHeld(rel);
    }
    const text = input.data.toString('utf-8');
    // writeDatabaseDocument upserts + enforces the expectedMtime check (throws
    // DatabaseStoreError 'CONFLICT', a 409), chunks what it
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
        // A folder there is told in its own words: no `force` puts a file over it.
        if (err instanceof DatabaseStoreError && err.code === 'PATH_TAKEN' && !err.noRoom) return { pathTaken: true };
        throw err;
      }
    };
    let written: { at: string; mtime: number } | PathTaken;
    if (strategy === 'unique-suffix') {
      written = await writeAtFreePath(() => reserveUploadPath(mp, rel), orNameTaken(createDocumentAt));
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

    const link = await readOr(null, () => repos.docMountFileLinks.findByMountPointAndPath(mp.id, storedAt), 'the document is stored; the answer leaves out its ids');
    const sizeBytes = Buffer.byteLength(text, 'utf-8');
    // The link says what the store holds: text written over a picture with an
    // album record leaves it a picture (`linkDocumentContent`).
    const keptAsPicture = link?.fileType === 'blob';
    const blobId = keptAsPicture ? (await readOr(null, () => repos.docMountBlobs.findByFileId(link.fileId), 'the file is stored; the answer leaves out its blob id'))?.id : undefined;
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
  const replaced = input.onto ? await replacedFileIn(mp.id, input.onto.linkId) : null;
  const wantedPath = replaced
    ? await pathOnceReplaced(replaced, askedPath)
    : isFilesystemMount(mp) ? await settleUploadPath(mp, askedPath, strategy) : askedPath;

  if (!replaced && strategy === 'error-if-exists' && (await destExists(mp, wantedPath))) {
    if (!input.force) throw pathHeld(wantedPath);
    // Forced: `linkBlobContent` below re-points the link already at the path,
    // as 'overwrite' does. Deleting it first lost the file when the write then
    // failed, and a new link lost the old one's chunks, caption and policy.
    logger.debug('storeMountFile: forced overwrite of a database blob in place', {
      mountPointId: mp.id,
      relativePath: wantedPath,
    });
  }

  if (!replaced && strategy !== 'unique-suffix' && isFilesystemMount(mp) && (await isHeldAgainstUpload(mp, wantedPath))) {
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
    if (mp.mountType === 'database') await assertRoomToSave(mp.id, at);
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
  let linked: Awaited<ReturnType<typeof createBlobAt>> | MtimeConflict | PathGone;
  if (input.onto && replaced) {
    const onto = { ...input.onto, relativePath: replaced.relativePath };
    const replaceAt = async (at: string) => {
      finalPath = at;
      return docMountFileLinks.linkBlobContent({ ...(await blobInputAt(at)), onto });
    };
    linked = wantedPath === replaced.relativePath
      ? await replaceAt(wantedPath)
      : await writeAtFreePath(() => reserveUploadPath(mp, wantedPath), orNameTaken(replaceAt));
  } else if (strategy === 'unique-suffix') {
    // A reservation makes the path visible to the next one that looks for a
    // free name, until the link does; it says nothing to a write to that path.
    linked = await writeAtFreePath(() => reserveUploadPath(mp, wantedPath), orNameTaken((at) => {
      finalPath = at;
      return createBlobAt(at);
    }));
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
  if ('pathGone' in linked) throw replacedFileGone();
  if ('mtimeConflict' in linked) {
    logger.debug('storeMountFile: the upload changed since the caller read it; nothing written', {
      mountPointId: mp.id, relativePath: wantedPath, expectedMtime: input.expectedMtime, currentMtime: linked.currentMtime,
    });
    throw changedSinceRead();
  }
  const { link, file, blobId, retiredSiblings } = linked;

  // Text the doc tools can read, grep and search: PDF/DOCX are converted from
  // the ORIGINAL bytes (transcode only touches bitmaps, so for these types
  // transcoded.data === input.data); native text is the bytes themselves. The
  // file's other names lost the text of the old bytes with it, and get the new.
  const hasExtractedText = extractText
    ? await extractBlobText({ blobId, linkId: link.id, relativePath: finalPath, data: input.data, mountPointId: mp.id, hardLinks: retiredSiblings })
    : false;

  if (replaced && finalPath !== replaced.relativePath) {
    emitDocumentMoved({ mountPointId: mp.id, fromRelativePath: replaced.relativePath, toRelativePath: finalPath });
  }
  emitDocumentWritten({ mountPointId: mp.id, relativePath: finalPath });
  logger.debug('storeMountFile: stored a database blob', {
    mountPointId: mp.id,
    relativePath: finalPath,
    replacedLinkId: replaced?.id ?? null,
    converted,
    bytesGiven: input.data.length,
    bytesStored: transcoded.sizeBytes,
  });

  if (enqueueEmbedding && hasExtractedText) {
    runDetached('document-reindex', () => reindexSingleFile(mp.id, finalPath, '')
      // It queues the embeddings of every store it chunks a name in.
      .then(() => (retiredSiblings.length > 0 ? reindexLinkGroupSiblings(mp.id, finalPath) : 0))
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
    refreshStatsInBackground(repos, mp.id, 'a file stored');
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
