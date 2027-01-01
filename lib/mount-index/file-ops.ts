/**
 * Mount-point file operations — the store browser's and the CLI's copy, move,
 * hard link, write and delete, within one store or between two.
 *
 * Centralises the four storage-type combinations. Between database-backed
 * stores nothing is copied: a link row is the store's hard-link primitive (one
 * content row, many link rows), so a copy or a link adds a link and a move
 * re-points one. Between folder-backed stores a move is `moveFileOnDisk`, which
 * never replaces a file, and a link is a POSIX hard link; a copy is always a
 * copy, never a link. Everything else reads the bytes and hands them to the
 * destination's writer.
 *
 * A database-backed store's own file doors do its part of every operation
 * (`copyDatabaseFile`, `moveDatabaseFile`, `deleteDatabaseDocument` in
 * `database-store.ts`), so a file handled from the store browser meets the
 * rules a file handled by the document tools does: a name that suits its
 * content, and the Inventory title lint on `Inventory/` and `Tools/` files
 * (#399). A move between stores keeps the file's caption, or is refused when
 * the destination has nowhere to keep one, and open documents follow it into
 * the new store.
 *
 * What a writer does with the bytes is the destination's rule, not this
 * module's. A folder takes them as they are. A database-backed store takes
 * them through its one ingest pipeline (`storeMountFile`), which stores a
 * bitmap image as WebP under a `.webp` name, as it does for an upload. Every
 * operation therefore reports the path and sha256 of what was stored
 * (`destPath`, `destSha256`) beside the sha256 of what was read
 * (`sourceSha256`); the two shas differ only for such an image. `converted`
 * says when that happened, because the path does not always: a large lossless
 * WebP is re-compressed under the name it already has (#1097).
 *
 * Order is the safety rule for a move: the destination is written and checked
 * before the source is touched, and what is then removed is what was read. A
 * source that was saved again meanwhile stays and the move is refused.
 *
 * Every published operation asks the writers' guard first (`guardStoreWrite`,
 * `store-write-guard.ts`): a store that is being converted or is disabled
 * takes no write, delete, copy or link, and gives up no file to a move (#424).
 * Copying *from* such a store is a read and is allowed. The helpers beneath
 * (`deleteAtDest`, `writeFsFileBytes`, `updateLinkLocation`) do not ask; their
 * callers have.
 */

import path from 'path';
import { fileOnDisk, foldDiskPath, isAnotherFileOnDisk, isSameFileOnDisk } from './same-disk-file';
import { constants as fsConstants, promises as fs, type BigIntStats } from 'fs';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { readOr } from '@/lib/database/repositories/read-or';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { AtomicWriteChecksumError } from '@/lib/files/atomic-write';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import type { ReadOfLink } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { filingOfCopy, isFiledAs, NOTHING_FILED, type LinkFiling } from '@/lib/database/repositories/link-filing';
import type { OpenBeforeMove, SweepLookups } from '@/lib/documents/core';
import { FileNotAsBeforeError, ReplacedMeanwhileError, writeOverFile } from './disk-write';
import { beforeNameLeaves, changeFolderStoreIndex, closeBeforeArrival, closeNamesBeforeArrival, guardOtherNames, settleWrittenPlace } from './folder-store-index';
import {
  assertNoUploadAbove, assertNoUploadAlong, findFileEntry, findUploadApartFromDisk, findUploadBesideFile, findUploadHoldingPath, indexedEntryPathAt, indexedEntryPathOf, indexedPlaceOf, nameOnDisk,
  leadsNowhere, uploadUnderWrite,
} from './indexed-place';
import { locateEntry, realpathDeepest } from '@/lib/paths/resolve-inside';
import { processMountFile } from './scanner';
import { afterChange } from './after-change';
import { publishMountChange } from './realtime';
import { FileOpError, type LeftBehind } from './file-op-error';
import { foundElsewhere, staysBehind, storeNow, withLeftBehind, type PutFile } from './left-behind';
import { entryIsThere, isAsSeen, isPathHeld, isSameEntryInAnotherCase, moveFileOnDisk, removeSecondName, seeOnDisk, sourceChanged, SourceChangedError, sourceGone, unlinkUnchanged, type SeenOnDisk } from './move-file-on-disk';
import { detectNativeText, normaliseRelativePath } from './path-utils';
import { sameStorePath } from './store-path-fold';
import { assertNameSuitsContent, copyDatabaseFile, DatabaseStoreError, deleteDatabaseDocument, moveDatabaseFile } from './database-store';
import { assertStoreFolderReachable, resolveFsAbsolute, resolveFsEntry } from './resolve-fs-absolute';
import { reindexLinkGroupSiblings, reindexOtherNamesOnDisk } from './link-groups';
import { assertStoreMayBeRead } from './capabilities';
import { guardStoreWrite } from './store-write-guard';
import { isWriteLeftover } from './write-leftovers';
import { writingThrough } from './write-through';
import { isJobChild } from '@/lib/process/runtime';
import { DEFAULT_DOCUMENT_POLICY, type DocumentPolicy } from '@/lib/doc-edit/document-policy';
import { fileWithOneName, hasMarkdownNameElsewhere, policyAsHardLink } from './hard-link-names';
import { getErrorMessage } from '@/lib/error-utils';

// Re-exported so existing imports from '@/lib/mount-index/file-ops' keep
// working: both live in leaf modules of their own, so that a module this one
// imports (`link-groups.ts`) can use them too.
export { FileOpError };
export { resolveFsAbsolute };
export type { FileOpErrorCode } from './file-op-error';

const logger = createServiceLogger('MountIndex:FileOps');

export type FileOpStrategy = 'db-link' | 'fs-link' | 'rename' | 'byte-copy';

export interface FileOpResult {
  strategy: FileOpStrategy;
  /** Of the bytes read from the source. */
  sourceSha256: string;
  /** Of the bytes as the destination holds them. */
  destSha256: string;
  /** True when the destination re-encoded a picture, so the two shas differ. */
  converted: boolean;
  sizeBytes: number;
  sourcePath: string;
  /** The path the destination holds them at (a converted image's is renamed). */
  destPath: string;
  sourceMountPointId: string;
  destMountPointId: string;
}

export interface CopyOpts {
  sourceMountPointId: string;
  sourcePath: string;
  destMountPointId: string;
  destPath: string;
  /** Overwrite an existing destination. */
  force?: boolean;
}

export type MoveOpts = Omit<CopyOpts, 'force'>;

// ============================================================================
// Path helpers
// ============================================================================
// `normaliseRelativePath` lives in `./path-utils`, shared with the canonical
// write pipeline.

/** The store an operation names. One whose row cannot be read throws the read's error: it is not a missing store. */
async function loadMount(mountPointId: string): Promise<DocMountPoint> {
  const repos = getRepositories();
  const mp = await withStrictRepositoryFailures(() => repos.docMountPoints.findById(mountPointId));
  if (!mp) {
    throw new FileOpError(`Mount point not found: ${mountPointId}`, 'MOUNT_NOT_FOUND');
  }
  return mp;
}

function isFilesystemMount(mp: DocMountPoint): boolean {
  return mp.mountType === 'filesystem' || mp.mountType === 'obsidian';
}

/**
 * True when two paths in one store differ at most in letter case. A
 * database-backed store folds ASCII only, as its index does (`sameStorePath`);
 * for a folder the disk decides, so every letter is folded here and a
 * caller that may write asks the disk (`isAnotherFileOnDisk`).
 */
function samePathIgnoringCase(mp: DocMountPoint, a: string, b: string): boolean {
  return isFilesystemMount(mp) ? a.toLowerCase() === b.toLowerCase() : sameStorePath(a, b);
}

/**
 * Whether the destination of a copy within one store is its source. Two names
 * the index cannot tell apart always are, on any disk: it has one entry for
 * both. In a folder the disk is asked about the rest, since `café.md` and
 * `CAFÉ.md` can be two files there. An upload with nothing on disk gives it
 * nothing to be asked about, and counts as the source.
 */
async function isCopyOntoItself(mp: DocMountPoint, sourceRel: string, destRel: string, source: SourceInfo): Promise<boolean> {
  if (sameStorePath(sourceRel, destRel)) return true;
  if (!isFilesystemMount(mp) || foldDiskPath(sourceRel) !== foldDiskPath(destRel)) return false;
  const same = Boolean(source.heldInDatabase)
    || await isSameEntryInAnotherCase(resolveFsAbsolute(mp, sourceRel), resolveFsAbsolute(mp, destRel));
  logger.debug('Asked the disk whether a copy would land on its source', { mountPointId: mp.id, sourcePath: sourceRel, destPath: destRel, same });
  return same;
}

/**
 * The place a write into a folder-backed store is about to land, with its
 * directory made. The store's own folder has to be there first: `mkdir -p`
 * would otherwise build the missing tree of an unplugged drive or an unshared
 * host path, the write would succeed into it, and a move would then delete
 * its source. Nor is a directory made where an upload is that the store keeps in
 * the database ({@link assertNoUploadAbove}, `INVALID_PATH`).
 *
 * `through-link` is for a plain write, which follows a symbolic link at the
 * path. Everything else makes or replaces the entry there, so the entry itself
 * has to be in the store (`resolveFsEntry`).
 */
async function prepareFsDestination(
  mp: DocMountPoint,
  relativePath: string,
  acts: 'on-entry' | 'through-link' = 'on-entry'
): Promise<string> {
  const abs = acts === 'on-entry' ? await resolveFsEntry(mp, relativePath) : resolveFsAbsolute(mp, relativePath);
  await assertStoreFolderReachable(mp, relativePath);
  await assertNoUploadAbove(mp, relativePath);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  return abs;
}

/**
 * Index a file just placed in a folder-backed store and queue its chunks for
 * embedding. The watcher will see the file too, find it already indexed and
 * stop before its own enqueue, so nobody else schedules these chunks.
 * Best-effort: the bytes are on disk, and the next scan picks up what this
 * missed. A file that has to be closed under its new name was closed before it
 * was put there (`closeBeforeArrival`), so a failure here opens nothing.
 *
 * In the job child the parent does it, at once (`changeFolderStoreIndex`, which
 * takes the file's hard-linked names along): chunks buffered here would replace
 * whatever the watcher had indexed by the time the job ends (#1121).
 *
 * A path through a symbolic link is indexed where the file really is
 * (`settleWrittenPlace`, #1135). Answers the path the file's entry is under.
 *
 * `overUpload` is for a write that replaced an upload kept in the
 * database (`uploadUnderWrite`): its entry then stands for the file on disk, whatever the type.
 * `closedAs` is what closed the file the bytes came from ({@link policyOfSource}):
 * the entry is made closed, before its chunks are queued.
 */
async function indexFsDestination(
  mp: DocMountPoint,
  abs: string,
  relativePath: string,
  after: string,
  options: PlacedFile = {},
): Promise<string> {
  let indexedPath = relativePath;
  try {
    return await indexPlacedFile(mp, abs, relativePath, after, { ...options, foundAt: (at) => { indexedPath = at; } });
  } catch (err) {
    logger.warn(`Indexing after ${after} failed`, {
      mountPointId: mp.id,
      relativePath,
      error: getErrorMessage(err),
    });
    return indexedPath;
  }
}

interface PlacedFile {
  overUpload?: boolean;
  closedAs?: DocumentPolicy;
}

/**
 * {@link indexFsDestination}, throwing when the file could not be indexed, for a
 * hard link, which is taken back then. Chunks that could not be queued for
 * embedding are no such failure. `foundAt` is told the entry's path as soon as it is known.
 */
async function indexPlacedFile(
  mp: DocMountPoint,
  abs: string,
  relativePath: string,
  after: string,
  { overUpload = false, closedAs, foundAt }: PlacedFile & { foundAt?: (indexedPath: string) => void } = {},
): Promise<string> {
  if (isJobChild()) {
    logger.debug('Having the parent index a file placed in a folder-backed store', { mountPointId: mp.id, relativePath, after });
    const indexedPath = (await indexedPlaceOf(mp, relativePath)).relativePath;
    foundAt?.(indexedPath);
    await changeFolderStoreIndex({ kind: 'file-written', file: { mountPointId: mp.id, relativePath }, ...(overUpload ? { overUpload } : {}), ...(closedAs ? { closedAs } : {}) });
    return indexedPath;
  }
  const place = await settleWrittenPlace(mp, relativePath, { overUpload });
  const indexedPath = place.relativePath;
  foundAt?.(indexedPath);
  const outcome = await processMountFile(mp, place.elsewhere ? place.absolutePath : abs, indexedPath, { overUpload, closedAs });
  const chunksCreated = outcome.status === 'new' || outcome.status === 'modified' ? outcome.chunksCreated : 0;
  logger.debug('Indexed a file placed in a folder-backed store', {
    mountPointId: mp.id,
    relativePath: indexedPath,
    after,
    status: outcome.status,
    chunksCreated,
  });
  if (chunksCreated > 0) {
    try {
      const { enqueueEmbeddingJobsForMountPoint } = await import('./embedding-scheduler');
      await enqueueEmbeddingJobsForMountPoint(mp.id);
    } catch (err) {
      logger.warn('The chunks of a file just indexed could not be queued for embedding', {
        mountPointId: mp.id, relativePath: indexedPath, after, error: getErrorMessage(err),
      });
    }
  }
  return indexedPath;
}

// ============================================================================
// Existence checks
// ============================================================================

/** What a copy, move or link knows about its source before it starts. */
interface SourceInfo {
  absolutePath?: string;
  linkId?: string;
  fileId?: string;
  /** The path the index holds it under, when it is indexed: another one than was typed, through a linked folder. */
  indexedPath?: string;
  /** From the index when the source is indexed: a folder's file may have been edited since. */
  sha256: string;
  sizeBytes: number;
  /** The link's caption, `''` when it has none (or no link). */
  description: string;
  /** When that caption was last written, null when it never was. */
  descriptionUpdatedAt: string | null;
  /** An upload whose bytes a folder-backed store keeps in the database: nothing is on disk. */
  heldInDatabase?: boolean;
  /**
   * The file is on disk and its entry is an upload's with the same bytes, as a
   * deconversion leaves a file that the store's patterns do not admit.
   */
  hasUploadEntry?: boolean;
}

/** `false` for a `stat` that found nothing at a path; any other failure is thrown. */
function isNotThere(err: NodeJS.ErrnoException): false {
  if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return false;
  throw err;
}

/**
 * The source of a copy, a move or a hard link. A folder-backed store whose own
 * folder is not there is a `CONFLICT` ({@link assertStoreFolderReachable}), not a
 * missing file; an upload it keeps in the database can still be read (#1148). An
 * upload whose folder is now a link is the source itself, and not the other file
 * the path leads to on disk ({@link findUploadApartFromDisk}). A file on disk that
 * has the path of an upload with other bytes is the source, as one without an
 * entry: the entry, its caption and its flags are the upload's, which stays where
 * it is ({@link findUploadBesideFile}). A failed read of the index throws: a file
 * taken for one without an entry would leave its own behind, or go in place of an upload.
 */
async function sourceExistsOrThrow(
  mp: DocMountPoint,
  relativePath: string
): Promise<SourceInfo> {
  assertStoreMayBeRead(mp);
  // Named through a linked folder, the file's entry is under its own path.
  const link = await withStrictRepositoryFailures(() => findFileEntry(mp, relativePath));
  const isUploads = link?.source === 'database' && (await findUploadBesideFile(mp, relativePath)) !== null;
  if (link && !isUploads) {
    const absolutePath = isFilesystemMount(mp) ? resolveFsAbsolute(mp, relativePath) : undefined;
    const missingOnDisk = absolutePath !== undefined && !(await fs.stat(absolutePath).then(() => true, isNotThere));
    const heldInDatabase = link.source === 'database'
      && (missingOnDisk || (await findUploadApartFromDisk(mp, relativePath)) !== null);
    if (missingOnDisk && !heldInDatabase) {
      await assertStoreFolderReachable(mp, relativePath);
      logger.debug('The source is in the index and no longer on disk', { mountPointId: mp.id, relativePath, linkId: link.id });
      throw new FileOpError(`Source not found: ${relativePath}`, 'SOURCE_NOT_FOUND');
    }
    if (heldInDatabase) {
      logger.debug('The source is an upload whose bytes the store keeps in the database', { mountPointId: mp.id, relativePath });
    }
    return {
      linkId: link.id,
      fileId: link.fileId,
      indexedPath: link.relativePath,
      sha256: link.sha256,
      sizeBytes: link.fileSizeBytes,
      description: link.description ?? '',
      descriptionUpdatedAt: link.descriptionUpdatedAt ?? null,
      absolutePath,
      heldInDatabase,
      hasUploadEntry: isFilesystemMount(mp) && link.source === 'database' && !heldInDatabase,
    };
  }
  // Filesystem source may not yet be indexed (file dropped on disk between
  // scans, or beside an upload). Tolerate this by computing the sha on the fly.
  if (isFilesystemMount(mp)) {
    const abs = resolveFsAbsolute(mp, relativePath);
    try {
      const stat = await fs.stat(abs);
      if (!stat.isFile()) {
        throw new FileOpError(`Source is not a file: ${relativePath}`, 'SOURCE_NOT_FOUND');
      }
      const bytes = await fs.readFile(abs);
      return {
        absolutePath: abs,
        sha256: sha256OfBuffer(bytes),
        sizeBytes: stat.size,
        description: '',
        descriptionUpdatedAt: null,
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        await assertStoreFolderReachable(mp, relativePath);
        throw new FileOpError(`Source not found: ${relativePath}`, 'SOURCE_NOT_FOUND');
      }
      throw err;
    }
  }
  throw new FileOpError(`Source not found: ${relativePath}`, 'SOURCE_NOT_FOUND');
}

/**
 * Whether something is at a path a file is about to be put at, an upload that
 * only the index shows included ({@link findUploadHoldingPath}).
 */
export async function destExists(mp: DocMountPoint, relativePath: string): Promise<boolean> {
  return (await isAtPath(mp, relativePath)) || (await findUploadHoldingPath(mp, relativePath)) !== null;
}

/** Whether a file is at a path, by the name it was given: in the index, or on disk. */
async function isAtPath(mp: DocMountPoint, relativePath: string): Promise<boolean> {
  const repos = getRepositories();
  const link = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointAndPath(mp.id, relativePath));
  if (link) return true;
  return isFilesystemMount(mp) && isOnDisk(mp, relativePath);
}

async function isOnDisk(mp: DocMountPoint, relativePath: string): Promise<boolean> {
  try {
    await fs.access(resolveFsAbsolute(mp, relativePath));
    return true;
  } catch {
    return false;
  }
}

// ============================================================================
// Source byte read
// ============================================================================

/**
 * What {@link readSourceBytes} read, so that a move removes that and nothing
 * newer: the file as it was on disk, or the content row the bytes came from.
 */
type SourceSeen = { onDisk: SeenOnDisk } | { fileId: string };

/**
 * A file's bytes, with the file as it was before they were read. One that
 * changed during the read is read once more; when it changes again, what is
 * answered does not match it any more, which is what a move goes by.
 */
async function readFromDisk(abs: string): Promise<{ bytes: Buffer; seen: SourceSeen }> {
  const before = await seeOnDisk(abs);
  const bytes = await fs.readFile(abs);
  const after = await seeOnDisk(abs);
  if (isAsSeen(after, before)) return { bytes, seen: { onDisk: before } };
  logger.debug('A file changed while it was read; reading it once more', { path: abs });
  return { bytes: await fs.readFile(abs), seen: { onDisk: after } };
}

async function readSourceBytes(
  mp: DocMountPoint,
  relativePath: string,
  link: Pick<SourceInfo, 'fileId' | 'sha256' | 'absolutePath' | 'heldInDatabase' | 'indexedPath'> | null
): Promise<{ bytes: Buffer; seen: SourceSeen }> {
  if (isFilesystemMount(mp) && !link?.heldInDatabase) {
    return readFromDisk(link?.absolutePath ?? resolveFsAbsolute(mp, relativePath));
  }
  // In the database: pull from documents (text) or blobs (binary).
  const repos = getRepositories();
  if (link?.fileId) {
    // By path first: in the job child only that read answers with a document this
    // same job has written, whose content row is not in the database yet.
    const doc = await repos.docMountDocuments.findByMountPointAndPath(mp.id, link.indexedPath ?? relativePath)
      ?? await repos.docMountDocuments.findByFileId(link.fileId);
    if (doc) {
      return { bytes: Buffer.from(doc.content, 'utf-8'), seen: { fileId: doc.fileId } };
    }
    const bytes = await repos.docMountBlobs.readDataByFileId(link.fileId);
    if (bytes) return { bytes, seen: { fileId: link.fileId } };
  }
  throw new FileOpError(
    `Source content missing: ${relativePath}`,
    'SOURCE_NOT_FOUND'
  );
}

// ============================================================================
// Verification
// ============================================================================

async function computeDestSha256(
  mp: DocMountPoint,
  relativePath: string
): Promise<string> {
  if (isFilesystemMount(mp)) {
    const bytes = await fs.readFile(resolveFsAbsolute(mp, relativePath));
    return sha256OfBuffer(bytes);
  }
  const repos = getRepositories();
  const link = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointAndPath(mp.id, relativePath));
  if (!link) {
    throw new FileOpError(
      `Destination not visible after write: ${relativePath}`,
      'VERIFY_FAILED'
    );
  }
  return link.sha256;
}

// ============================================================================
// Public API: copyFile / moveFile
// ============================================================================

const moveDestExists = (destRel: string) =>
  new FileOpError(`Destination already exists: ${destRel}. Move will not overwrite.`, 'DEST_EXISTS');

const linkDestExists = (destRel: string) =>
  new FileOpError(`Destination already exists: ${destRel}. Link will not overwrite.`, 'DEST_EXISTS');

const writeDestExists = (destRel: string) =>
  new FileOpError(`Destination already exists: ${destRel}. Use --force to overwrite.`, 'DEST_EXISTS');

/** With `track` the answer says what the copy is known by, for a caller that may have to take it back. */
async function copyFileUnpublished(opts: CopyOpts, track = false): Promise<{ result: FileOpResult; made: MadeCopy | null }> {
  const sourceMount = await loadMount(opts.sourceMountPointId);
  const destMount = await loadMount(opts.destMountPointId);
  const sourceRel = normaliseRelativePath(opts.sourcePath);
  const destRel = normaliseRelativePath(opts.destPath);
  // The source is only read, so a frozen or converting store may be copied from.
  await guardStoreWrite(destMount, 'moveIn', { door: 'file-ops.copyFile', relativePath: destRel });

  const sourceInfo = await sourceExistsOrThrow(sourceMount, sourceRel);

  // Same mount and same path is a no-op; reject so the caller doesn't
  // accidentally garbage-collect both ends in the move flow. Folded as the
  // store or its disk folds (`isCopyOntoItself`) and BEFORE the force-
  // overwrite branch — force-copying onto a case-variant of the source would
  // otherwise delete the source itself.
  if (sourceMount.id === destMount.id && await isCopyOntoItself(sourceMount, sourceRel, destRel, sourceInfo)) {
    throw new FileOpError(
      `Source and destination are the same path: ${destRel}`,
      'INVALID_PATH'
    );
  }

  const destTaken = await destExists(destMount, destRel);
  if (destTaken && !opts.force) {
    throw writeDestExists(destRel);
  }
  // A forced copy replaces the destination where it stands, as a forced write
  // does (`writeFileUnpublished`), never by deleting it first: a copy that
  // then failed (a full disk, a refused folder, the Inventory title lint) lost
  // the file that was there, and one that succeeded minted a new link,
  // dropping the old one's id, chunks, caption and policy. The bytes go
  // through the destination's writer with `overwrite`.
  if (destTaken) {
    logger.debug('Copy overwrites its destination in place', {
      sourceMountPointId: sourceMount.id,
      sourcePath: sourceRel,
      destMountPointId: destMount.id,
      destPath: destRel,
    });
  }

  const sourceIsFs = isFilesystemMount(sourceMount);
  const destIsFs = isFilesystemMount(destMount);
  // The copy is no hard link of the source, nor has it the source's name.
  const writeCopy = async (bytes: Buffer, write: Omit<Parameters<typeof writeDestBytes>[3], 'closedAs'>): Promise<WrittenDest> => {
    const closedAs = await policyOfSource(sourceMount, sourceRel, sourceInfo, bytes, sourceSha, destRel);
    return writeDestBytes(destMount, destRel, bytes, { ...write, closedAs });
  };

  let strategy: FileOpStrategy;
  let sourceSha = sourceInfo.sha256;
  let written: WrittenDest;
  let filed: Partial<LinkFiling> = NOTHING_FILED;

  if (destTaken) {
    const { bytes } = await readSourceBytes(sourceMount, sourceRel, sourceInfo);
    sourceSha = sha256OfBuffer(bytes);
    written = await writeCopy(bytes, {
      overwrite: true,
      createOnly: false,
      description: destIsFs ? undefined : sourceInfo.description || undefined,
    });
    strategy = 'byte-copy';
  } else if (!sourceIsFs && !destIsFs) {
    // DB -> DB: a second link row sharing the source's content row. No bytes
    // are read or written; the store is content-addressed, so writing them
    // again would land on the same row.
    if (!sourceInfo.fileId) {
      throw new FileOpError(
        `Source file has no content row: ${sourceRel}`,
        'SOURCE_NOT_FOUND'
      );
    }
    if (track) filed = filingOfCopy(await filingOf(sourceInfo.linkId, sourceRel, false));
    // No group: a copy is an independent file that merely starts out sharing
    // a deduped content row. The first write to either side forks it.
    const linkId = await hardLinkDbToDb({
      sourceMountPointId: sourceMount.id,
      sourceRelativePath: sourceRel,
      destMountPointId: destMount.id,
      destRelativePath: destRel,
      bindGroup: false,
    }, writeDestExists);
    written = { linkId, relativePath: destRel, sha256: sourceInfo.sha256, converted: false, sizeBytes: sourceInfo.sizeBytes };
    strategy = 'db-link';
  } else if (sourceIsFs && destIsFs && !sourceInfo.heldInDatabase) {
    // FS -> FS: a copy, never a hard link. A hard link is one file under two
    // names, so an edit to the "copy" rewrote the original. Where the disk can
    // clone (APFS, btrfs, XFS) the copy shares blocks until one side changes,
    // which is the saving a link was reached for, without the shared fate.
    const sourceAbs = sourceInfo.absolutePath!;
    const destAbs = await prepareFsDestination(destMount, destRel);
    const sourceBytes = await fs.readFile(sourceAbs);
    sourceSha = sha256OfBuffer(sourceBytes);
    const closedAs = await policyOfSource(sourceMount, sourceRel, sourceInfo, sourceBytes, sourceSha, destRel);
    const undoClosure = await closeBeforeArrival(destMount, destRel, { sha256: sourceSha, sizeBytes: sourceBytes.length }, closedAs);
    try {
      await fs.copyFile(sourceAbs, destAbs, fsConstants.COPYFILE_FICLONE | fsConstants.COPYFILE_EXCL);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
        await undoClosure(destAbs);
        throw err;
      }
      await undoClosure();
      logger.debug('A file arrived at the destination of a copy; nothing was copied', {
        destMountPointId: destMount.id,
        destPath: destRel,
      });
      throw writeDestExists(destRel);
    }
    const destBytes = await fs.readFile(destAbs);
    const destSha = sha256OfBuffer(destBytes);
    if (destSha !== sourceSha) {
      await fs.unlink(destAbs).catch(() => undefined);
      await undoClosure(destAbs);
      throw new FileOpError(
        `Checksum mismatch after copy: source ${sourceSha} != dest ${destSha}`,
        'VERIFY_FAILED'
      );
    }
    // Index the new path so search/list pick it up.
    await indexFsDestination(destMount, destAbs, destRel, 'a copy', { closedAs });
    written = { relativePath: destRel, sha256: destSha, converted: false, sizeBytes: destBytes.length };
    strategy = 'byte-copy';
  } else {
    // Cross-storage (FS <-> DB, or an upload a folder-backed store keeps in
    // the database): byte copy through the destination's writer.
    // A database-backed destination takes the caption too, as a copy between
    // two database-backed stores does; a folder has nowhere to keep one.
    const { bytes } = await readSourceBytes(sourceMount, sourceRel, sourceInfo);
    sourceSha = sha256OfBuffer(bytes);
    written = await writeCopy(bytes, {
      overwrite: !!opts.force,
      createOnly: !opts.force,
      description: sourceInfo.description || undefined,
    });
    strategy = 'byte-copy';
  }

  logger.info('Copied file', {
    sourceMountPointId: sourceMount.id,
    sourcePath: sourceRel,
    destMountPointId: destMount.id,
    destPath: written.relativePath,
    strategy,
    sizeBytes: written.sizeBytes,
  });

  const result: FileOpResult = {
    strategy,
    sourceSha256: sourceSha,
    destSha256: written.sha256,
    converted: written.converted,
    sizeBytes: written.sizeBytes,
    sourcePath: sourceRel,
    destPath: written.relativePath,
    sourceMountPointId: sourceMount.id,
    destMountPointId: destMount.id,
  };
  return { result, made: track ? await copyAsMade(destMount, written, sourceInfo.description, filed) : null };
}

/** What {@link moveFileUnpublished} settles before it changes anything. */
interface PlannedMove {
  sourceMount: DocMountPoint;
  destMount: DocMountPoint;
  sourceRel: string;
  destRel: string;
  sourceInfo: SourceInfo;
  /** The source is an upload kept in the database, and the destination a folder-backed store: only its row moves. */
  movesUploadRow: boolean;
}

async function planMove(opts: MoveOpts): Promise<PlannedMove> {
  const sourceMount = await loadMount(opts.sourceMountPointId);
  const destMount = await loadMount(opts.destMountPointId);
  const sourceRel = normaliseRelativePath(opts.sourcePath);
  const destRel = normaliseRelativePath(opts.destPath);
  await guardStoreWrite(destMount, 'moveIn', { door: 'file-ops.moveFile', relativePath: destRel });
  await guardStoreWrite(sourceMount, 'moveOut', { door: 'file-ops.moveFile', relativePath: sourceRel });

  if (sourceMount.id === destMount.id && sourceRel === destRel) {
    throw new FileOpError(
      `Source and destination are the same path: ${destRel}`,
      'INVALID_PATH'
    );
  }

  const sourceInfo = await sourceExistsOrThrow(sourceMount, sourceRel);
  // The source's entry is what goes, so it must be in the store. Asked before
  // anything is written at the destination.
  if (isFilesystemMount(sourceMount)) await resolveFsEntry(sourceMount, sourceRel);

  // A case-only rename (notes.md → Notes.md on the same mount) is legal: the
  // case-insensitive existence check would find the source itself, so skip it.
  // For a folder the disk decides whether the two spellings are one file: on
  // a case-sensitive disk they are two, and the move would replace the second.
  const caseOnlyRename =
    sourceMount.id === destMount.id && samePathIgnoringCase(sourceMount, sourceRel, destRel);
  // An upload with nothing on disk moves between folder-backed stores as its
  // row, and `moveHeldUpload` asks about the destination itself.
  const movesUploadRow = Boolean(sourceInfo.heldInDatabase) && isFilesystemMount(destMount);
  const taken = movesUploadRow ? false : caseOnlyRename
    ? isFilesystemMount(sourceMount) &&
      (await isAnotherFileOnDisk(resolveFsAbsolute(sourceMount, sourceRel), resolveFsAbsolute(destMount, destRel)))
    : await destExists(destMount, destRel);
  if (taken) {
    throw moveDestExists(destRel);
  }
  return { sourceMount, destMount, sourceRel, destRel, sourceInfo, movesUploadRow };
}

/**
 * The first half of a move between a folder-backed and a database-backed store:
 * the source's bytes at the destination, with the source untouched. A write that
 * fails or does not verify throws.
 *
 * A caption is the link's, not the bytes'. A database-backed destination
 * takes it with the bytes. A folder has nowhere to keep one (a picture
 * there has no index entry at all), so a captioned file is refused rather
 * than moved without it; copying it leaves the original captioned.
 */
async function copyToMoveDestination(
  { sourceMount, destMount, sourceRel, destRel, sourceInfo }: PlannedMove,
): Promise<{ sourceSha: string; seen: SourceSeen; written: WrittenDest; made: MadeCopy }> {
  if (isFilesystemMount(destMount) && sourceInfo.description.trim()) {
    throw new FileOpError(
      `${sourceRel} has a caption, and a folder-backed store has nowhere to keep it. ` +
      `Copy it instead (the original keeps its caption), or clear the caption first.`,
      'UNSUPPORTED'
    );
  }
  const { bytes, seen } = await readSourceBytes(sourceMount, sourceRel, sourceInfo);
  const sourceSha = sha256OfBuffer(bytes);
  const closedAs = await policyOfSource(sourceMount, sourceRel, sourceInfo, bytes, sourceSha, destRel);
  const written = await writeDestBytes(destMount, destRel, bytes, {
    overwrite: false,
    createOnly: true,
    description: sourceInfo.description || undefined,
    closedAs,
  });
  return { sourceSha, seen, written, made: await copyAsMade(destMount, written, sourceInfo.description, NOTHING_FILED) };
}

/**
 * What closes the source of a copy, or of a move between stores:
 * `notes.txt` is closed because it is `notes.md` too, and the new file is not. The disk is asked,
 * as a conversion asks it, because the entry can be older than the file, or missing:
 * a closed file that another program has just renamed has none under its new name.
 * Nothing is asked for a Markdown destination, where the text says it all. What a save
 * left beside `notes.txt` has one name, and that does not say that `notes.txt` was
 * `notes.md` too, so its text is read as if it were.
 */
async function policyOfSource(
  sourceMount: DocMountPoint,
  sourceRel: string,
  { absolutePath, linkId, indexedPath, heldInDatabase }: SourceInfo,
  bytes: Buffer,
  sha256: string,
  destRel: string,
): Promise<DocumentPolicy> {
  if (detectNativeText(destRel) === 'markdown') return { ...DEFAULT_DOCUMENT_POLICY };
  const entry = linkId ? await withStrictRepositoryFailures(() => getRepositories().docMountFileLinks.findByIdWithContent(linkId)) : null;
  const relativePath = entry?.relativePath ?? indexedPath ?? sourceRel;
  const markdown = isWriteLeftover(sourceRel) ? 'unknown' : absolutePath && !heldInDatabase
    ? await hasMarkdownNameElsewhere(relativePath, { absolutePath, bytes, nlink: (await fs.stat(absolutePath)).nlink, entry })
    : 'no';
  const onDisk = absolutePath && !heldInDatabase ? { mountPointId: sourceMount.id, absolutePath } : null;
  const policy = await policyAsHardLink(relativePath, { bytes, sha256, onDisk }, entry, markdown);
  logger.debug('Asked what closes a file that is moved or copied', { relativePath, indexed: entry !== null, ...policy });
  return policy;
}

/**
 * {@link policyOfSource} for a caller that puts a file's text at `destPath` by a
 * writer of its own (the doc tools' copy), which it hands the answer to as `closedAs`.
 */
export async function closingPolicyOf(mountPointId: string, relativePath: string, destPath: string): Promise<DocumentPolicy> {
  const store = await loadMount(mountPointId);
  const rel = normaliseRelativePath(relativePath);
  const source = await sourceExistsOrThrow(store, rel);
  const { bytes } = await readSourceBytes(store, rel, source);
  return policyOfSource(store, rel, source, bytes, sha256OfBuffer(bytes), destPath);
}

/**
 * The same for the document core's rename of a file on disk, asked before the file
 * moves: what closes it, and its new name closed in advance ({@link closeBeforeArrival}).
 */
export async function closeNewNameOf(
  store: DocMountPoint,
  relativePath: string,
  destPath: string,
): Promise<{ closedAs: DocumentPolicy; undo: Awaited<ReturnType<typeof closeBeforeArrival>> }> {
  const rel = normaliseRelativePath(relativePath);
  const source = await sourceExistsOrThrow(store, rel);
  const { bytes } = await readSourceBytes(store, rel, source);
  const sha256 = sha256OfBuffer(bytes);
  const closedAs = await policyOfSource(store, rel, source, bytes, sha256, destPath);
  return { closedAs, undo: await closeBeforeArrival(store, destPath, { sha256, sizeBytes: bytes.length }, closedAs) };
}

/** A copy that was made: where it was put, its bytes, the caption of its source, and what it was filed with. */
export interface MadeCopy extends PutFile {
  sha256: string;
  caption: string;
  filed: Partial<LinkFiling>;
}

/**
 * What is filed with a file's link beside its content and caption. Of a file on disk no
 * dates and no group: its entry has the dates of the file, and its names are counted.
 */
async function filingOf(linkId: string | null | undefined, relativePath: string, onDisk: boolean): Promise<Partial<LinkFiling>> {
  if (!linkId) return NOTHING_FILED;
  const filed = await getRepositories().docMountFileLinks.findFiling(linkId);
  if (!filed) throw sourceGone(relativePath);
  return onDisk ? { meta: filed.meta, subjects: filed.subjects } : filed;
}

/** What a file just put at a path of a store can be found by later ({@link foundElsewhere}). */
async function putFileAt(store: DocMountPoint, relativePath: string, linkId?: string | null): Promise<PutFile> {
  let entryId = linkId ?? null;
  try {
    entryId ??= (await withStrictRepositoryFailures(() => findFileEntry(store, relativePath)))?.id ?? null;
  } catch (err) {
    // The file is there, and has to be known to its undo all the same.
    logger.warn('Could not look up the entry of a file just put somewhere', { mountPointId: store.id, relativePath, error: getErrorMessage(err) });
  }
  return {
    store,
    relativePath,
    linkId: entryId,
    onDisk: isFilesystemMount(store) ? await fileOnDisk(resolveFsAbsolute(store, relativePath)) : null,
  };
}

const copyAsMade = async (store: DocMountPoint, { relativePath, sha256, linkId }: WrittenDest, caption: string, filed: Partial<LinkFiling>): Promise<MadeCopy> =>
  ({ ...(await putFileAt(store, relativePath, linkId)), sha256, caption, filed });

/**
 * Take the copy that a move or a copy made back out of its destination: one that failed is
 * none. The copy is removed as a source is, only while it is what was written: one that
 * somebody has edited, captioned, tagged or filed there since holds work of its own, and
 * stays. So does an upload that has its path by now, though its bytes are the same: a move
 * into a folder makes no upload, so it is somebody else's. Answers what stayed, by the path
 * it has now, or null when the copy is gone. Never throws.
 */
export async function takeCopyBack(made: MadeCopy): Promise<LeftBehind | null> {
  const { store, relativePath } = made;
  const where = { destMountPointId: store.id, destPath: relativePath };
  try {
    const copy = await sourceExistsOrThrow(store, relativePath);
    const { bytes, seen } = await readSourceBytes(store, relativePath, copy);
    const now = 'onDisk' in seen ? await fileOnDisk(copy.absolutePath!) : null;
    const isOther = now && made.onDisk ? !isSameFileOnDisk(now, made.onDisk) : !now && made.linkId !== null && copy.linkId !== made.linkId;
    if (isOther || sha256OfBuffer(bytes) !== made.sha256 || (copy.description && copy.description !== made.caption)) {
      throw sourceChanged(relativePath);
    }
    await writingThrough(
      'putting-back',
      () => deleteAtSource(store, relativePath, { ...copy, hasUploadEntry: false }, seen, made.filed),
      (id) => id === store.id,
    );
    if (isFilesystemMount(store)) refreshStatsUnwatched(store.id);
    logger.debug('Removed the copy a failed move or copy had made', where);
    return null;
  } catch (cleanupErr) {
    if (cleanupErr instanceof FileOpError && cleanupErr.code === 'SOURCE_NOT_FOUND') {
      const elsewhere = await foundElsewhere(made);
      logger.debug('The copy a failed move or copy made is not where it was put', { ...where, now: elsewhere?.file.path });
      return elsewhere;
    }
    if (!(cleanupErr instanceof SourceChangedError)) {
      logger.error('Could not remove the copy a failed move or copy left behind', { ...where, error: getErrorMessage(cleanupErr) });
      return staysBehind('failed', made);
    }
    logger.warn('The copy a failed move or copy made has been changed since; leaving it beside the source', where);
    return staysBehind('changed', made);
  }
}

function moveResult(
  { sourceMount, destMount, sourceRel }: PlannedMove,
  strategy: FileOpStrategy,
  sourceSha: string,
  written: WrittenDest,
): FileOpResult {
  logger.info('Moved file', {
    sourceMountPointId: sourceMount.id,
    sourcePath: sourceRel,
    destMountPointId: destMount.id,
    destPath: written.relativePath,
    strategy,
    sizeBytes: written.sizeBytes,
  });
  return {
    strategy,
    sourceSha256: sourceSha,
    destSha256: written.sha256,
    converted: written.converted,
    sizeBytes: written.sizeBytes,
    sourcePath: sourceRel,
    destPath: written.relativePath,
    sourceMountPointId: sourceMount.id,
    destMountPointId: destMount.id,
  };
}

/** A file as a move left it at its destination: what it is known by when the move has to be undone. */
export interface MovedAs extends PutFile {
  /** The content of a file kept in the database; null for one on disk, which goes by its bytes. */
  fileId: string | null;
  descriptionUpdatedAt: string | null;
  filed: Partial<LinkFiling>;
  sha256: string;
}

/**
 * With `back` the move undoes another, and only a file that is as that one left it goes
 * (`sourceChanged`). With `track` the answer says what the file is known by where it has gone.
 */
async function moveFileUnpublished(opts: MoveOpts, { back, track = false }: { back?: MovedAs; track?: boolean } = {}): Promise<{ result: FileOpResult; as: MovedAs | null }> {
  const plan = await planMove(opts);
  const { sourceMount, destMount, sourceRel, destRel, sourceInfo, movesUploadRow } = plan;
  const sourceIsFs = isFilesystemMount(sourceMount);
  const destIsFs = isFilesystemMount(destMount);

  const isOnDisk = sourceIsFs && !sourceInfo.heldInDatabase;
  const fileId = isOnDisk ? null : sourceInfo.fileId ?? null;
  // Before the move, so that what is filed during it counts as a change too.
  const filed = back || track ? await filingOf(sourceInfo.linkId, sourceRel, isOnDisk) : NOTHING_FILED;
  const { descriptionUpdatedAt } = sourceInfo;
  if (back && (back.fileId !== fileId || back.descriptionUpdatedAt !== descriptionUpdatedAt
    || (back.linkId !== null && back.linkId !== sourceInfo.linkId) || !isFiledAs(filed, back.filed))) throw sourceChanged(sourceRel);

  let strategy: FileOpStrategy;
  let sourceSha = sourceInfo.sha256;
  let written: WrittenDest;
  let movedSha: string | null = null;

  if (movesUploadRow) {
    const outcome = await moveHeldUpload({
      linkId: sourceInfo.linkId!,
      sourceMountPointId: sourceMount.id,
      sourceRelativePath: sourceInfo.indexedPath ?? sourceRel,
      destMountPointId: destMount.id,
      destRelativePath: destRel,
      ...(back && { onlyIf: { fileId: sourceInfo.fileId!, descriptionUpdatedAt, filed: back.filed } }),
    });
    if (outcome === 'changed') throw sourceChanged(sourceRel);
    if (outcome === 'destination-taken') throw moveDestExists(destRel);
    written = { relativePath: destRel, sha256: sourceInfo.sha256, converted: false, sizeBytes: sourceInfo.sizeBytes };
    strategy = 'db-link';
  } else if (!sourceIsFs && !destIsFs) {
    // DB -> DB: the link row moves — same fileId, a new (mountPointId,
    // relativePath). No bytes move. The database store's own move does it,
    // so a move from the browser meets the rules a move by the document
    // tools does: a name that suits the content, and the Inventory title lint.
    if (!sourceInfo.linkId || !sourceInfo.fileId) {
      throw new FileOpError(
        `Source file has no link row: ${sourceRel}`,
        'SOURCE_NOT_FOUND'
      );
    }
    await moveDatabaseFile(
      { mountPointId: sourceMount.id, relativePath: sourceRel },
      { mountPointId: destMount.id, relativePath: destRel },
      back && { back: { linkId: sourceInfo.linkId, fileId: sourceInfo.fileId, descriptionUpdatedAt, filed: back.filed } },
    );
    written = { relativePath: destRel, sha256: sourceInfo.sha256, converted: false, sizeBytes: sourceInfo.sizeBytes };
    strategy = 'db-link';
  } else if (sourceIsFs && destIsFs) {
    const sourceAbs = sourceInfo.absolutePath!;
    const destAbs = await prepareFsDestination(destMount, destRel);

    // A file that arrived at the destination after the check above is refused
    // too, not replaced (#1109).
    const sourceIsSymlink = (await fs.lstat(sourceAbs)).isSymbolicLink();
    // Asked of a file with an entry too: the entry can be older than the file or
    // than a hard link of it, and a move to another disk leaves the other names behind.
    const sourceBytes = sourceIsSymlink ? null : await fs.readFile(sourceAbs);
    if (back) {
      // A name it was given since would tie the file of a store that is shut to another place.
      const names = (await fs.lstat(sourceAbs, { bigint: true })).nlink;
      if (sha256OfBuffer(sourceBytes ?? await fs.readFile(sourceAbs)) !== back.sha256 || (back.onDisk && names > back.onDisk.nlink)) throw sourceChanged(sourceRel);
    }
    const closedAs = sourceBytes ? await policyOfSource(sourceMount, sourceRel, sourceInfo, sourceBytes, sha256OfBuffer(sourceBytes), destRel) : undefined;
    await beforeNameLeaves(sourceMount, sourceAbs);
    const undoClosure = await closeBeforeArrival(
      destMount, destRel, { sha256: sha256OfBuffer(sourceBytes ?? Buffer.alloc(0)), sizeBytes: sourceBytes?.length ?? 0 }, closedAs);
    // A move to another disk is a copy, and the file here is then removed for good.
    const onlyName = await fileWithOneName(sourceAbs);
    const moved = await moveFileOnDisk(sourceAbs, destAbs, { within: destMount.basePath }).catch(async (err: unknown) => {
      await undoClosure(destAbs);
      throw err;
    });
    if (moved === 'destination-taken') {
      await undoClosure();
      throw moveDestExists(destRel);
    }
    // The file's index entry moves with it. Re-pointing the link, where
    // deleting it and indexing the new path afresh used to stand, keeps its
    // chunks and their embeddings (nothing is re-embedded for a rename), its
    // caption and its hard-link group. The pass below then finds the file
    // unchanged, or re-reads it if it was edited since the last scan.
    const { linkId } = sourceInfo;
    const where = { sourceMountPointId: sourceMount.id, sourcePath: sourceRel, destMountPointId: destMount.id, destPath: destRel };
    if (linkId) {
      await afterChange('move the index entry of a moved file', { linkId, ...where }, () => updateLinkLocation({
        linkId,
        sourceMountPointId: sourceMount.id,
        sourceRelativePath: sourceInfo.indexedPath ?? sourceRel,
        destMountPointId: destMount.id,
        destRelativePath: destRel,
        freed: moved === 'copied' ? onlyName ?? undefined : undefined,
      }), undefined);
    }
    // A symbolic link that moved as a link gets no entry: scans skip links, and
    // what it leads to is indexed under its own path (#1126).
    if (sourceIsSymlink && moved === 'renamed') {
      logger.debug('Moved a symbolic link; not indexing it', { destMountPointId: destMount.id, destPath: destRel });
    } else {
      await indexFsDestination(destMount, destAbs, destRel, 'a move', { closedAs });
    }
    // A rename moves the file itself; what is at the destination is the source.
    const destBytes = await afterChange<Buffer | null>('read a moved file', where, () => fs.readFile(destAbs), sourceBytes);
    sourceSha = destBytes ? sha256OfBuffer(destBytes) : sourceInfo.sha256;
    written = { relativePath: destRel, sha256: sourceSha, converted: false, sizeBytes: destBytes?.length ?? sourceInfo.sizeBytes };
    // As it was read before the move, so that an edit since then is one.
    if (sourceBytes) movedSha = sha256OfBuffer(sourceBytes);
    strategy = moved === 'renamed' ? 'rename' : 'byte-copy';
  } else {
    // Cross-storage move: write the destination, and only when that has
    // succeeded delete the source. A write that fails or does not verify
    // throws before the source is touched.
    const copied = await copyToMoveDestination(plan);
    ({ sourceSha, written } = copied);
    try {
      await deleteAtSource(sourceMount, sourceRel, sourceInfo, copied.seen);
    } catch (err) {
      // The source could not go (it was saved again meanwhile, or the
      // Inventory title lint refused its removal): take the copy back out so a refused move is no move.
      logger.warn('Source could not be removed after a cross-storage move; removing the copy', {
        sourceMountPointId: sourceMount.id,
        sourcePath: sourceRel,
        destMountPointId: destMount.id,
        destPath: written.relativePath,
        error: getErrorMessage(err),
      });
      const left = await takeCopyBack(copied.made);
      throw await withLeftBehind(err, 'copied', destMount, left ? [left] : []);
    }
    strategy = 'byte-copy';
  }

  return {
    result: moveResult(plan, strategy, sourceSha, written),
    as: track
      ? { ...(await putFileAt(destMount, destRel, sourceInfo.linkId)), fileId, descriptionUpdatedAt, filed, sha256: movedSha ?? written.sha256 }
      : null,
  };
}

/**
 * What makes two names on disk one file for the index too: the new name's entry,
 * the source's when it has none or is out of date, and the group of the two. The
 * OS shares the bytes through the inode, so no content is fanned out. But the
 * index would not know of it: a write through one name would leave the other's
 * entry (sha, size, chunks) behind. Throws when any of it failed.
 *
 * A name for which the store keeps no entry of the file has nothing to bind, and
 * the hard link on disk stands: the store's patterns leave it out, it has no
 * text, or the entry at its path is an upload's, and an upload is in no group.
 * So does a link that leads to the source's own entry.
 */
async function recordHardLink({ sourceMount, sourceRel, sourceInfo, sourceWasStale, destMount, destRel, destAbs }: {
  sourceMount: DocMountPoint;
  sourceRel: string;
  sourceInfo: SourceInfo;
  sourceWasStale: boolean;
  destMount: DocMountPoint;
  destRel: string;
  destAbs: string;
}): Promise<{ sourceIndexedAt: string }> {
  const destIndexedAt = await indexPlacedFile(destMount, destAbs, destRel, 'a hard link');
  const indexedPath = sourceInfo.indexedPath ?? sourceRel;
  let sourceIndexedAt = indexedPath;
  if (!sourceInfo.linkId || sourceWasStale) {
    logger.debug('Re-indexing the source of a hard link: its index entry was missing or out of date', {
      sourceMountPointId: sourceMount.id,
      sourcePath: indexedPath,
      wasIndexed: Boolean(sourceInfo.linkId),
    });
    sourceIndexedAt = await indexPlacedFile(sourceMount, resolveFsAbsolute(sourceMount, indexedPath), indexedPath, 'being hard-linked');
  }
  const { docMountFileLinks } = getRepositories();
  const entryOfFile = async (mountPointId: string, relativePath: string) => {
    const entry = await withStrictRepositoryFailures(() => docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath));
    return entry?.source === 'database' ? null : entry;
  };
  const destLink = await entryOfFile(destMount.id, destIndexedAt);
  // Looked up again: indexing a source reached through a symbolic link moves
  // or drops the entry it was found by.
  const sourceLink = await entryOfFile(sourceMount.id, sourceIndexedAt);
  if (!sourceLink && !(await entryIsThere(sourceInfo.absolutePath!))) {
    throw new Error('The source of a new hard link went before the two could be bound into a group');
  }
  if (!sourceLink || !destLink || sourceLink.id === destLink.id) {
    logger.debug('A hard link on disk has no two entries to bind into a group', {
      sourceMountPointId: sourceMount.id, sourcePath: sourceRel, sourceLinkId: sourceLink?.id,
      destMountPointId: destMount.id, destPath: destRel, destLinkId: destLink?.id,
    });
  } else if (await docMountFileLinks.bindLinkGroup(sourceLink.id, destLink.id) === null) {
    throw new Error('An index entry of a new hard link went before it could be bound into a group');
  }
  return { sourceIndexedAt };
}

/**
 * Take back the new name of a hard link that could not be recorded, and its
 * index entry. Folders made for it stay, empty: by now another program or a
 * person may mean to use them. The name first: an entry left without its file goes at the next
 * scan, and a file left without its entry would be in the way for good. Answers
 * whether the name is free of it.
 */
async function takeBackHardLink(mp: DocMountPoint, relativePath: string, abs: string, placed: BigIntStats | null): Promise<boolean> {
  if (!placed || !(await removeSecondName(abs, placed))) return false;
  await afterChange('drop the index entry of a hard link taken back', { mountPointId: mp.id, relativePath }, async () => {
    const indexedAt = await indexedEntryPathOf(mp, abs);
    const entry = await withStrictRepositoryFailures(() => getRepositories().docMountFileLinks.findByMountPointAndPath(mp.id, indexedAt));
    if (!entry || entry.source === 'database' || await entryIsThere(abs)) return;
    await changeFolderStoreIndex({ kind: 'file-removed', linkId: entry.id, file: { mountPointId: mp.id, relativePath: indexedAt } });
  }, undefined);
  logger.debug('Took back a hard link that could not be recorded', { mountPointId: mp.id, relativePath });
  return true;
}

/**
 * Create a true hard link: a second (mountPointId, relativePath) that shares
 * the source's bytes with NO copy. Database mounts insert a link row pointing
 * at the existing fileId; filesystem mounts use POSIX `fs.link`. Cross-storage
 * and cross-device links are impossible, so they raise `UNSUPPORTED` rather
 * than silently degrading to a byte copy — that distinction is the whole point
 * of `link` versus `copy`. Never overwrites an existing destination.
 *
 * It is one or it fails (S8.P10). In the database the new link and the group are
 * one transaction; on disk the OS link is made first, and taken back when the
 * index cannot record it.
 */
async function linkFileUnpublished(opts: MoveOpts): Promise<FileOpResult> {
  const sourceMount = await loadMount(opts.sourceMountPointId);
  const destMount = await loadMount(opts.destMountPointId);
  const sourceRel = normaliseRelativePath(opts.sourcePath);
  const destRel = normaliseRelativePath(opts.destPath);
  // A hard link writes both ends: the new link, and the group the source's
  // link is bound into.
  await guardStoreWrite(destMount, 'moveIn', { door: 'file-ops.linkFile', relativePath: destRel });
  await guardStoreWrite(sourceMount, 'moveOut', { door: 'file-ops.linkFile', relativePath: sourceRel, fileStays: true });

  if (sourceMount.id === destMount.id && sourceRel === destRel) {
    throw new FileOpError(`Source and destination are the same path: ${destRel}`, 'INVALID_PATH');
  }

  const sourceInfo = await sourceExistsOrThrow(sourceMount, sourceRel);
  // On Linux a hard link to a symbolic link is a link to the entry, not to
  // what it leads to, so the source's entry must be in the store too.
  if (isFilesystemMount(sourceMount)) await resolveFsEntry(sourceMount, sourceRel);

  if (sourceInfo.heldInDatabase) {
    throw new FileOpError(
      `${sourceRel} is an uploaded file kept in the database, not in the store's folder, so it cannot be hard-linked. Use copy instead.`,
      'UNSUPPORTED'
    );
  }

  if (await destExists(destMount, destRel)) {
    throw linkDestExists(destRel);
  }

  const sourceIsFs = isFilesystemMount(sourceMount);
  const destIsFs = isFilesystemMount(destMount);

  let strategy: FileOpStrategy;
  let sourceSha = sourceInfo.sha256;
  let sizeBytes = sourceInfo.sizeBytes;
  let destSha: string;

  if (!sourceIsFs && !destIsFs) {
    if (!sourceInfo.fileId || !sourceInfo.linkId) {
      throw new FileOpError(`Source file has no content row: ${sourceRel}`, 'SOURCE_NOT_FOUND');
    }
    await hardLinkDbToDb({
      sourceMountPointId: sourceMount.id,
      sourceRelativePath: sourceRel,
      destMountPointId: destMount.id,
      destRelativePath: destRel,
      bindGroup: true,
    }, linkDestExists);
    // What was linked is what the source held then, which can be newer than what
    // was seen of it above. The two share it, so there is nothing to compare.
    const made = await afterChange('look at a new hard link', { destMountPointId: destMount.id, destPath: destRel },
      () => withStrictRepositoryFailures(() => getRepositories().docMountFileLinks.findByMountPointAndPath(destMount.id, destRel)), null);
    if (made) {
      sourceSha = made.sha256;
      sizeBytes = made.fileSizeBytes;
    }
    destSha = sourceSha;
    strategy = 'db-link';
  } else if (sourceIsFs && destIsFs) {
    const sourceAbs = sourceInfo.absolutePath!;
    // The file as it is now, not as the index last saw it: one edited outside
    // Quilltap and not yet re-indexed is still linked (#942).
    try {
      const bytes = await fs.readFile(sourceAbs);
      sourceSha = sha256OfBuffer(bytes);
      sizeBytes = bytes.length;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new FileOpError(`Source not found: ${sourceRel}`, 'SOURCE_NOT_FOUND');
      }
      throw err;
    }
    const destAbs = await prepareFsDestination(destMount, destRel);
    try {
      await fs.link(sourceAbs, destAbs);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') {
        logger.debug('A file arrived at the destination of a hard link; nothing was linked', {
          destMountPointId: destMount.id,
          destPath: destRel,
        });
        throw linkDestExists(destRel);
      }
      if (code === 'EXDEV') {
        throw new FileOpError(
          `Cannot hard-link across devices: ${sourceRel} → ${destRel}. Use copy instead.`,
          'UNSUPPORTED'
        );
      }
      throw err;
    }
    const placed = await fs.lstat(destAbs, { bigint: true }).catch(() => null);
    const outcomeOf = (gone: boolean) => (gone ? 'Nothing was linked; try again.' : `${destRel} was left where it is.`);
    // Checked before anything is indexed or bound, and undone on a mismatch:
    // a link reported as failed must not be there on the next try.
    destSha = await afterChange('look at a new hard link', { destMountPointId: destMount.id, destPath: destRel },
      () => computeDestSha256(destMount, destRel), sourceSha);
    if (destSha !== sourceSha) {
      const gone = placed !== null && await removeSecondName(destAbs, placed);
      logger.debug('A new hard link does not hold what was read of its source', { destMountPointId: destMount.id, destPath: destRel, gone });
      throw new FileOpError(
        `Checksum mismatch after link: source ${sourceSha} != dest ${destSha}. ${outcomeOf(gone)}`,
        'VERIFY_FAILED'
      );
    }
    const sourceWasStale = Boolean(sourceInfo.linkId) && sourceSha !== sourceInfo.sha256;
    // The new name can still be taken back, so a failure of what records it is a
    // failure of the hard link, and the name goes again (S8.P10).
    const recorded = await afterChange('record two names as one hard-linked file',
      { sourceMountPointId: sourceMount.id, sourcePath: sourceRel, destMountPointId: destMount.id, destPath: destRel },
      () => recordHardLink({ sourceMount, sourceRel, sourceInfo, sourceWasStale, destMount, destRel, destAbs }), null);
    // The names the source already had hold the same edited bytes, and their
    // entries are as far behind as the source's was (#1036). The watcher will
    // find the source up to date, so nothing else comes back for them, also
    // when the link was not made.
    if (sourceWasStale) {
      const sourceIndexedAt = recorded?.sourceIndexedAt ?? sourceInfo.indexedPath ?? sourceRel;
      const siblings = await reindexLinkGroupSiblings(sourceMount.id, sourceIndexedAt);
      logger.debug('Brought the other names of a hard-linked source up to date', {
        sourceMountPointId: sourceMount.id,
        sourcePath: sourceIndexedAt,
        siblings,
      });
    }
    if (!recorded) {
      const gone = await takeBackHardLink(destMount, destRel, destAbs, placed);
      throw new FileOpError(
        `${sourceRel} and ${destRel} could not be recorded as one hard-linked file. ${outcomeOf(gone)}`,
        'VERIFY_FAILED'
      );
    }
    strategy = 'fs-link';
  } else {
    throw new FileOpError(
      `Cannot hard-link across storage types (filesystem ↔ database). Use copy instead.`,
      'UNSUPPORTED'
    );
  }

  logger.info('Linked file', {
    sourceMountPointId: sourceMount.id,
    sourcePath: sourceRel,
    destMountPointId: destMount.id,
    destPath: destRel,
    strategy,
  });

  return {
    strategy,
    sourceSha256: sourceSha,
    destSha256: destSha,
    converted: false,
    sizeBytes,
    sourcePath: sourceRel,
    destPath: destRel,
    sourceMountPointId: sourceMount.id,
    destMountPointId: destMount.id,
  };
}

// ============================================================================
// Internal writers / deleters
// ============================================================================

/** What a byte write left at its destination. */
interface WrittenDest {
  /** The path the bytes are held at: the one asked for, unless the store renamed an image it converted. */
  relativePath: string;
  /** Of the bytes as held. */
  sha256: string;
  /** True when the store re-encoded a picture: `sha256` is not of the bytes given. */
  converted: boolean;
  sizeBytes: number;
  /** The link of a file in a database-backed store. */
  linkId?: string | null;
}

/**
 * Write raw bytes to a filesystem-backed mount, index the result and queue
 * its chunks for embedding, returning the on-disk sha256 + size + mtime. The
 * bytes are read back and checked: a write that did not land whole throws
 * `VERIFY_FAILED`. Shared by the copy/move writer (`writeDestBytes`) and the
 * canonical ingest pipeline (`store-file.ts`). Never transcodes: a folder
 * holds what it was given.
 *
 * A write over a file that is there leaves it with the old bytes or the new,
 * whole, whatever fails (`writeOverFile`, `disk-write.ts`): it is replaced by a
 * checked file beside it, or, when it has several names, written in place with a
 * safety copy, so that they all keep the same bytes. Every store that has one of
 * the other names is asked first whether it takes a write (`guardOtherNames`), and
 * the index entries of those names follow. The index entry at the path is kept (the
 * indexer updates it in place), so its id, chunks and caption survive.
 *
 * `replace` is for a forced overwrite: it takes the place of what is at the path
 * itself, a symbolic link included, and of a file marked read-only that has one
 * name. A read-only file with several names, or one that a new file cannot take the
 * place of, is refused (`UNSUPPORTED`).
 *
 * `createOnly` is for a caller that was not asked to overwrite: the check for
 * a free path and the write are one step (an exclusive create), so a file
 * that arrived after the caller's own check is refused with `DEST_EXISTS` and
 * left as it is.
 *
 * `check` is a last look just before the file changes; when it throws, nothing has.
 *
 * `replace` and `createOnly` act on the entry at the path, so it has to be in
 * the store; a plain write follows a symbolic link there. `indexedPath` in the
 * answer is the path the index holds the file under, which is another one then.
 *
 * A write that may replace a file replaces what the path shows. That is an upload
 * kept in the database only where no other file is on disk at the path. An upload
 * beside such a file keeps its entry and its bytes, and so does one that takes the
 * path while the file is written or indexed ({@link uploadUnderWrite}), so the
 * entry at `indexedPath` can be that upload's and not the written file's.
 */
export async function writeFsFileBytes(
  mp: DocMountPoint,
  relativePath: string,
  bytes: Buffer,
  opts: { replace?: boolean; createOnly?: boolean; closedAs?: DocumentPolicy; check?: () => Promise<void> } = {},
): Promise<{ sha256: string; sizeBytes: number; mtime: number; indexedPath: string }> {
  let abs = await prepareFsDestination(mp, relativePath, opts.replace || opts.createOnly ? 'on-entry' : 'through-link');
  // A rename over the file would give it the spelling asked for, and the index
  // would not know the file by that one.
  if (opts.replace) abs = path.join(path.dirname(abs), await nameOnDisk(path.dirname(abs), path.basename(abs)));
  // Asked before the write, which leaves nothing to compare. A create-only write
  // takes the place of nothing, an upload that came since the caller looked included.
  const overUpload = !opts.createOnly && (await uploadUnderWrite(mp, relativePath, { followsLink: !opts.replace })) === 'replaced';
  const expected = sha256OfBuffer(bytes);
  const arriving = { sha256: expected, sizeBytes: bytes.length };
  // The file itself, whose other names a write in place changes with this one.
  const file = opts.replace ? abs : await realpathDeepest(abs);
  const beforeOtherNames = () => guardOtherNames(mp.id, relativePath, file);
  // Before the index is touched, and again by the writer, for a name made meanwhile.
  if (!opts.createOnly) await beforeOtherNames();
  const undoClosure = opts.createOnly
    ? await closeBeforeArrival(mp, relativePath, arriving, opts.closedAs)
    : await closeNamesBeforeArrival(mp, relativePath, file, arriving, opts.closedAs);
  let inPlace: boolean;
  let mtime: number;
  try {
    ({ inPlace, mtime } = await writeOverFile(abs, bytes, { createOnly: opts.createOnly, onEntry: opts.replace, check: opts.check, beforeOtherNames, expectSha256: expected }));
  } catch (err) {
    if (opts.createOnly && (err as NodeJS.ErrnoException).code === 'EEXIST') {
      await undoClosure();
      logger.debug('Create-only write found the path held; nothing written', { mountPointId: mp.id, relativePath });
      throw writeDestExists(relativePath);
    }
    // The file is as it was, but for a new one that could not be taken away again and an old text that was not put back.
    // Under other names the bytes are there when only this path went to another file: those stay closed.
    if (!(err instanceof ReplacedMeanwhileError)) await undoClosure(opts.createOnly || err instanceof FileNotAsBeforeError ? abs : undefined);
    logger.warn('Writing a file into a folder-backed store failed', { mountPointId: mp.id, relativePath, error: getErrorMessage(err) });
    if (err instanceof AtomicWriteChecksumError) {
      throw new FileOpError(
        `Checksum mismatch after write: wrote ${expected}, found ${err.found} at ${relativePath}`,
        'VERIFY_FAILED'
      );
    }
    throw err;
  }
  logger.debug('Wrote a file into a folder-backed store', { mountPointId: mp.id, relativePath, inPlace });
  const reread = await fs.readFile(abs);
  const sha256 = sha256OfBuffer(reread);
  if (sha256 !== expected) {
    throw new FileOpError(
      `Checksum mismatch after write: wrote ${expected}, found ${sha256} at ${relativePath}`,
      'VERIFY_FAILED'
    );
  }
  const indexedPath = await indexFsDestination(mp, abs, relativePath, 'a write', { overUpload, closedAs: opts.closedAs });
  // In the job child the parent has done it, with the entry above.
  if (inPlace && !isJobChild()) await reindexOtherNamesOnDisk(mp, indexedPath);
  return { sha256, sizeBytes: reread.length, mtime, indexedPath };
}

/**
 * Hand bytes to a destination store's writer and report what it stored.
 *
 * A folder-backed store keeps them as they are (`writeFsFileBytes`, which
 * reads them back and checks). A database-backed store takes them through
 * its one ingest pipeline, `storeMountFile`: text becomes an editable
 * document, a PDF or DOCX has its text extracted, the result is chunked and
 * queued for embedding, and a bitmap image is stored as WebP under a `.webp`
 * name, exactly as an upload of the same bytes would be. The path it reports
 * is the one stored, and the pipeline refuses to land on a file already at
 * that path unless `overwrite` is set. An overwrite replaces the file where
 * it stands (a folder's by `writeOverFile`, a database store's by an upsert
 * of its link) and never deletes it first, so a write that fails leaves the
 * old file, and one that succeeds keeps its link id, chunks and caption.
 * `createOnly` says the caller was not asked to overwrite, for a folder, whose
 * writer would otherwise write over a file that arrived after the check. The
 * pipeline needs no telling: without `overwrite` its write is create-only.
 *
 * Loaded lazily: `store-file.ts` imports this module for its folder branch.
 */
async function writeDestBytes(
  destMount: DocMountPoint,
  destRel: string,
  bytes: Buffer,
  opts: { overwrite: boolean; createOnly: boolean; description?: string; closedAs?: DocumentPolicy }
): Promise<WrittenDest> {
  if (isFilesystemMount(destMount)) {
    const onDisk = await writeFsFileBytes(destMount, destRel, bytes, {
      replace: opts.overwrite,
      createOnly: opts.createOnly,
      closedAs: opts.closedAs,
    });
    return { relativePath: destRel, sha256: onDisk.sha256, converted: false, sizeBytes: onDisk.sizeBytes };
  }

  const { storeMountFile } = await import('./store-file');
  const stored = await storeMountFile({
    mountPointId: destMount.id,
    relativePath: destRel,
    data: bytes,
    collisionStrategy: opts.overwrite ? 'overwrite' : 'error-if-exists',
    // A moved file's caption, when it has one; omitted is "no opinion".
    ...(opts.description ? { description: opts.description } : {}),
    closedAs: opts.closedAs,
  });
  logger.debug('Stored bytes in a database-backed store', {
    mountPointId: destMount.id,
    askedFor: destRel,
    storedAt: stored.relativePath,
    kind: stored.kind,
    converted: stored.converted,
    sizeBytes: stored.sizeBytes,
  });
  return {
    relativePath: stored.relativePath,
    sha256: stored.sha256,
    converted: stored.converted,
    sizeBytes: stored.sizeBytes,
    linkId: stored.linkId,
  };
}

/**
 * Remove a move's source once its destination holds the bytes. A
 * database-backed store's file goes through the store's own delete
 * (`deleteDatabaseDocument`: the Inventory title lint, the link with what
 * hangs from it, the delete event), as a delete by the document tools does.
 *
 * Only what was read goes (`seen`, and the caption `sourceInfo` was read with; with
 * `filed`, also only what is still filed so). A
 * source that was saved or captioned since is a `CONFLICT` and stays, and so is one
 * that has gone: whoever deleted or moved it has decided where the file is, and
 * the caller takes its copy back. When this throws, the source has not been removed.
 */
async function deleteAtSource(
  mp: DocMountPoint,
  relativePath: string,
  sourceInfo: Pick<SourceInfo, 'linkId' | 'fileId' | 'indexedPath' | 'heldInDatabase' | 'hasUploadEntry' | 'descriptionUpdatedAt'>,
  seen: SourceSeen,
  filed?: Partial<LinkFiling>,
): Promise<void> {
  const { linkId, descriptionUpdatedAt } = sourceInfo;
  if ('fileId' in seen) {
    if (!linkId) throw sourceGone(relativePath);
    const read: ReadOfLink = { fileId: seen.fileId, descriptionUpdatedAt, ...(filed && { filed }) };
    if (sourceInfo.heldInDatabase) {
      const answer = await changeFolderStoreIndex({
        kind: 'upload-removed',
        linkId,
        file: { mountPointId: mp.id, relativePath: sourceInfo.indexedPath ?? relativePath },
        onlyIf: read,
      });
      if (answer === 'changed') throw sourceChanged(relativePath);
      refreshStatsUnwatched(mp.id);
      return;
    }
    const deleted = await deleteDatabaseDocument(mp.id, relativePath, undefined, { onlyIf: { linkId, ...read } });
    logger.debug('Asked to remove a moved file from its database-backed source', { mountPointId: mp.id, relativePath, deleted });
    if (deleted === 'changed') throw sourceChanged(relativePath);
    if (!deleted) throw sourceGone(relativePath);
    return;
  }
  const abs = await resolveFsEntry(mp, relativePath);
  await assertStoreFolderReachable(mp, relativePath);
  await assertCaptionUnchanged(linkId, descriptionUpdatedAt, relativePath);
  if (filed && !isFiledAs(await filingOf(linkId, relativePath, true), filed)) throw sourceChanged(relativePath);
  const indexedAt = sourceInfo.indexedPath ?? relativePath;
  // Asked again: the file can have become another one between the first look and the copy.
  const uploadGoes = sourceInfo.hasUploadEntry === true && (await findUploadBesideFile(mp, indexedAt)) === null;
  await beforeNameLeaves(mp, abs);
  // The file, which this removes for good: the index then knows it was no rename by another program.
  const freed = await fileWithOneName(abs) ?? undefined;
  await unlinkUnchanged(abs, seen.onDisk);
  if (linkId) {
    logger.debug('Dropping the index entry of a file moved out of a folder-backed store', {
      mountPointId: mp.id, relativePath, indexedAt, freed: freed !== undefined, uploadGoes,
    });
    const file = { mountPointId: mp.id, relativePath: indexedAt };
    // The file is gone from here, and its copy is the only one: a failure now must not have the copy taken back.
    await afterChange('drop the index entry of a file moved out of its store', { mountPointId: mp.id, relativePath, indexedAt }, async () => {
      if (uploadGoes && sourceInfo.fileId) {
        // The upload was the same file, and moved with it. No scan would drop its entry.
        const answer = await changeFolderStoreIndex({
          kind: 'upload-removed', linkId, file, onlyIf: { fileId: sourceInfo.fileId, descriptionUpdatedAt },
        });
        refreshStatsUnwatched(mp.id);
        if (answer !== 'changed') return;
      }
      // Of a file on disk only: an upload that was stored or captioned meanwhile stays.
      await changeFolderStoreIndex({ kind: 'file-removed', linkId, file, freed });
    }, undefined);
  }
}

/**
 * Refuse to remove a file on disk whose caption was written after `seenAt`: it
 * is on the index entry, which goes with the file. An entry that has gone took it along.
 */
async function assertCaptionUnchanged(linkId: string | undefined, seenAt: string | null, relativePath: string): Promise<void> {
  if (!linkId) return;
  const [entry] = await getRepositories().docMountFileLinks.findByIdsWithContentOrThrow([linkId]);
  if (entry && (entry.descriptionUpdatedAt ?? null) !== seenAt) {
    logger.debug('The caption of a file changed while the file was moved; it stays', { linkId, relativePath });
    throw sourceChanged(relativePath);
  }
}

/**
 * Remove whatever is at a path, in either kind of store. A database-backed
 * store's file goes through the store's own delete (`deleteDatabaseDocument`),
 * so the Inventory title lint sees a delete from the browser too. In a folder
 * it is the entry that goes, so one outside the store is refused, before the
 * index is touched. The file goes before its index entry: a disk that refuses the
 * removal then leaves both, and what points at the entry's id still finds it
 * (#1139). A file reached through a linked folder is indexed where it really is,
 * so that entry goes too.
 *
 * An upload whose bytes a folder-backed store keeps in the database has nothing
 * on disk, so it goes even when its path is not in the store on disk (its folder
 * became a link that leaves). When its folder became a link to another folder of
 * the store, what is at the path on disk is another file, with its own entry and
 * uses. In both cases whatever is on disk stays, and the answer is `upload-only`.
 * So it is when `linkId` names an upload that has a file with other bytes at its path:
 * the caller means that entry, and not what the path shows.
 *
 * Without `linkId` the path is what is deleted, and it shows the file on disk. Only
 * that goes, and the answer is `file-only`: the upload, which nobody was shown, is
 * the only copy and stays ({@link findUploadBesideFile}). The path then shows
 * the upload, and a second delete removes it.
 *
 * A file that is not on disk loses only its index entry, but not when it is the
 * store's folder that is not there: that is a `CONFLICT`, and the entry stays
 * ({@link assertStoreFolderReachable}). An upload is deleted all the same.
 *
 * Which of these it is comes from the index, so a failed read of it throws before
 * anything is removed. Once the file has gone from the disk, an index entry that
 * cannot be dropped is no failure of the delete: the answer is `entry-left`, and the
 * next scan drops it. An upload that had the same bytes as the file is another
 * matter, since the path still shows it: that delete throws, and a second one ends it.
 */
export async function deleteAtDest(
  mp: DocMountPoint,
  relativePath: string,
  { linkId }: { linkId?: string } = {},
): Promise<'path-cleared' | 'upload-only' | 'file-only' | 'entry-left'> {
  if (!isFilesystemMount(mp)) {
    const deleted = await deleteDatabaseDocument(mp.id, relativePath);
    logger.debug('Deleted a file in a database-backed store', { mountPointId: mp.id, relativePath, deleted });
    return 'path-cleared';
  }
  const entryAt = (at: string) => withStrictRepositoryFailures(
    () => getRepositories().docMountFileLinks.findByMountPointAndPath(mp.id, at));
  const link = await entryAt(relativePath);
  const isUpload = link?.source === 'database';
  const found = await resolveFsEntry(mp, relativePath).catch((err: unknown) => {
    if (!isUpload) throw err;
    logger.debug('Deleting an upload whose path is not in the store on disk; nothing on disk is removed', {
      mountPointId: mp.id,
      relativePath,
      error: getErrorMessage(err),
    });
    return null;
  });
  // Asked before the unlink, while the entry's own path can still be read.
  const entryRel = found === null ? relativePath : await indexedEntryPathOf(mp, found);
  const isAnotherFile = isUpload && !sameStorePath(entryRel, relativePath);
  if (isAnotherFile) {
    logger.debug('Deleting an upload whose folder is now a link; the file on disk there is another one and stays', {
      mountPointId: mp.id, relativePath, onDisk: entryRel,
    });
  }
  // Asked before the unlink too: afterwards there is nothing to compare.
  const besideFile = isUpload && found !== null && !isAnotherFile && (await findUploadBesideFile(mp, relativePath)) !== null;
  const namesUpload = besideFile && link.id === linkId;
  if (besideFile) {
    logger.debug('Deleting one of two files at a path: an upload, and a file on disk with other bytes', {
      mountPointId: mp.id, relativePath, uploadLinkId: link.id, deletes: namesUpload ? 'upload' : 'file on disk',
    });
  }
  const abs = isAnotherFile || namesUpload ? null : found;
  // Read before the unlink: the folder watcher may drop the entry first, and the
  // index is still to be told which file went (#1169).
  const entryLink = isAnotherFile || sameStorePath(entryRel, relativePath)
    ? null
    : await entryAt(entryRel);
  const dropsEntryLink = entryLink !== null && entryLink.source !== 'database';
  if (abs !== null) await beforeNameLeaves(mp, abs);
  // The file, when this removes it for good: not when its name was already gone, which says nothing of the file.
  let freed = abs === null ? undefined : await fileWithOneName(abs) ?? undefined;
  try {
    if (abs !== null) await fs.unlink(abs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    freed = undefined;
    if (!isUpload) await assertStoreFolderReachable(mp, relativePath);
  }
  if (besideFile && !namesUpload) return 'file-only';
  const dropEntry = (entryId: string, indexedAt: string) => afterChange('drop the index entry of a deleted file', { mountPointId: mp.id, relativePath, indexedAt },
    async () => {
      await changeFolderStoreIndex({ kind: 'file-removed', linkId: entryId, file: { mountPointId: mp.id, relativePath: indexedAt }, freed });
      return true;
    }, false);
  let isDropped = true;
  if (isUpload) {
    // An upload whose bytes the store keeps in the database. At once in the job
    // child too: the job may put a file on disk at the path next (#1131).
    await changeFolderStoreIndex({ kind: 'upload-removed', linkId: link.id, file: { mountPointId: mp.id, relativePath } });
  } else if (link) {
    isDropped = await dropEntry(link.id, relativePath);
  }
  if (dropsEntryLink) {
    logger.debug('Dropping the index entry of a file deleted through a linked folder', {
      mountPointId: mp.id, relativePath, indexedAt: entryRel,
    });
    isDropped = (await dropEntry(entryLink.id, entryRel)) && isDropped;
  }
  if (link || dropsEntryLink) refreshStatsUnwatched(mp.id);
  if (abs === null) return 'upload-only';
  return isDropped ? 'path-cleared' : 'entry-left';
}

/**
 * Recount a folder-backed store after a change its watcher may not see: none is
 * running, or nothing on disk changed. Coalesced per store, so the watcher's
 * own refresh costs nothing extra. Not in the job child: the parent recounts
 * when it makes the index change.
 */
function refreshStatsUnwatched(mountPointId: string): void {
  if (isJobChild()) return;
  getRepositories().docMountPoints.refreshStats(mountPointId).catch((err) => {
    logger.warn('Failed to refresh store stats after a file operation', { mountPointId, error: getErrorMessage(err) });
  });
}

/**
 * Insert a second link row sharing the source's content row, through the
 * database store's own copy (`copyDatabaseFile`: the name check, the
 * Inventory title lint, the chunking).
 *
 * `bindGroup` is what separates `link` from `copy`. Both end up sharing a
 * fileId (the store is content-addressed, so identical bytes always land on
 * one row), but only a linked pair is enrolled in a hard-link group, and only
 * a group survives a write: writing through a grouped link repoints every
 * member, while writing through a merely-deduped copy forks it onto its own
 * content row. Without that distinction a `copy` would inherit edits from its
 * original, and two unrelated files with identical bytes would rewrite each
 * other.
 *
 * Another file at the destination, there before or arrived meanwhile, is the
 * caller's `destTaken`.
 */
async function hardLinkDbToDb(input: {
  sourceMountPointId: string;
  sourceRelativePath: string;
  destMountPointId: string;
  destRelativePath: string;
  bindGroup: boolean;
}, destTaken: (destRel: string) => FileOpError): Promise<string> {
  const linkId = await copyDatabaseFile(
    { mountPointId: input.sourceMountPointId, relativePath: input.sourceRelativePath },
    { mountPointId: input.destMountPointId, relativePath: input.destRelativePath },
    { bindGroup: input.bindGroup },
  ).catch((error: unknown) => {
    // Another file, found late. One that leaves no room (`noRoom`) says itself what is in the way.
    if (!(error instanceof DatabaseStoreError) || error.code !== 'PATH_TAKEN' || error.noRoom) throw error;
    logger.debug('A file arrived at the destination in a database-backed store; nothing was added', {
      destMountPointId: input.destMountPointId, destRelativePath: input.destRelativePath, bindGroup: input.bindGroup,
    });
    throw destTaken(input.destRelativePath);
  });
  logger.debug('Added a link between database-backed stores', {
    linkId,
    destMountPointId: input.destMountPointId,
    destRelativePath: input.destRelativePath,
    bindGroup: input.bindGroup,
  });
  return linkId;
}

/**
 * Re-point a file's link at its new location after the file has moved on disk
 * (`changeFolderStoreIndex`), at once in the job child too (#1116). The
 * document core's rename of a file in a folder-backed store uses it as well,
 * so a rename keeps the link's id, chunks, embeddings, caption and hard-link
 * group. Never for a database-backed store, whose moves are
 * `database-store.ts`'s.
 */
export async function updateLinkLocation(input: {
  linkId: string;
  sourceMountPointId: string;
  sourceRelativePath: string;
  destMountPointId: string;
  destRelativePath: string;
  /** The file at the old path, when the move was a copy that removed it for good (`fileWithOneName`). */
  freed?: string;
  /** For an upload: one that is not as it was read stays where it is, and the answer is `changed`. */
  onlyIf?: ReadOfLink;
}): Promise<'changed' | void> {
  return changeFolderStoreIndex({
    kind: 'file-moved',
    linkId: input.linkId,
    from: { mountPointId: input.sourceMountPointId, relativePath: input.sourceRelativePath },
    to: { mountPointId: input.destMountPointId, relativePath: input.destRelativePath },
    freed: input.freed,
    onlyIf: input.onlyIf,
  });
}

/**
 * Move an upload whose bytes a folder-backed store keeps in the database, there
 * or into another folder-backed store (#1131). Nothing is on disk, so its link
 * row is all that moves ({@link updateLinkLocation}), its id, caption and bytes
 * with it. The new name is held to the rule a database-backed store has
 * (`assertNameSuitsContent`, `UNSUPPORTED`). A path through a linked folder
 * files it where that folder really is, as it does a file on disk (#1135): under
 * the path as typed, the upload would be missing from its folder, and another
 * file could take its place there.
 *
 * `destination-taken`, with nothing moved, when another file has the path, in
 * the index or on disk, or a folder that the store lists has it (one made for
 * uploads is only a row), or when the path only names the upload where it is.
 * A path below another upload is `INVALID_PATH` ({@link assertNoUploadAlong}). A symbolic link holds its path even when it is broken: a
 * delete of the upload would later remove the link. `CONFLICT` when the
 * destination store's folder is not there, because a file at the path could not
 * be seen. The callers have asked the
 * writers' guard, and tell open browsers.
 */
export async function moveHeldUpload(
  input: Parameters<typeof updateLinkLocation>[0],
): Promise<'moved' | 'destination-taken' | 'changed'> {
  assertNameSuitsContent(false, input.sourceRelativePath, input.destRelativePath);
  const destMount = await loadMount(input.destMountPointId);
  await assertStoreFolderReachable(destMount, input.destRelativePath);
  const { docMountFileLinks, docMountFolders } = getRepositories();
  const destRelativePath = await indexedEntryPathAt(destMount, input.destRelativePath);
  const places = [...new Set([destRelativePath, input.destRelativePath])];
  await assertNoUploadAlong(destMount, ...places.map((place) => path.posix.dirname(place)));
  const isHeldAt = async (place: string) => {
    const link = await withStrictRepositoryFailures(() => docMountFileLinks.findByMountPointAndPath(destMount.id, place));
    return (link !== null && link.id !== input.linkId)
      || (await docMountFolders.findByMountPointAndPath(destMount.id, place)) !== null;
  };
  // On a disk that ignores letter case or Unicode form, a file that later takes
  // one of two spellings would hide the upload at the other.
  const heldInAnotherSpelling = async () =>
    (await findUploadHoldingPath(destMount, input.destRelativePath, { exceptLinkId: input.linkId })) !== null;
  const staysPut = input.sourceMountPointId === destMount.id && input.sourceRelativePath === destRelativePath;
  if (staysPut
    || (await isHeldAt(destRelativePath))
    || (places.length > 1 && (await isHeldAt(input.destRelativePath)))
    || (await heldInAnotherSpelling())
    || (await isPathHeld(await resolveFsEntry(destMount, input.destRelativePath)))) {
    logger.debug('The destination of an upload kept in the database is taken; nothing moved', { ...input });
    return 'destination-taken';
  }
  if (await updateLinkLocation({ ...input, destRelativePath }) === 'changed') return 'changed';
  // A file that took the path after the check keeps it, and the row stays put.
  const arrived = await afterChange<{ id: string } | null>('look at the new path of an upload', { linkId: input.linkId, destMountPointId: destMount.id, destRelativePath },
    () => withStrictRepositoryFailures(() => docMountFileLinks.findByMountPointAndPath(destMount.id, destRelativePath)), { id: input.linkId });
  if (arrived?.id !== input.linkId) {
    logger.debug('A file arrived at the destination before an upload was moved there; nothing moved', { ...input });
    return 'destination-taken';
  }
  if (input.sourceMountPointId !== destMount.id) {
    refreshStatsUnwatched(input.sourceMountPointId);
    refreshStatsUnwatched(destMount.id);
  }
  logger.debug('Moved an upload kept in the database by a folder-backed store', { ...input, indexedAt: destRelativePath });
  return 'moved';
}

// ============================================================================
// Public API: writeFile / deleteFile
// ============================================================================

export interface WriteOpts {
  mountPointId: string;
  relativePath: string;
  data: Buffer;
  force?: boolean;
}

export interface WriteResult {
  /** Of the bytes as stored. */
  sha256: string;
  /** True when the store re-encoded a picture: `sha256` is not of the bytes given. */
  converted: boolean;
  sizeBytes: number;
  /** The path they were stored at (a converted image's is renamed). */
  destPath: string;
  mountPointId: string;
}

async function writeFileUnpublished(opts: WriteOpts): Promise<WriteResult> {
  const mp = await loadMount(opts.mountPointId);
  const rel = normaliseRelativePath(opts.relativePath);
  await guardStoreWrite(mp, 'write', { door: 'file-ops.writeFile', relativePath: rel });

  const exists = await destExists(mp, rel);
  if (exists && !opts.force) {
    throw writeDestExists(rel);
  }
  // A forced write replaces the file where it stands, never by deleting it
  // first: a write that then failed (a full disk, a refused folder, the
  // Inventory title lint) lost the original, and one that succeeded minted a
  // new link, dropping the old one's chunks, embeddings, caption and policy.
  if (exists) {
    logger.debug('Overwriting a file in place', { mountPointId: mp.id, relativePath: rel });
  }
  // A database-backed store may keep a picture under another name than the one
  // asked for (`photo.png` as `photo.webp`), and only its pipeline knows which.
  // So `force` goes with the bytes there: judged by the path asked for alone,
  // a forced write over the stored picture was refused (#999).
  const overwrite = isFilesystemMount(mp) ? exists : Boolean(opts.force);
  const written = await writeDestBytes(mp, rel, opts.data, { overwrite, createOnly: !opts.force });
  return {
    sha256: written.sha256,
    converted: written.converted,
    sizeBytes: written.sizeBytes,
    destPath: written.relativePath,
    mountPointId: mp.id,
  };
}

export interface DeleteResult {
  deleted: boolean;
  mountPointId: string;
  path: string;
  /** The file on disk went, and an upload with other bytes that has the same path stayed: the path shows that now. */
  uploadKept?: true;
}

/**
 * Whether there is something at a path for a delete to remove: an index entry,
 * or an entry on disk. A symbolic link counts though it leads nowhere, because
 * the delete is of the link. {@link isAtPath} asks what a link leads to. A path
 * whose folder leaves the store, or leads round in a circle, holds nothing. A
 * failed read of the index throws: a file on record is not "nothing there".
 *
 * @throws FileOpError('INVALID_PATH') for a link that may not be deleted: it
 *   leads out of the store or round in a circle, or is itself outside the store
 */
async function isThereToDelete(mp: DocMountPoint, relativePath: string): Promise<boolean> {
  if (await withStrictRepositoryFailures(() => getRepositories().docMountFileLinks.findByMountPointAndPath(mp.id, relativePath))) return true;
  return isThereOnDisk(mp, relativePath);
}

/** {@link isThereToDelete} without the index: whether the store's folder holds an entry at the path, a broken link included. */
async function isThereOnDisk(mp: DocMountPoint, relativePath: string): Promise<boolean> {
  if (!isFilesystemMount(mp) || !mp.basePath) return false;
  try {
    resolveFsAbsolute(mp, relativePath);
  } catch (err) {
    if (!(err instanceof FileOpError) || (await isLinkInStore(mp, relativePath))) throw err;
    logger.debug('A path to delete is in a folder that leads nowhere in the store; nothing is there', { mountPointId: mp.id, relativePath });
    return false;
  }
  const onDisk = await entryIsThere(await resolveFsEntry(mp, relativePath)).catch(async (err: unknown) => {
    // A store's folder that may not be read is the CONFLICT that says so.
    if (!(err instanceof FileOpError)) await assertStoreFolderReachable(mp, relativePath);
    throw err;
  });
  logger.debug('Asked the disk whether an entry is at a path to delete', { mountPointId: mp.id, relativePath, onDisk });
  return onDisk;
}

/** Whether the store's folder itself holds an entry at a path that leads nowhere in the store: only a link does that. */
async function isLinkInStore(mp: DocMountPoint, relativePath: string): Promise<boolean> {
  try {
    const { entryPath, inside } = await locateEntry(mp.basePath, path.join(mp.basePath, relativePath));
    return inside && (await entryIsThere(entryPath));
  } catch (err) {
    if (!leadsNowhere(err)) throw err;
    return false;
  }
}

async function deleteFileUnpublished(input: {
  mountPointId: string;
  relativePath: string;
  linkId?: string;
}): Promise<DeleteResult> {
  const mp = await loadMount(input.mountPointId);
  const rel = normaliseRelativePath(input.relativePath);
  await guardStoreWrite(mp, 'delete', { door: 'file-ops.deleteFile', relativePath: rel });
  const existed = await isThereToDelete(mp, rel);
  if (!existed) {
    // With the store's folder away, everything in it reads as missing (#1148).
    if (isFilesystemMount(mp)) await assertStoreFolderReachable(mp, rel);
    return { deleted: false, mountPointId: mp.id, path: rel };
  }
  const outcome = await deleteAtDest(mp, rel, { linkId: input.linkId });
  // Verify the path is actually gone. After `upload-only`, a file seen at the
  // path is another one, which was never this delete's to remove.
  // After `file-only` the entry is the upload's, and after `entry-left` one of a
  // file that has gone, so only the disk is asked. A look that fails is no sign
  // that the file is still there.
  const stillThere = await afterChange('look whether a deleted file has gone', { mountPointId: mp.id, relativePath: rel, outcome }, async () => {
    if (outcome === 'file-only' || outcome === 'entry-left') return isThereOnDisk(mp, rel);
    if (outcome === 'path-cleared') return isThereToDelete(mp, rel);
    return (await withStrictRepositoryFailures(() => getRepositories().docMountFileLinks.findByMountPointAndPath(mp.id, rel))) !== null;
  }, false);
  if (stillThere) {
    throw new FileOpError(
      `Path still present after delete: ${rel}`,
      'VERIFY_FAILED'
    );
  }
  return { deleted: true, mountPointId: mp.id, path: rel, ...(outcome === 'file-only' ? { uploadKept: true as const } : {}) };
}

// ============================================================================
// Published entry points — every file op tells open browsers which stores
// changed (`publishMountChange`, a realtime hint carrying no data).
// ============================================================================

function publishBoth(result: { sourceMountPointId: string; destMountPointId: string }): void {
  publishMountChange(result.destMountPointId);
  if (result.sourceMountPointId !== result.destMountPointId) publishMountChange(result.sourceMountPointId);
}

/** `onCopied` is told what was made, for a caller that may have to take it back ({@link takeCopyBack}). */
export async function copyFile(opts: CopyOpts, onCopied?: (copy: MadeCopy) => void): Promise<FileOpResult> {
  const { result, made } = await copyFileUnpublished(opts, onCopied !== undefined);
  if (made) onCopied?.(made);
  publishMountChange(result.destMountPointId);
  return result;
}

/**
 * Keep open documents in step with a move, as the doc tools' and the folder
 * moves already do: a document open in a chat's Document Mode kept its old
 * path, failed on its next read, and its next autosave wrote the old path back
 * as a second file. Rows are found by the store the file left; a move into
 * another store re-addresses them to the store it arrived in (#399), so the
 * open document names the new store and path. `before` is where the open
 * documents were before the move (`openDocumentsBeforeMove`), so one open
 * through a linked folder follows too (#1141). Best-effort (the sweep logs and
 * swallows its own failures). Loaded lazily: the document core sits above
 * this module.
 */
async function sweepOpenDocumentsAfterMove(result: FileOpResult, before: OpenBeforeMove): Promise<void> {
  const from = await readOr(null, () => getRepositories().docMountPoints.findById(result.sourceMountPointId), 'the file is moved; its old store goes by its id');
  const crossStore = result.sourceMountPointId !== result.destMountPointId;
  const { sweepChatDocumentsAfterMove } = await import('@/lib/documents/core');
  const swept = await sweepChatDocumentsAfterMove({
    scope: 'document_store',
    mountPoint: from?.name ?? result.sourceMountPointId,
    mountPointId: result.sourceMountPointId,
    oldFilePath: result.sourcePath,
    newFilePath: result.destPath,
    before,
    ...(crossStore ? { newMountPointId: result.destMountPointId } : {}),
  });
  logger.debug('Swept open documents after a store-browser file move', {
    sourceMountPointId: result.sourceMountPointId,
    destMountPointId: result.destMountPointId,
    fromPath: result.sourcePath,
    toPath: result.destPath,
    rowsUpdated: swept,
  });
}

/** Where the open documents are before a move. `shared` is for the files of one folder's move. */
async function openDocumentsOf(opts: MoveOpts, shared?: SweepLookups): Promise<OpenBeforeMove> {
  const { openDocumentsBeforeMove } = await import('@/lib/documents/core');
  return openDocumentsBeforeMove({
    scope: 'document_store',
    mountPoint: opts.sourceMountPointId,
    mountPointId: opts.sourceMountPointId,
    filePath: normaliseRelativePath(opts.sourcePath),
  }, { shared });
}

/**
 * Move several files between a folder-backed and a database-backed store as one:
 * every file is copied before the first source is removed, so a file that cannot
 * be moved leaves all the sources as they were, with their entries, captions and
 * the way each is stored. Moving the earlier ones back could not do that.
 *
 * A source that cannot be removed, or was saved again since it was copied, ends the move there. The files already moved
 * stay at the destination, and the error names them; the copies of the others go.
 */
export async function moveFilesBetweenStorage(moves: readonly MoveOpts[]): Promise<FileOpResult[]> {
  const copies: Array<{ plan: PlannedMove; before: OpenBeforeMove } & Awaited<ReturnType<typeof copyToMoveDestination>>> = [];
  const shared: SweepLookups = { links: new Map() };
  const removeCopies = async (from: number, cause: unknown): Promise<unknown> => {
    const left: LeftBehind[] = [];
    for (const { made } of copies.slice(from)) {
      const stays = await takeCopyBack(made);
      if (stays) left.push(stays);
    }
    return copies.length === 0 ? cause : withLeftBehind(cause, 'copied', copies[0].plan.destMount, left);
  };
  try {
    for (const move of moves) {
      const plan = await planMove(move);
      copies.push({ plan, before: await openDocumentsOf(move, shared), ...(await copyToMoveDestination(plan)) });
    }
  } catch (err) {
    logger.warn('A file could not be moved to another store; the copies made before it are removed', {
      copied: copies.length, of: moves.length, error: getErrorMessage(err),
    });
    throw await removeCopies(0, err);
  }
  logger.debug('Copied every file of a move between stores; removing the sources', { files: copies.length });

  const results: FileOpResult[] = [];
  for (const { plan, before, sourceSha, seen, written } of copies) {
    try {
      await deleteAtSource(plan.sourceMount, plan.sourceRel, plan.sourceInfo, seen);
    } catch (err) {
      logger.warn('A source could not be removed after its copy to another store', {
        sourceMountPointId: plan.sourceMount.id, sourcePath: plan.sourceRel, moved: results.length, error: getErrorMessage(err),
      });
      if (results.length === 0) throw await removeCopies(0, err);
      throw await removeCopies(results.length, new FileOpError(
        `${plan.sourceRel} was changed during the move or could not be removed from its store, so it and the files after it were not moved. `
        + `These had been moved already and are now in the other store: ${results.map((result) => result.destPath).join(', ')}.`,
        'CONFLICT',
      ));
    }
    const result = moveResult(plan, 'byte-copy', sourceSha, written);
    results.push(result);
    await sweepOpenDocumentsAfterMove(result, before);
  }
  if (results.length > 0) publishBoth(results[0]);
  return results;
}

/** `onMoved` is told what the file is known by at its destination, for a caller that may have to undo the move ({@link putFileBack}). */
export async function moveFile(
  opts: MoveOpts,
  { shared, back, onMoved }: { shared?: SweepLookups; back?: MovedAs; onMoved?: (result: FileOpResult, as: MovedAs) => void } = {},
): Promise<FileOpResult> {
  const before = await openDocumentsOf(opts, shared);
  const { result, as } = await moveFileUnpublished(opts, { back, track: onMoved !== undefined });
  if (as) onMoved?.(result, as);
  await sweepOpenDocumentsAfterMove(result, before);
  publishBoth(result);
  return result;
}

/**
 * Undo a move: the file goes where it was, while it is still what the move left
 * (`as`). One that has been saved, captioned, tagged, filed, moved or deleted since is
 * left alone. Answers what became of a file that did not go back as it was, by the path
 * it has now, or null for one that did. Never throws.
 *
 * In a database the question and the move are one transaction. On disk they are not: a
 * save between them goes back with the file, so the bytes are read again afterwards.
 */
export async function putFileBack({ sourceMountPointId, sourcePath, destMountPointId, destPath }: FileOpResult, as: MovedAs): Promise<LeftBehind | null> {
  const where = { destMountPointId, destPath, sourceMountPointId, sourcePath };
  let back: FileOpResult;
  try {
    back = await moveFile({ sourceMountPointId: destMountPointId, sourcePath: destPath, destMountPointId: sourceMountPointId, destPath: sourcePath }, { back: as });
  } catch (err) {
    if (err instanceof SourceChangedError || (err instanceof FileOpError && err.code === 'SOURCE_NOT_FOUND')) {
      logger.warn('A file that a failed move had moved is not what it was, and stays', { ...where, error: err.message });
      return staysBehind('changed', as);
    }
    logger.error('Could not move a file back after a failed folder move', { ...where, error: getErrorMessage(err) });
    return staysBehind('failed', as);
  }
  const isAsItWas = back.destSha256 === as.sha256 && (as.fileId !== null
    || await afterChange('look at what is filed with a file that was put back', where, async () => isFiledAs(await filingOf(as.linkId, sourcePath, true), as.filed), true));
  if (isAsItWas) return null;
  logger.warn('A file changed while a failed move put it back', where);
  const store = await storeNow(sourceMountPointId, null);
  return { why: 'altered', file: { path: sourcePath, store: store?.name } };
}

export async function linkFile(opts: MoveOpts): Promise<FileOpResult> {
  const result = await linkFileUnpublished(opts);
  publishBoth(result);
  return result;
}

export async function writeFile(opts: WriteOpts): Promise<WriteResult> {
  const result = await writeFileUnpublished(opts);
  publishMountChange(opts.mountPointId);
  return result;
}

/**
 * Delete the file at a path. Where a file on disk and an upload with other bytes
 * both have it, that is the one the path shows, the file on disk, and `uploadKept`
 * says that the upload is still there. A caller that goes by a file's link, and not
 * by its path, passes `linkId`: the upload it names is then the one that goes, and
 * the file on disk stays.
 */
export async function deleteFile(input: { mountPointId: string; relativePath: string; linkId?: string }): Promise<DeleteResult> {
  const result = await deleteFileUnpublished(input);
  if (result.deleted) publishMountChange(result.mountPointId);
  return result;
}
