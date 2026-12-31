/**
 * Writing a document, creating a blank one, and the one refresh every write
 * into a store is followed by.
 *
 * @module lib/documents/core/write
 */

import { logger } from '@/lib/logger';
import { writeFileWithMtimeCheck, reindexSingleFile, type ResolvedPath } from '@/lib/doc-edit';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';
import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { assertNoUploadAbove, uploadUnderWrite } from '@/lib/mount-index/indexed-place';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { isNameTakenError } from '@/lib/mount-index/database-store-error';
import { flagsToClose } from '@/lib/mount-index/hard-link-names';
import type { DocumentPolicy } from '@/lib/doc-edit/document-policy';
import { getErrorMessage } from '@/lib/error-utils';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { DocumentConflictError } from './errors';
import { documentExists, encodingRefusal, heldInAnotherEncoding, pathTaken, takenByOtherSpelling, uploadHoldingPath } from './read';
import { guardDocumentWrite, type DocumentWriteOptions } from './store-guard';
import { runDetached } from '@/lib/process/stoppable-runs';
import { isJobChild } from '@/lib/process/runtime';

/**
 * The mtime precondition failure as minted by the three store writers
 * (`writeFileWithMtimeCheck` on disk, the database store, the mount-index
 * file store) — recognised by message, since two of them throw plain Errors —
 * or the database store's `CONFLICT`, which it also gives an edit whose
 * document was deleted or moved after it was read (#1007).
 *
 * Another `CONFLICT` of the disk writer (`writeOverFile`) is none: its message says
 * what became of the file, and can name the only copy of the old text. It goes to
 * whoever saved as it is.
 */
function isWriteConflict(error: unknown): boolean {
  if ((error as { code?: unknown } | null)?.code === 'CONFLICT' && !(error instanceof FileOpError)) return true;
  const message = getErrorMessage(error);
  return message.includes('mtime mismatch') || message.includes('modified by another process');
}

/**
 * A create-only write (or a move on disk) that found something at the path: the disk writer's
 * `PathResolutionError` and the database store's `DatabaseStoreError` both
 * carry the code `PATH_TAKEN`. Not a path below a file, which has the code as well:
 * nothing is there, and the refusal says why nothing can be.
 */
export const isPathTakenError = isNameTakenError;

/**
 * Whether chunking a just-written document is the store writer's business,
 * not the core's.
 *
 * A database-store write goes to `writeDatabaseDocument`, and what happens to
 * the chunks is decided there (`lib/mount-index/post-write-reindex.ts`):
 *
 *  - in the parent process it awaits `reindexAfterDatabaseWrite` before it
 *    returns, so the document's chunks and every hard-link sibling's are
 *    rebuilt by then, and a second pass would only delete and rebuild them;
 *  - in the forked job child the write is buffered, and the link is left at
 *    `chunkCount = 0`. A re-chunk there reads the revision the write is about
 *    to replace. It would buffer index rows built from that revision, and
 *    the parent would apply them on top of the new link. The parent builds
 *    the chunks itself once the job's batch has committed
 *    (`rechunkDocumentsAfterCommit` in the job dispatcher).
 *
 * A write to disk is on disk at once in either process, and nothing has
 * chunked it. In the job child it is the parent that does
 * ({@link indexAtOnce}).
 */
function storeWriterOwnsChunking(resolved: ResolvedPath): boolean {
  return resolved.mountType === 'database';
}

/**
 * Index a file just written on disk before going on: the file, its hard-linked
 * names, the embedding jobs and the store's stats. For two writes:
 *
 *  - one in the job child, where the parent does it. Chunks made here would be
 *    buffered until the job ends and then replace the ones the store's watcher
 *    had made from the disk meanwhile (#1121). No response is held up in a job,
 *    and its next step on the file (a move, a delete) then finds the index
 *    entry settled;
 *  - one of a text that is closed to characters under a name that does not say
 *    so (`closedAs`). Only its entry's flags can, so it has one at once.
 *
 * A failure is logged, not thrown: such a text was closed before it was put there
 * ({@link closeBeforeWrite}).
 */
async function indexAtOnce(
  mountPointId: string,
  relativePath: string,
  { closedAs, overUpload = false }: { closedAs?: DocumentPolicy; overUpload?: boolean },
): Promise<void> {
  logger.debug('afterDocumentWrite: indexing a file on disk at once', { mountPointId, relativePath, closed: !!closedAs, overUpload });
  try {
    const { changeFolderStoreIndex } = await import('@/lib/mount-index/folder-store-index');
    await changeFolderStoreIndex({
      kind: 'file-written', file: { mountPointId, relativePath }, ...(overUpload ? { overUpload } : {}), ...(closedAs ? { closedAs } : {}),
    });
    if (!isJobChild()) await getRepositories().docMountPoints.refreshStats(mountPointId);
  } catch (err) {
    logger.warn('Could not index a file at once after a document write', {
      mountPointId,
      path: relativePath,
      error: getErrorMessage(err),
    });
  }
}

/**
 * Close the path of a new file on disk before its text is there, when `closedAs`
 * closes it (`closeBeforeArrival`). Answers what takes that back. A database store
 * makes the document closed in the write itself.
 */
async function closeBeforeWrite(resolved: ResolvedPath, content: string, closedAs?: DocumentPolicy): Promise<(leftAt?: string) => Promise<void>> {
  const { mountPointId } = resolved;
  const store = closedAs && mountPointId && resolved.mountType !== 'database'
    ? await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(mountPointId)) : null;
  if (!store) return async () => undefined;
  const { closeBeforeArrival } = await import('@/lib/mount-index/folder-store-index');
  const bytes = Buffer.from(content, 'utf-8');
  return closeBeforeArrival(store, resolved.relativePath, { sha256: sha256OfBuffer(bytes), sizeBytes: bytes.length }, closedAs);
}

/**
 * Where to index a file on disk that was just written. Through a symbolic link,
 * at the end of the path or as a folder along it, that is the file it leads to:
 * scans skip links, so an entry under the path as typed would list the file
 * twice and leave its own entry behind (`settleWrittenPlace`, #1135). The disk
 * spells such a path otherwise (`diskRelativePath`), so no other path asks.
 */
async function placeToIndex(
  mountPointId: string,
  resolved: ResolvedPath,
): Promise<Pick<ResolvedPath, 'relativePath' | 'absolutePath'>> {
  if (resolved.diskRelativePath === undefined && resolved.entryPath === undefined) return resolved;
  const store = await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(mountPointId));
  if (!store) return resolved;
  const { settleWrittenPlace } = await import('@/lib/mount-index/folder-store-index');
  const place = await settleWrittenPlace(store, resolved.relativePath);
  return place.elsewhere ? place : resolved;
}

/**
 * Re-index, embed and refresh store stats after a write lands in a store.
 * Fire-and-forget: the caller's response never waits on it, and a failure is
 * logged, not thrown. The returned promise waits only for a file on disk that
 * was written in the job child, or that `closedAs` closes ({@link indexAtOnce}).
 *
 * The gate is `mountPointId`, not `scope`: a `scope: 'project'` write into a
 * project's official store needs the same chunk/embed pass as a
 * `document_store` write, or the file is invisible to search until the next
 * periodic scan (#133). Legacy filesystem-only project paths carry no
 * `mountPointId` and are left alone. Hard-linked siblings share the bytes
 * and get their own chunk sets rebuilt.
 *
 * A database store's chunks are its writer's to build
 * ({@link storeWriterOwnsChunking}); the re-chunk is not run here for one, and
 * only the embedding jobs and the stats refresh follow. The rule is decided
 * here, not by the caller, so no caller can ask for the pass that would be
 * wrong.
 *
 * `overUpload`: the write was of an upload the store kept in the database
 * ({@link replacesHeldUpload}), so the file takes the upload's entry.
 */
export async function afterDocumentWrite(
  resolved: ResolvedPath,
  { closedAs, overUpload = false }: { closedAs?: DocumentPolicy; overUpload?: boolean } = {},
): Promise<void> {
  const mountPointId = resolved.mountPointId;
  if (!mountPointId) return;
  const writerChunks = storeWriterOwnsChunking(resolved);
  const closes = Object.keys(flagsToClose(resolved.relativePath, closedAs)).length > 0;
  if (!writerChunks && (closes || isJobChild())) {
    return indexAtOnce(mountPointId, resolved.relativePath, { closedAs: closes ? closedAs : undefined, overUpload });
  }
  logger.debug('afterDocumentWrite: scheduling store refresh', {
    mountPointId,
    relativePath: resolved.relativePath,
    rechunk: !writerChunks,
  });
  runDetached('document-reindex', async () => {
    try {
      if (!writerChunks) {
        const { relativePath, absolutePath } = await placeToIndex(mountPointId, resolved);
        await reindexSingleFile(mountPointId, relativePath, absolutePath, ...(overUpload ? [{ overUpload }] : []));
        const { reindexLinkGroupSiblings } = await import('@/lib/mount-index/link-groups');
        await reindexLinkGroupSiblings(mountPointId, relativePath);
      }
      await Promise.all([
        enqueueEmbeddingJobsForMountPoint(mountPointId),
        getRepositories().docMountPoints.refreshStats(mountPointId),
      ]);
    } catch (err) {
      logger.warn('Background re-index, embedding, or stats refresh failed after a document write', {
        mountPointId,
        path: resolved.relativePath,
        error: getErrorMessage(err),
      });
    }
  });
}

/**
 * Refuse to put a file below an upload whose bytes a folder-backed store keeps
 * in the database: the folder made for it would hide the upload (#1144). Asked
 * before a write or a move makes the parent folder. A path in a database-backed
 * store, or in none, has nothing to ask.
 *
 * Nor is a new file put at an upload's accented name in other letter case or
 * Unicode form: on a disk that takes the two names for one, the file would hide
 * the upload. A write over the upload by its own name, or over a file that is on
 * disk already, is let through.
 *
 * @throws FileOpError('INVALID_PATH') below an upload
 * @throws FileOpError('DEST_EXISTS') at another spelling of an upload's name
 */
export async function assertRoomForFile(resolved: ResolvedPath): Promise<void> {
  if (!resolved.mountPointId || resolved.mountType === 'database') return;
  const { mountPointId } = resolved;
  const store = await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(mountPointId));
  if (!store) return;
  await assertNoUploadAbove(store, resolved.relativePath);
  const taken = await takenByOtherSpelling(resolved);
  if (taken) throw new FileOpError(taken, 'DEST_EXISTS');
}

/**
 * Write a document's content, with the mtime precondition when
 * `expectedMtime` is given, then {@link afterDocumentWrite} — which re-chunks
 * only a write to disk ({@link storeWriterOwnsChunking}). A stale
 * mtime surfaces as a {@link DocumentConflictError} carrying the writer's
 * message; an edit that passes one passes `mergeBase` too, for the write the
 * job child only buffers. Creates parent folders (disk) or folder rows (database) as needed.
 * Refused, before anything is written, when the store is being converted or
 * is disabled ({@link guardDocumentWrite}), and when the file there is not
 * valid UTF-8 (`DocumentEncodingError`): whatever text the caller holds was
 * read from it with replacement characters, or not read at all. A path below an
 * upload is refused too ({@link assertRoomForFile}).
 */
export async function writeDocument(
  resolved: ResolvedPath,
  content: string,
  expectedMtime?: number,
  opts: DocumentWriteOptions = {},
): Promise<{ mtime: number }> {
  await guardDocumentWrite(resolved, 'write', 'writeDocument', opts);
  if (await heldInAnotherEncoding(resolved)) throw encodingRefusal(resolved, 'writeDocument');
  return writeThroughStore(resolved, content, expectedMtime, null, opts.mergeBase);
}

/**
 * Whether a write is of an upload the store keeps in the database, whose entry is
 * then the new file's: nothing is on disk at the path, or a file with the same
 * bytes, for which the entry stands too. With another file there it is that file
 * that was read and is written, and the upload keeps its entry and its bytes. The
 * one rule for every write by Quilltap (`uploadUnderWrite`), asked before the write.
 *
 * @throws a failed read of the store or of the index
 */
async function replacesHeldUpload(resolved: ResolvedPath): Promise<boolean> {
  if (!resolved.mountPointId || resolved.mountType === 'database') return false;
  const { mountPointId } = resolved;
  const store = await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(mountPointId));
  return store !== null && (await uploadUnderWrite(store, resolved.relativePath, { followsLink: true })) === 'replaced';
}

/**
 * The write itself, after the guard: the store's writer, the conflict
 * mapping and the refresh. `create` is {@link createDocument}'s and
 * {@link ensureDocument}'s alone, and makes the write create-only.
 */
async function writeThroughStore(
  resolved: ResolvedPath,
  content: string,
  expectedMtime: number | undefined,
  create: CreateDocumentOptions | null,
  mergeBase?: string | null,
): Promise<{ mtime: number }> {
  await assertRoomForFile(resolved);
  const closing = flagsToClose(resolved.relativePath, create?.closedAs);
  const undoClosure = await closeBeforeWrite(resolved, content, create?.closedAs);
  // A new document takes the place of nothing, an upload that came meanwhile included.
  const overUpload = !create && await replacesHeldUpload(resolved);
  let mtime: number;
  try {
    ({ mtime } = create
      ? await writeFileWithMtimeCheck(resolved, content, expectedMtime, {
        createOnly: true,
        ...(create.neverReplace ? { neverReplace: true } : {}),
        ...(create.announced ? { announced: true } : {}),
        ...(Object.keys(closing).length > 0 ? { linkFacts: closing } : {}),
      })
      : mergeBase !== undefined
        ? await writeFileWithMtimeCheck(resolved, content, expectedMtime, { mergeBase })
        : await writeFileWithMtimeCheck(resolved, content, expectedMtime));
  } catch (error) {
    await undoClosure(isPathTakenError(error) ? undefined : resolved.absolutePath);
    if (isWriteConflict(error)) {
      logger.debug('writeDocument: the document changed or went after it was read', {
        relativePath: resolved.relativePath,
        mountPointId: resolved.mountPointId,
        error: getErrorMessage(error),
      });
      throw new DocumentConflictError(getErrorMessage(error));
    }
    throw error;
  }
  logger.debug('writeDocument: wrote document', {
    relativePath: resolved.relativePath,
    mountPointId: resolved.mountPointId,
    bytes: content.length,
  });
  await afterDocumentWrite(resolved, { closedAs: create?.closedAs, overUpload });
  return { mtime };
}

/** What a caller that makes a new document may ask beside {@link DocumentWriteOptions}. */
export interface CreateDocumentOptions extends DocumentWriteOptions {
  /**
   * For a caller that promises never to overwrite, and announces what it made
   * (`doc_copy_file`, #1101; a new blank from `doc_open_document`, #1111). It
   * matters only to a create buffered in the job child. The parent then keeps
   * whatever file it finds at the path, one the same job put there included,
   * where a plain create replaces the job's own; and it always tells the chat,
   * where a plain blank create is dropped in silence.
   */
  neverReplace?: boolean;
  /**
   * For a caller that tells the chat what it made, a blank document included
   * (`doc_write_file`, #1111). Like `neverReplace` it matters only to a create
   * buffered in the job child, and has the parent always tell of a refusal and
   * refuse the job's later edits of the document with it. Unlike
   * `neverReplace`, a file the same job put at the path is still replaced.
   */
  announced?: boolean;
  /**
   * What closed the file the text comes from (`closingPolicyOf`,
   * `lib/mount-index/file-ops.ts`): the new document's entry is made closed,
   * where its own name would not have the text read for frontmatter.
   */
  closedAs?: DocumentPolicy;
}

/**
 * Create a document with `content` where nothing is, through the same store
 * writer as {@link writeDocument} (never raw `fs`), so a database store gets a
 * document row and every store its refresh.
 * `created: false` means something was already there (a document, a folder or
 * an uploaded blob, {@link heldAgainstCreate}) and was left untouched. The
 * write is create-only: a file that takes the path after the
 * {@link heldAgainstCreate} check is kept, never written over, and the answer
 * is `created: false`. In the job child a database store's write is only
 * buffered, so the answer there can be `created: true` for a path taken
 * meanwhile; the parent still leaves that file alone, and says so in the job's
 * chat when the new document had any content to lose (#1090) or was made with
 * `neverReplace` or `announced`. Refused outright when the store is being
 * converted or is disabled ({@link guardDocumentWrite}).
 */
export async function createDocument(
  resolved: ResolvedPath,
  content: string,
  opts: CreateDocumentOptions = {},
): Promise<{ created: true; mtime: number } | { created: false }> {
  await guardDocumentWrite(resolved, 'write', 'createDocument', opts);
  return createThroughStore(resolved, content, 'createDocument', opts);
}

/** Make sure a document exists at the path: {@link createDocument}, blank. */
export async function ensureDocument(
  resolved: ResolvedPath,
  opts: CreateDocumentOptions = {},
): Promise<{ created: true; mtime: number } | { created: false }> {
  await guardDocumentWrite(resolved, 'write', 'ensureDocument', opts);
  return createThroughStore(resolved, '', 'ensureDocument', opts);
}

/**
 * Whether something is at the path that a new document must not replace.
 *
 * In a database store that is {@link pathTaken}. In a folder-backed store the
 * disk holds the documents, and a document's link row with no file behind it is
 * only the index being behind: the file was moved or deleted outside Quilltap.
 * Such a row does not hold the path (#1090). An
 * upload's does, since its bytes are in the database ({@link documentExists}),
 * one reached through a linked folder too, and one whose accented name is this
 * one in another spelling ({@link uploadHoldingPath}).
 * A move or a copy still asks {@link pathTaken}: a moved link needs a path no
 * other row has.
 */
async function heldAgainstCreate(resolved: ResolvedPath): Promise<boolean> {
  if (resolved.mountType === 'database') return pathTaken(resolved);
  return (await documentExists(resolved)) || (await uploadHoldingPath(resolved)) !== null;
}

/** The creation itself, after the guard. */
async function createThroughStore(
  resolved: ResolvedPath,
  content: string,
  door: 'createDocument' | 'ensureDocument',
  opts: CreateDocumentOptions,
): Promise<{ created: true; mtime: number } | { created: false }> {
  const where = { relativePath: resolved.relativePath, mountPointId: resolved.mountPointId };
  if (await heldAgainstCreate(resolved)) {
    logger.debug(`${door}: the path is taken; nothing created`, where);
    return { created: false };
  }
  let mtime: number;
  try {
    ({ mtime } = await writeThroughStore(resolved, content, undefined, opts));
  } catch (error) {
    if (isPathTakenError(error)) {
      logger.debug(`${door}: the path was taken while the document was being made; nothing created`, where);
      return { created: false };
    }
    throw error;
  }
  logger.debug(`${door}: created a document`, { ...where, bytes: content.length });
  return { created: true, mtime };
}
