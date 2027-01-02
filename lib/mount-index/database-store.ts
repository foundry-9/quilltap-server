/**
 * Database-backed Document Store operations
 *
 * For mount points with mountType === 'database', document bytes live in
 * doc_mount_documents inside quilltap-mount-index.db — there is no
 * filesystem path. This module implements the same create/read/update/
 * delete/move/list operations that the filesystem path-resolver offers,
 * but routed through repositories.
 *
 * Each mutation:
 *   1. Updates the doc_mount_documents row (the source of truth).
 *   2. Keeps the mirror doc_mount_files row in sync so scan/search/
 *      embedding code continues to treat the store uniformly.
 *   3. Emits a db-store-events event so the watcher triggers an
 *      embedding re-index — what a filesystem store's watcher does when a
 *      file on disk changes.
 */

import path from 'path';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { sha256OfString } from '@/lib/utils/sha256';
import type { DeletedLink, FolderTreeMove, ReadOfLink, ReadOfLinkAt, RemovedFileOrigin } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { getRepositories } from '@/lib/repositories/locator';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import type { DocMountFile, DocMountFileLinkWithContent, DocMountPoint } from '@/lib/schemas/mount-index.types';
import {
  emitDocumentDeleted,
  emitDocumentMoved,
  emitDocumentWritten,
} from './db-store-events';
import { detectNativeText, isExtractableBlobPath, isValidUtf8, normaliseRelativePath as normaliseSharedRelativePath, svgFitsAsTextDocument } from './path-utils';
import { isSvgFilePath } from './text-file-types';
import { reindexAfterDatabaseWrite } from './post-write-reindex';
import { foldStorePath, isInsideStoreFolder, sameStorePath } from './store-path-fold';
import { inventoryWritesAreLinted, isTitleLintFolder, isTitleLintPath } from '@/lib/inventory/lint-scope';
import type { InventoryDocumentChange } from '@/lib/inventory/title-lint-documents';
import { guardStoreWriteById } from './store-write-guard';
import { assertRoomToSave, assertRoomInStore, ensureFolder, ensureFolderPath, folderHasContents, noRoomError } from './folder-paths';
import { afterChange } from './after-change';
import { DatabaseStoreError } from './database-store-error';
import type { StoreWriteVerb } from './capabilities';
import { linkedStoreShutError } from './file-op-error';
import { sourceChanged } from './move-file-on-disk';
import { getErrorMessage } from '@/lib/error-utils';
import { isJobChild } from '@/lib/process/runtime';
import { yieldToEventLoop } from '@/lib/utils/sleep';

const logger = createServiceLogger('MountIndex:DatabaseStore');

/**
 * The Inventory title lint at the document layer: every write, delete or move
 * of an `Inventory/*.json` or `Tools/*.tool.json` file — whoever's hands made
 * it — is linted before it lands (a refusal throws), and the returned function
 * writes the lint's rows once it has. Writes from the Inventory mutations,
 * which lint for themselves, pass straight through. Loaded lazily: the lint
 * reaches back into this module through the Inventory's own writers.
 */
async function lintInventoryChange(change: InventoryDocumentChange): Promise<() => void> {
  if (inventoryWritesAreLinted()) return () => undefined;
  const relevant =
    change.kind === 'move-folder'
      ? isTitleLintFolder(change.fromPath) || isTitleLintFolder(change.toPath)
      : (change.kind === 'move' ? [change.fromPath, change.toPath] : [change.relativePath]).some(isTitleLintPath);
  if (!relevant) return () => undefined;
  const { lintInventoryDocumentChange } = await import('@/lib/inventory/title-lint-documents');
  return lintInventoryDocumentChange(change);
}

/**
 * The writers' guard at this module's doors (#424, #1507): no write, delete,
 * move, copy or folder change in a store that is being converted, since a
 * conversion has already read (or is about to release) what the write would
 * change, nor in one that is switched off, whoever's the write is. These doors
 * sit beneath everything Quilltap keeps in a store (a character's vault files,
 * scenarios, summaries, mail, the Inventory), so no such writer has to ask.
 */
async function guardDatabaseStoreWrite(
  mountPointId: string,
  verb: StoreWriteVerb,
  door: string,
  relativePath: string,
): Promise<void> {
  await guardStoreWriteById(mountPointId, verb, {
    door: `database-store.${door}`,
    relativePath,
  });
}

/**
 * The same for the other names of a hard link: new bytes go to every name, and
 * one of them may be in a store that takes no write. For whoever has to know
 * before the write. `linkDocumentContent` asks inside its own transaction, which is
 * too late for a tool in the job child, where the write is only buffered, and for
 * a writer of several documents ({@link guardDocumentWrites}).
 */
async function guardLinkedNames(mountPointId: string, relativePath: string, contentSha256: string): Promise<void> {
  const shut = await getRepositories().docMountFileLinks.findShutStoreOfHardLink(mountPointId, relativePath, contentSha256);
  if (!shut) return;
  logger.debug('Refused a write that a hard link would carry into a store that takes none', {
    mountPointId, relativePath, otherMountPointId: shut.mountPointId, otherPath: shut.relativePath, why: shut.why,
  });
  throw linkedStoreShutError(relativePath, shut.relativePath, shut.why);
}

/** A document that a writer of several is about to save. Without `content`, its text is taken to change. */
export interface DocumentToWrite {
  relativePath: string;
  content?: string;
}

/**
 * For a writer that saves more than one thing: ask about every document before
 * the first is written, so that a refusal leaves nothing half saved. The store's
 * own guard is one question, but each document can be a hard link into another
 * store that takes no write, and {@link writeDatabaseDocument} finds that out
 * only when it comes to it. A store switched off between two of the writes is
 * still refused there.
 *
 * @throws StoreShutError, or ReachesElsewhereError for the other name of a hard link
 */
export async function guardDocumentWrites(
  mountPointId: string,
  documents: readonly DocumentToWrite[],
  door: string,
): Promise<void> {
  if (documents.length === 0) return;
  await guardStoreWriteById(mountPointId, 'write', { door, relativePath: documents[0].relativePath });
  for (const { relativePath, content } of documents) {
    await guardLinkedNames(mountPointId, normaliseRelativePath(relativePath), content === undefined ? '' : sha256OfString(content));
  }
}

/** The store root is `''` here; the shared rule otherwise (`path-utils.ts`). */
function normaliseRelativePath(relativePath: string): string {
  return normaliseSharedRelativePath(relativePath, { allowRoot: true });
}

// In a leaf module of its own, which `folder-paths.ts` throws it from too.
export { DatabaseStoreError };

// ============================================================================
// READ
// ============================================================================

export async function readDatabaseDocument(
  mountPointId: string,
  relativePath: string
): Promise<{ content: string; mtime: number; size: number }> {
  const repos = getRepositories();
  const rel = normaliseRelativePath(relativePath);
  const doc = await repos.docMountDocuments.findByMountPointAndPath(mountPointId, rel);
  if (!doc) {
    throw new DatabaseStoreError(
      `Document not found in database-backed store: ${rel}`,
      'NOT_FOUND'
    );
  }
  return {
    content: doc.content,
    mtime: new Date(doc.lastModified).getTime(),
    size: doc.content.length,
  };
}

/**
 * The readable text of a blob at a path: the `extractedText` its link carries
 * once ingest (or the startup backfill) converted it — a PDF/DOCX's derived
 * text, or an uploaded .md/.txt/.json's own content (bug 260). Null when there
 * is no blob there or nothing usable was extracted.
 */
async function readDatabaseBlobText(
  mountPointId: string,
  relativePath: string
): Promise<{ content: string; mtime: number; size: number; storedMimeType: string } | null> {
  const repos = getRepositories();
  const blob = await repos.docMountBlobs.findByMountPointAndPath(mountPointId, normaliseRelativePath(relativePath));
  if (!blob?.extractedText || blob.extractionStatus !== 'converted') return null;
  return {
    content: blob.extractedText,
    // The link's, which is what a write checks; the blob row can be older.
    mtime: new Date(blob.lastModified).getTime(),
    size: blob.sizeBytes,
    storedMimeType: blob.storedMimeType,
  };
}

/**
 * A native-text file (.md, .txt, .json, .yaml, .svg, …) that was uploaded, and so is
 * stored as a blob rather than a document, read as the editor reads a
 * document: its own bytes as UTF-8. Null for any other kind of file, or when
 * no blob is there. Saving it writes a document at the same path, which
 * repoints the link and collects the blob (`linkDocumentContent`); an `.svg`
 * kept in an album stays a blob, with its record, and takes the new bytes.
 */
async function readDatabaseBlobAsDocument(
  mountPointId: string,
  relativePath: string
): Promise<{ content: string; mtime: number; size: number; notUtf8?: true } | null> {
  const rel = normaliseRelativePath(relativePath);
  if (!detectNativeText(rel)) return null;
  const repos = getRepositories();
  const blob = await repos.docMountBlobs.findByMountPointAndPath(mountPointId, rel);
  if (!blob) return null;
  const data = await repos.docMountBlobs.readData(blob.id);
  if (!data) return null;
  // A standalone SVG that is too large, or not text, is an image, not a
  // document the editor could save back (#768).
  if (isSvgFilePath(rel) && !svgFitsAsTextDocument(data)) {
    logger.debug('readDatabaseBlobAsDocument: an SVG blob that cannot be a document is not read as one', {
      mountPointId,
      relativePath: rel,
      size: data.length,
    });
    return null;
  }
  logger.debug('readDatabaseBlobAsDocument: reading an uploaded text blob as a document', {
    mountPointId,
    relativePath: rel,
    size: data.length,
  });
  return {
    content: data.toString('utf-8'),
    mtime: new Date(blob.lastModified).getTime(),
    size: data.length,
    // Kept whole as a blob because it would not decode; the text is for showing.
    ...(isValidUtf8(data) ? {} : { notUtf8: true as const }),
  };
}

/**
 * An uploaded blob's own bytes, whatever kind of file it is (a font, an
 * image), with its stored type. Null when no blob is at the path. Reached
 * only through the document core's `readDocumentBytes`.
 */
export async function readDatabaseBlobBytes(
  mountPointId: string,
  relativePath: string
): Promise<{ data: Buffer; mtime: number; size: number; storedMimeType: string } | null> {
  const rel = normaliseRelativePath(relativePath);
  const repos = getRepositories();
  const blob = await repos.docMountBlobs.findByMountPointAndPath(mountPointId, rel);
  if (!blob) return null;
  const data = await repos.docMountBlobs.readData(blob.id);
  if (!data) return null;
  logger.debug('readDatabaseBlobBytes: read a blob as bytes', { mountPointId, relativePath: rel, size: data.length });
  return { data, mtime: new Date(blob.lastModified).getTime(), size: data.length, storedMimeType: blob.storedMimeType };
}

/**
 * The one way to read an uploaded blob where a document was expected (#134):
 * a native-text upload (.md, .txt, .json, .jsonl) is read as its own bytes —
 * what the editor saves back — and any other kind falls back to its converted
 * `extractedText` (a PDF's or DOCX's derived text). Null when neither is
 * there. `source` says which it was, so a caller can tell derived text from
 * the file itself.
 */
export async function readDatabaseBlobForDocument(
  mountPointId: string,
  relativePath: string
): Promise<{
  content: string;
  mtime: number;
  size: number;
  source: 'blob-bytes' | 'blob-text';
  storedMimeType?: string;
  /** The bytes are not valid UTF-8, so `content` must not be written back. */
  notUtf8?: true;
} | null> {
  const bytes = await readDatabaseBlobAsDocument(mountPointId, relativePath);
  if (bytes) return { ...bytes, source: 'blob-bytes' };
  const text = await readDatabaseBlobText(mountPointId, relativePath);
  if (!text) return null;
  return {
    content: text.content,
    mtime: text.mtime,
    size: text.size,
    source: 'blob-text',
    storedMimeType: text.storedMimeType,
  };
}

/**
 * Every blob in a store whose text can be searched, as `{ relativePath,
 * content }`: extractable types (PDF, DOCX, native text) with converted text.
 * `doc_grep` reads this beside `doc_mount_documents` so an upload is found
 * like a written document (bug 260).
 */
export async function listDatabaseBlobTexts(
  mountPointId: string
): Promise<Array<{ relativePath: string; content: string }>> {
  const repos = getRepositories();
  const blobs = await repos.docMountBlobs.listByMountPoint(mountPointId);
  return blobs
    .filter(b => b.extractionStatus === 'converted' && !!b.extractedText && isExtractableBlobPath(b.relativePath))
    .map(b => ({ relativePath: b.relativePath, content: b.extractedText as string }));
}

/**
 * Read a document's content, or `null` when it is genuinely absent.
 *
 * Only `NOT_FOUND` collapses to `null`; every other failure — an unreadable
 * index, a repository error — is rethrown untouched, so callers can keep
 * "nothing persisted yet" and "the read failed" apart without hand-rolling
 * the `DatabaseStoreError` check at every site.
 */
export async function readDatabaseDocumentIfExists(
  mountPointId: string,
  relativePath: string
): Promise<string | null> {
  try {
    const { content } = await readDatabaseDocument(mountPointId, relativePath);
    return content;
  } catch (error) {
    if (error instanceof DatabaseStoreError && error.code === 'NOT_FOUND') {
      logger.debug('Document absent from database-backed store', { mountPointId, relativePath });
      return null;
    }
    throw error;
  }
}

// ============================================================================
// WRITE (create or update)
// ============================================================================

/** What a document's link records beside its text (see {@link writeDatabaseDocument}). */
export interface DocumentLinkFacts {
  description?: string;
  originalFileName?: string;
  originalMimeType?: string;
  /** Only ever `false`: the text is closed whatever it says under this name (`flagsToClose`). */
  allowEmbed?: boolean;
  allowCharacterRead?: boolean;
  allowCharacterWrite?: boolean;
}

/**
 * Write a document, creating or replacing it.
 *
 * With `createOnly` the document is written only when nothing holds the path:
 * the store checks inside the write's own transaction, and a held path throws
 * a `PATH_TAKEN` {@link DatabaseStoreError} with nothing written. In the job
 * child the write is only buffered, so nothing is thrown there; the parent
 * makes the same check when it applies the write, and leaves a held path
 * alone. `neverReplace` and `announced` ride such a create to the parent
 * (`CreateDocumentOptions`), and `quiet` any write (`LinkDocumentInput.quiet`).
 *
 * `linkFacts` is what a document that is also a picture (a standalone SVG)
 * records on its link beside its text: a caption, the name and type it was
 * handed as. Omitted, or a field omitted, keeps what the link holds.
 *
 * `mergeBase` (`DocumentWriteOptions.mergeBase`) travels with a write that has
 * an `expectedMtime`, for the parent's replay of one buffered in the job child.
 * Such a write was made from something read at the path, so when the path is
 * empty by now it throws a `CONFLICT` {@link DatabaseStoreError}, nothing written.
 *
 * `renames` rides a projection's first write to the parent and changes nothing
 * here (`LinkDocumentInput.renames`).
 *
 * A new document at the path of a folder, or below a file, is refused with
 * `PATH_TAKEN` as well (`assertRoomToSave`).
 */
export async function writeDatabaseDocument(
  mountPointId: string,
  relativePath: string,
  content: string,
  expectedMtime?: number,
  opts: {
    createOnly?: boolean;
    neverReplace?: boolean;
    announced?: boolean;
    quiet?: boolean;
    linkFacts?: DocumentLinkFacts;
    mergeBase?: string | null;
    renames?: ReadonlyArray<{ from: string; to: string }>;
  } = {}
): Promise<{ mtime: number }> {
  const repos = getRepositories();
  const rel = normaliseRelativePath(relativePath);
  const fileType = detectNativeText(rel);
  if (!fileType) {
    throw new DatabaseStoreError(
      `Database-backed stores only accept text documents (Markdown, plain text, JSON, YAML, diagram source and the other text kinds). Got: ${path.extname(rel) || '(no extension)'}`,
      'UNSUPPORTED'
    );
  }
  await guardDatabaseStoreWrite(mountPointId, 'write', 'writeDatabaseDocument', rel);
  const contentSha256 = sha256OfString(content);
  if (isJobChild()) await guardLinkedNames(mountPointId, rel, contentSha256);

  const existing = await repos.docMountDocuments.findByMountPointAndPath(mountPointId, rel);
  if (expectedMtime !== undefined && existing) {
    const currentMtime = new Date(existing.lastModified).getTime();
    if (currentMtime !== expectedMtime) {
      throw new DatabaseStoreError(
        `Document was modified by another process (mtime mismatch). Please reload and try again.`,
        'CONFLICT'
      );
    }
  }

  if (!existing) await assertRoomToSave(mountPointId, rel);

  const afterLint = await lintInventoryChange({ kind: 'write', mountPointId, relativePath: rel, content });

  // Ensure folder exists and get its ID
  const folderPath = path.dirname(rel);
  const folderId = folderPath !== '.' ? await ensureFolderPath(mountPointId, folderPath) : null;

  const now = new Date().toISOString();
  const fileName = path.basename(rel);

  // linkDocumentContent handles the full content/link split: find-or-create
  // the file row by sha, upsert the document row, upsert the link row. The
  // timestamp is passed in so the mtime handed back below is the one stored:
  // the writer's own clock runs a moment later, and a caller that saved again
  // with the mtime it was given was told its own write was somebody else's.
  const documentInput = {
    mountPointId,
    relativePath: rel,
    fileName,
    folderId,
    fileType,
    content,
    contentSha256,
    plainTextLength: content.length,
    fileSizeBytes: Buffer.byteLength(content, 'utf-8'),
    lastModified: now,
    ...opts.linkFacts,
    ...(opts.renames?.length ? { renames: opts.renames } : {}),
    ...(opts.quiet ? { quiet: true } : {}),
  };
  if (opts.createOnly) {
    // The job child's proxy answers a buffered write with a stand-in, so the
    // answer is read defensively.
    const linked = await repos.docMountFileLinks.linkDocumentContent({
      ...documentInput,
      createOnly: true,
      ...(opts.neverReplace ? { neverReplace: true } : {}),
      ...(opts.announced ? { announced: true } : {}),
    });
    if (linked && 'pathTaken' in linked) {
      logger.debug('writeDatabaseDocument: create-only write found the path held', { mountPointId, relativePath: rel });
      throw new DatabaseStoreError(`Something is already at ${rel}; nothing was written.`, 'PATH_TAKEN');
    }
  } else if (expectedMtime !== undefined) {
    // The check above read committed state and the awaits since leave room
    // for another writer, so the store checks again inside the write's own
    // transaction (#443). In the job child the write is only buffered; the
    // parent makes the check when it applies it, and merges the edit into a
    // changed document or leaves that document alone (#869), and does not
    // bring back a deleted or moved one (#1007).
    const linked = await repos.docMountFileLinks.linkDocumentContent({
      ...documentInput,
      expectedMtime,
      ...(opts.mergeBase !== undefined ? { mergeBase: opts.mergeBase } : {}),
    });
    if (linked && 'mtimeConflict' in linked) {
      logger.debug('writeDatabaseDocument: the document changed between the read and the write', {
        mountPointId,
        relativePath: rel,
        expectedMtime,
        currentMtime: linked.currentMtime,
      });
      throw new DatabaseStoreError(
        `Document was modified by another process (mtime mismatch). Please reload and try again.`,
        'CONFLICT'
      );
    }
    if (linked && 'pathGone' in linked) {
      logger.debug('writeDatabaseDocument: the document was deleted or moved between the read and the write', {
        mountPointId,
        relativePath: rel,
        expectedMtime,
      });
      throw new DatabaseStoreError(
        'The document was deleted, renamed or moved after it was read. Nothing was written.',
        'CONFLICT'
      );
    }
  } else {
    await repos.docMountFileLinks.linkDocumentContent(documentInput);
  }

  // Chunk the just-written content so it is immediately searchable. The write
  // above only records the document + link row (chunkCount 0 on a repoint);
  // without this the embedding scheduler triggered by emitDocumentWritten below
  // would find no chunks, and the document would stay unsearchable until a
  // manual rescan. Shared with file-ops' byte-preserving writer and the
  // document-store sync, and a no-op inside the job child.
  await reindexAfterDatabaseWrite(mountPointId, rel);

  emitDocumentWritten({ mountPointId, relativePath: rel });
  afterLint();

  const mtime = new Date(now).getTime();
  return { mtime };
}

/** How often {@link editDatabaseDocument} makes a change: once, and again when the document changed meanwhile. */
const EDIT_ATTEMPTS = 2;

/**
 * Change a document that is there: read it strictly, work out the new text, and
 * write it only if the document is still what was read. When somebody else saved
 * it in between, `change` is asked once more, with the text as it is now. For
 * Quilltap's own writers; a document that a person or a tool edits goes through
 * `lib/documents/core/`.
 *
 * `change` answers the new text, or null to leave the document as it is. What it
 * throws is thrown on, with nothing written: that is how a caller refuses a text it
 * cannot read, or one that is no longer what a person was shown.
 *
 * A document that is gone, before or during the change, is never made again: the
 * answer is `absent`. So is a path that an upload holds which is not a document.
 *
 * In the job child the write is buffered, and `written` means that it was handed to
 * the parent. Made there when the job ends, it is put onto the lines as they then
 * are, or left out when the two do not fit or the document has gone. Nobody is told
 * of one that is left out (`quiet`): the chat had been told nothing of it.
 *
 * @throws DatabaseStoreError `CONFLICT` when the document changed both times
 */
export async function editDatabaseDocument(
  mountPointId: string,
  relativePath: string,
  change: (current: { text: string; mtime: number }) => string | null,
): Promise<{ outcome: 'written' | 'unchanged' | 'absent'; mtime?: number }> {
  const rel = normaliseRelativePath(relativePath);
  for (let attempt = 1; ; attempt++) {
    // The strict scope and not the finder that always throws: that one does not see
    // what the same job has written.
    const doc = await withStrictRepositoryFailures(() => getRepositories().docMountDocuments.findByMountPointAndPath(mountPointId, rel));
    if (!doc) {
      logger.debug('editDatabaseDocument: no document to change', { mountPointId, relativePath: rel, attempt });
      return { outcome: 'absent' };
    }
    const read = { text: doc.content, mtime: new Date(doc.lastModified).getTime() };
    const text = change(read);
    if (text === null || text === read.text) {
      logger.debug('editDatabaseDocument: nothing to change', { mountPointId, relativePath: rel, attempt });
      return { outcome: 'unchanged', mtime: read.mtime };
    }
    try {
      const { mtime } = await writeDatabaseDocument(mountPointId, rel, text, read.mtime, { mergeBase: read.text, quiet: true });
      logger.debug('editDatabaseDocument: document changed', { mountPointId, relativePath: rel, attempt });
      return { outcome: 'written', mtime };
    } catch (error) {
      if (!(error instanceof DatabaseStoreError && error.code === 'CONFLICT') || attempt >= EDIT_ATTEMPTS) throw error;
      logger.debug('editDatabaseDocument: the document changed while it was being changed; reading it again', { mountPointId, relativePath: rel });
    }
  }
}

// ============================================================================
// DELETE
// ============================================================================

/** What was read of a link, without its id: a repository takes that by itself. */
const readOf = ({ linkId: _linkId, ...read }: ReadOfLink & { linkId: string }): ReadOfLink => read;

/**
 * Delete the file at a path. False when nothing is there, or when it went while
 * this looked; nothing is announced then. A delete that fails throws, and
 * announces nothing either.
 *
 * `onlyIf` is for a move that has copied the file somewhere else: the delete is
 * of that link, as it was read, and answers `'changed'` with nothing deleted
 * when another file is at the path, or the file or its caption was saved, or
 * the file was moved, since.
 * In the job child the delete is only buffered, so the parent asks, and keeps
 * the file when the answer is no.
 */
export async function deleteDatabaseDocument(
  mountPointId: string,
  relativePath: string,
  origin?: RemovedFileOrigin
): Promise<boolean>;
export async function deleteDatabaseDocument(
  mountPointId: string,
  relativePath: string,
  origin: RemovedFileOrigin | undefined,
  opts: { onlyIf: ReadOfLink & { linkId: string } }
): Promise<boolean | 'changed'>;
export async function deleteDatabaseDocument(
  mountPointId: string,
  relativePath: string,
  origin?: RemovedFileOrigin,
  opts?: { onlyIf: ReadOfLink & { linkId: string } }
): Promise<boolean | 'changed'> {
  const repos = getRepositories();
  const rel = normaliseRelativePath(relativePath);
  await guardDatabaseStoreWrite(mountPointId, 'delete', 'deleteDatabaseDocument', rel);
  // Delete the link with GC: `deleteWithGC` drops the link's chunks and, if
  // this was the last link, the file row with its document (no FK cascade).
  // Neither a read nor a delete that failed is a file that has gone.
  const link = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointAndPath(mountPointId, rel));
  if (!link) return false;
  if (opts && link.id !== opts.onlyIf.linkId) {
    logger.debug('Another file has taken the path of the one to delete; kept', { mountPointId, relativePath: rel });
    return 'changed';
  }

  const afterLint = await lintInventoryChange({ kind: 'delete', mountPointId, relativePath: rel });
  const read = opts?.onlyIf;
  const rest: [RemovedFileOrigin?, { onlyIf: ReadOfLinkAt }?] = read
    ? [origin, { onlyIf: { ...readOf(read), mountPointId, relativePath: rel } }]
    : origin ? [origin] : [];
  // Undefined in the job child, whose delete is only buffered: it counts as made.
  const deleted: DeletedLink | undefined = await repos.docMountFileLinks.deleteWithGC(link.id, ...rest);
  if (deleted?.changed) return 'changed';
  if (deleted?.fileId === null) {
    logger.debug('The file to delete had gone by the time it was deleted', { mountPointId, relativePath: rel, linkId: link.id });
    return false;
  }

  emitDocumentDeleted({ mountPointId, relativePath: rel });
  afterLint();
  return true;
}

/**
 * Delete a document, treating an absent one as a no-op.
 *
 * Returns `true` when a document was removed and `false` when there was
 * nothing at the path (whether reported as a `false` return or a `NOT_FOUND`
 * error). Every other failure is rethrown untouched.
 */
export async function deleteDatabaseDocumentIfExists(
  mountPointId: string,
  relativePath: string
): Promise<boolean> {
  try {
    return await deleteDatabaseDocument(mountPointId, relativePath);
  } catch (error) {
    if (error instanceof DatabaseStoreError && error.code === 'NOT_FOUND') {
      logger.debug('Document already absent on delete', { mountPointId, relativePath });
      return false;
    }
    throw error;
  }
}

// ============================================================================
// MOVE / RENAME
// ============================================================================

/** A file in a database-backed store: the store and the path inside it. */
export interface DatabaseFileLocation {
  mountPointId: string;
  relativePath: string;
}

/** A file found at a location, with its document when it is one. */
interface FoundDatabaseFile {
  link: DocMountFileLinkWithContent;
  document: { content: string } | null;
}

async function findDatabaseFile(mountPointId: string, rel: string): Promise<FoundDatabaseFile | null> {
  const repos = getRepositories();
  const link = await repos.docMountFileLinks.findByMountPointAndPath(mountPointId, rel);
  if (!link) return null;
  const document = await repos.docMountDocuments.findByMountPointAndPath(mountPointId, rel);
  return { link, document: document ? { content: document.content } : null };
}

/**
 * The name a file may take in a database-backed store. A document is text the
 * store holds as a string, so only a text name fits it: `notes.md` renamed to
 * `notes.png` would keep a text document under an image name, which the
 * document tools refuse. A blob whose name is not a text name holds bytes
 * that are not a text document, and a text name would have the store read
 * those bytes as one, so that is refused as well. An uploaded text file kept
 * as a blob may take any name. The document core asks this too, for a file
 * whose bytes a folder-backed store keeps in the database.
 */
export function assertNameSuitsContent(isDocument: boolean, fromRel: string, toRel: string): void {
  if (isDocument && !detectNativeText(toRel)) {
    throw new DatabaseStoreError(
      `Target path has unsupported extension: ${path.extname(toRel) || '(none)'}. A text document keeps a text name (.md, .txt, .json, .yaml, .svg, .mmd, …).`,
      'UNSUPPORTED'
    );
  }
  if (!isDocument && !detectNativeText(fromRel) && detectNativeText(toRel)) {
    throw new DatabaseStoreError(
      `Target path has unsupported extension: ${path.extname(toRel)}. ${fromRel} is not a text document and cannot take a text document's name.`,
      'UNSUPPORTED'
    );
  }
}

/**
 * What the Inventory title lint is shown of a file arriving at `toRel`: its
 * text. Read only when the lint will look (an `Inventory/*.json` or
 * `Tools/*.tool.json` path), from the document, or from an uploaded blob's
 * bytes.
 */
async function arrivingContent(file: FoundDatabaseFile): Promise<string> {
  if (file.document) return file.document.content;
  const bytes = await getRepositories().docMountBlobs.readDataByFileId(file.link.fileId);
  return bytes ? bytes.toString('utf-8') : '';
}

/**
 * Lint a file arriving at a path in another store (a copy, a link, the far
 * end of a cross-store move). Nothing to lint off the lint's paths.
 */
async function lintArrival(file: FoundDatabaseFile, to: DatabaseFileLocation): Promise<() => void> {
  if (!isTitleLintPath(to.relativePath) || inventoryWritesAreLinted()) return () => undefined;
  return lintInventoryChange({
    kind: 'write',
    mountPointId: to.mountPointId,
    relativePath: to.relativePath,
    content: await arrivingContent(file),
  });
}

/** The folder a destination path sits in, made if it is not there (`made`, `leavingLinkId`: {@link ensureFolderPath}). */
async function destinationFolderId(mountPointId: string, rel: string, made?: string[], leavingLinkId?: string): Promise<string | null> {
  const dir = path.dirname(rel);
  return dir !== '.' ? ensureFolderPath(mountPointId, dir, made, leavingLinkId) : null;
}

/**
 * Move or rename a file (a document or an uploaded blob) inside a
 * database-backed store or into another one. The one move for database
 * stores: the document core's rename, `moveDatabaseDocument` (scenarios,
 * summaries) and the store browser's and CLI's moves (`file-ops.ts`) all come
 * here.
 *
 * - The new name must suit the content (`assertNameSuitsContent`).
 * - The destination must be free; a case-only rename in one store is allowed
 *   ("case-only" is the store's NOCASE rule, `sameStorePath`: `Café.md →
 *   CAFÉ.md` is two rows to the store, so it takes the conflict check, #224).
 *   A folder at the path, or a file at a folder above it, is `PATH_TAKEN`
 *   (`assertRoomInStore`), unless that file is the one being moved: `notes.md`
 *   may go to `notes.md/notes.md`.
 * - The Inventory title lint sees it: a move inside a store as a move, one
 *   between stores as the file leaving one store and arriving in the other.
 * - The link moves whole (`moveLink`): its id, caption, extracted text and
 *   chunks go with it. The type the file reports follows its new name
 *   (`locationFileType`); nothing shared with other copies of the bytes is
 *   rewritten (#398).
 * - The old path and the file's policy go with the move (`MovedFileOrigin`):
 *   in the job child it is only buffered, and the parent has nothing else to
 *   name the file by if it is deleted before the job commits (#1120).
 * - `back` is for undoing a move: the file goes where it was, also when
 *   its folder and a file have one path, as an earlier version could leave them. It
 *   says which link that was and what it held; any other file stays (`sourceChanged`).
 */
export async function moveDatabaseFile(
  from: DatabaseFileLocation,
  to: DatabaseFileLocation,
  { back }: { back?: ReadOfLink & { linkId: string } } = {},
): Promise<DocMountFileLinkWithContent | null> {
  const repos = getRepositories();
  const fromRel = normaliseRelativePath(from.relativePath);
  const toRel = normaliseRelativePath(to.relativePath);
  if (!toRel) {
    throw new DatabaseStoreError('A file cannot be moved onto the root of a store', 'INVALID');
  }
  const sameStore = from.mountPointId === to.mountPointId;
  await guardDatabaseStoreWrite(to.mountPointId, 'moveIn', 'moveDatabaseFile', toRel);
  if (!sameStore) {
    await guardDatabaseStoreWrite(from.mountPointId, 'moveOut', 'moveDatabaseFile', fromRel);
  }

  const file = await findDatabaseFile(from.mountPointId, fromRel);
  if (!file) {
    throw new DatabaseStoreError(`Source file not found: ${fromRel}`, 'NOT_FOUND');
  }
  if (back && file.link.id !== back.linkId) throw sourceChanged(fromRel);
  assertNameSuitsContent(!!file.document, fromRel, toRel);

  const caseOnlyRename = sameStore && fromRel !== toRel && sameStorePath(fromRel, toRel);
  if (caseOnlyRename) {
    logger.debug('Case-only rename in a database store; skipping the conflict probe', {
      mountPointId: from.mountPointId, fromRelativePath: fromRel, toRelativePath: toRel,
    });
  } else if (await repos.docMountFileLinks.findByMountPointAndPath(to.mountPointId, toRel)) {
    throw new DatabaseStoreError(`Target already exists: ${toRel}`, 'CONFLICT');
  } else if (!back) {
    await assertRoomInStore(to.mountPointId, toRel, 'file', { leavingLinkId: file.link.id });
  }

  let afterLint: () => void;
  if (sameStore) {
    afterLint = await lintInventoryChange({ kind: 'move', mountPointId: from.mountPointId, fromPath: fromRel, toPath: toRel });
  } else {
    // Both halves are linted before either lands; a refusal from the second
    // leaves nothing done.
    const leaving = await lintInventoryChange({ kind: 'delete', mountPointId: from.mountPointId, relativePath: fromRel });
    const arriving = await lintArrival(file, { mountPointId: to.mountPointId, relativePath: toRel });
    afterLint = () => { leaving(); arriving(); };
  }

  const madeFolderIds: string[] = [];
  const folderId = await destinationFolderId(to.mountPointId, toRel, madeFolderIds, file.link.id);
  const moved = await repos.docMountFileLinks.moveLink(file.link.id, {
    mountPointId: to.mountPointId,
    relativePath: toRel,
    fileName: path.basename(toRel),
    folderId,
  }, {
    mountPointId: from.mountPointId,
    relativePath: file.link.relativePath,
    characterRead: file.link.allowCharacterRead !== false,
    madeFolderIds,
  }, ...(back ? [{ ...readOf(back), mountPointId: from.mountPointId, relativePath: fromRel }] : []));
  if (back && moved === null) throw sourceChanged(fromRel);

  if (sameStore) {
    emitDocumentMoved({ mountPointId: from.mountPointId, fromRelativePath: fromRel, toRelativePath: toRel });
  } else {
    emitDocumentDeleted({ mountPointId: from.mountPointId, relativePath: fromRel });
    emitDocumentWritten({ mountPointId: to.mountPointId, relativePath: toRel });
  }
  afterLint();
  logger.debug('Moved a file in a database-backed store', {
    linkId: file.link.id,
    fromMountPointId: from.mountPointId,
    fromRelativePath: fromRel,
    toMountPointId: to.mountPointId,
    toRelativePath: toRel,
    document: !!file.document,
  });
  return moved;
}

/**
 * Move a document within one database-backed store: {@link moveDatabaseFile}
 * for a path that must hold a document (`NOT_FOUND` otherwise).
 */
export async function moveDatabaseDocument(
  mountPointId: string,
  fromRelativePath: string,
  toRelativePath: string
): Promise<void> {
  const repos = getRepositories();
  const fromRel = normaliseRelativePath(fromRelativePath);

  const existing = await repos.docMountDocuments.findByMountPointAndPath(mountPointId, fromRel);
  if (!existing) {
    throw new DatabaseStoreError(
      `Source document not found: ${fromRel}`,
      'NOT_FOUND'
    );
  }
  await moveDatabaseFile(
    { mountPointId, relativePath: fromRel },
    { mountPointId, relativePath: toRelativePath },
  );
}

/**
 * Copy a file (a document or an uploaded blob) to another path in a
 * database-backed store, or into another one: a second link on the same
 * content row (`addLinkAt`), carrying the source's caption, extracted text
 * and policy flags. With `bindGroup` it is a hard link instead: a write
 * through either path then changes both. The link and its group are written
 * together, so a hard link that could not be made leaves no copy (S8.P10).
 * The new name must suit the content, and the Inventory title lint sees the
 * file arrive. The destination must be free: another file there is
 * `PATH_TAKEN` with no `noRoom`, whether it was found first or arrived during
 * the copy. The copy is chunked before this returns, so search finds it at once.
 *
 * @returns the new link's id
 */
export async function copyDatabaseFile(
  from: DatabaseFileLocation,
  to: DatabaseFileLocation,
  opts: { bindGroup: boolean },
): Promise<string> {
  const repos = getRepositories();
  const fromRel = normaliseRelativePath(from.relativePath);
  const toRel = normaliseRelativePath(to.relativePath);
  const taken = () => new DatabaseStoreError(`Target already exists: ${toRel}`, 'PATH_TAKEN');
  // The source is only read; the destination takes a new link.
  await guardDatabaseStoreWrite(to.mountPointId, 'moveIn', 'copyDatabaseFile', toRel);

  const file = await findDatabaseFile(from.mountPointId, fromRel);
  if (!file) {
    throw new DatabaseStoreError(`Source file not found: ${fromRel}`, 'NOT_FOUND');
  }
  assertNameSuitsContent(!!file.document, fromRel, toRel);
  if (await repos.docMountFileLinks.findByMountPointAndPath(to.mountPointId, toRel)) {
    throw taken();
  }
  await assertRoomInStore(to.mountPointId, toRel, 'file');

  const afterLint = await lintArrival(file, { mountPointId: to.mountPointId, relativePath: toRel });

  const linkId = await repos.docMountFileLinks.addLinkAt(file.link.id, {
    mountPointId: to.mountPointId,
    relativePath: toRel,
    fileName: path.basename(toRel),
    folderId: null,
  }, opts);
  if (!linkId) {
    throw new DatabaseStoreError(`Source file disappeared: ${fromRel}`, 'NOT_FOUND');
  }
  if (typeof linkId !== 'string') throw taken();

  // Chunks are per link, and the new link has none: without this the file was
  // missing from search at its new address until the next start-up rescan.
  await reindexAfterDatabaseWrite(to.mountPointId, toRel);
  emitDocumentWritten({ mountPointId: to.mountPointId, relativePath: toRel });
  afterLint();
  logger.debug('Copied a file in a database-backed store', {
    sourceLinkId: file.link.id,
    linkId,
    fromMountPointId: from.mountPointId,
    fromRelativePath: fromRel,
    toMountPointId: to.mountPointId,
    toRelativePath: toRel,
    bindGroup: opts.bindGroup,
  });
  return linkId;
}

// ============================================================================
// LIST (for doc_list_files support)
// ============================================================================

/**
 * Listing entry — folders are synthesized to look enough like file links
 * for the doc_list_files tool / Scriptorium UI to render a unified tree.
 */
export interface DatabaseFileListEntry {
  id: string;
  mountPointId: string;
  relativePath: string;
  fileName: string;
  fileType: DocMountFile['fileType'];
  sha256: string;
  fileSizeBytes: number;
  lastModified: string;
  source: DocMountFile['source'];
  folderId: string | null;
  kind?: 'file' | 'folder';
}

/**
 * The files and folders of a database store: all of them, or those in `folder` at
 * any depth, by the store's own rule of what is inside what. `recursive: false`
 * gives only what is directly in the folder (or at the top of the store). A file
 * further down can be in a folder that has no row; one level down that folder is
 * named all the same, with no `id`, or nothing would lead to the file.
 */
export async function listDatabaseFiles(
  mountPointId: string,
  options: { folder?: string; recursive?: boolean } = {}
): Promise<DatabaseFileListEntry[]> {
  const repos = getRepositories();
  const links = await repos.docMountFileLinks.findByMountPointId(mountPointId);

  // Get folders for this mount point
  const folders = await repos.docMountFolders.findByMountPointId(mountPointId);

  // Build the result entries
  const entries: DatabaseFileListEntry[] = [];

  // Normalise folder input. Stored paths don't carry leading or trailing
  // slashes (see folder-paths.ts normalizePath + database-store
  // normaliseRelativePath), so any '/' here must be stripped before we
  // compare. Treat '', '/', '//' etc. the same as "no filter" → root.
  const normalisedFolder = (options.folder ?? '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');

  const folderEntry = (folder: typeof folders[number]): DatabaseFileListEntry => ({
    id: folder.id,
    mountPointId: folder.mountPointId,
    relativePath: folder.path,
    fileName: path.basename(folder.path),
    fileType: 'markdown',
    sha256: '',
    fileSizeBytes: 0,
    lastModified: folder.createdAt,
    source: 'database',
    folderId: folder.parentId ?? null,
    kind: 'folder',
  });

  const linkToEntry = (link: typeof links[number]): DatabaseFileListEntry => ({
    id: link.id,
    mountPointId: link.mountPointId,
    relativePath: link.relativePath,
    fileName: link.fileName,
    fileType: link.fileType,
    sha256: link.sha256,
    fileSizeBytes: link.fileSizeBytes,
    lastModified: link.lastModified,
    source: link.source,
    folderId: link.folderId ?? null,
    kind: 'file',
  });

  // By the store's own idea of "inside": a lookup of `lore/notes.md` finds a row
  // stored as `Lore/notes.md`, so a listing of `lore` shows it too.
  const recursive = options.recursive !== false;
  const isListed = (at: string): boolean => !normalisedFolder || isInsideStoreFolder(at, normalisedFolder);
  const startOfName = normalisedFolder ? normalisedFolder.length + 1 : 0;
  /** Where the name directly in the folder ends, or -1 when that is the whole path. */
  const endOfName = (at: string): number => at.indexOf('/', startOfName);

  const foldersNamed = new Set(recursive ? [] : folders.map((folder) => foldStorePath(folder.path)));
  let foldersWithoutRow = 0;
  for (const link of links) {
    if (!isListed(link.relativePath)) continue;
    const end = recursive ? -1 : endOfName(link.relativePath);
    if (end === -1) {
      entries.push(linkToEntry(link));
      continue;
    }
    const above = link.relativePath.slice(0, end);
    if (foldersNamed.has(foldStorePath(above))) continue;
    foldersNamed.add(foldStorePath(above));
    foldersWithoutRow += 1;
    entries.push({
      ...linkToEntry(link), id: '', relativePath: above, fileName: path.basename(above), fileType: 'markdown',
      sha256: '', fileSizeBytes: 0, lastModified: new Date(0).toISOString(), source: 'database', folderId: null, kind: 'folder',
    });
  }

  for (const folder of folders) {
    if (isListed(folder.path) && (recursive || endOfName(folder.path) === -1)) entries.push(folderEntry(folder));
  }

  logger.debug('Listed the files of a database store', {
    mountPointId, folder: normalisedFolder, recursive, links: links.length, entries: entries.length, foldersWithoutRow,
  });
  return entries;
}

// ============================================================================
// FOLDER OPERATIONS
// ============================================================================

/**
 * Make a folder, and any missing one above it. A folder that is there is
 * answered as it is. At or below the path of a file it is refused with
 * `PATH_TAKEN`, and nothing is made (`ensureFolder`).
 */
export async function createDatabaseFolder(
  mountPointId: string,
  folderPath: string
): Promise<{ folderId: string; path: string }> {
  const rel = normaliseRelativePath(folderPath);
  await guardDatabaseStoreWrite(mountPointId, 'createFolder', 'createDatabaseFolder', rel);

  const folderId = await ensureFolderPath(mountPointId, rel);
  const resultPath = rel || '';

  return { folderId: folderId || '', path: resultPath };
}

export async function deleteDatabaseFolder(
  mountPointId: string,
  folderPath: string
): Promise<{ deleted: boolean }> {
  const rel = normaliseRelativePath(folderPath);
  const repos = getRepositories();
  await guardDatabaseStoreWrite(mountPointId, 'delete', 'deleteDatabaseFolder', rel);

  // Find the folder
  const folder = await repos.docMountFolders.findByMountPointAndPath(mountPointId, rel);
  if (!folder) {
    throw new DatabaseStoreError(
      `Folder not found: ${folderPath}`,
      'NOT_FOUND'
    );
  }

  // Check if it has contents
  const hasContents = await folderHasContents(mountPointId, folder.id);
  if (hasContents) {
    throw new DatabaseStoreError(
      `Folder is not empty: ${folderPath}. Only empty folders can be deleted.`,
      'NOT_EMPTY'
    );
  }

  // Delete the folder row
  await repos.docMountFolders.delete(folder.id);

  return { deleted: true };
}

/** Why {@link moveDatabaseFolder} moved nothing, as the store says it. */
function folderMoveRefused(refusal: Exclude<FolderTreeMove, { moved: unknown }>, fromPath: string, toPath: string): DatabaseStoreError {
  switch (refusal.refused) {
    case 'no-folder': return new DatabaseStoreError(`Source folder not found: ${fromPath}`, 'NOT_FOUND');
    case 'inside-itself': return new DatabaseStoreError(`A folder cannot be moved inside itself: ${toPath}`, 'INVALID');
    case 'taken': return sameStorePath(refusal.path, normaliseRelativePath(toPath))
      ? new DatabaseStoreError(`Destination folder already exists: ${toPath}`, 'CONFLICT')
      : new DatabaseStoreError(`Target already exists: ${refusal.path}`, 'CONFLICT');
    case 'no-room': return noRoomError(refusal);
  }
}

/**
 * Move or rename a folder inside a database-backed store, with all that is below
 * it. It is one unit of work (`moveFolderTree`): everything is at the new path,
 * or everything is as it was. The unit reads what it moves and asks once more
 * whether there is room, so the questions before it are for the title lint and
 * for an early answer.
 *
 * In the job child each row is a buffered write of its own, which the job's own
 * record of its moves (`jobMoves`) is made from. The parent applies them in the
 * one transaction of the job's batch.
 */
export async function moveDatabaseFolder(
  mountPointId: string,
  fromPath: string,
  toPath: string
): Promise<void> {
  const repos = getRepositories();
  const fromRel = normaliseRelativePath(fromPath);
  const toRel = normaliseRelativePath(toPath);
  await guardDatabaseStoreWrite(mountPointId, 'moveIn', 'moveDatabaseFolder', toRel);

  // Strictly: a folder that could not be read is not one that is not there.
  const folderAt = (at: string) => withStrictRepositoryFailures(() => repos.docMountFolders.findByMountPointAndPath(mountPointId, at));
  const sourceFolder = await folderAt(fromRel);
  if (!sourceFolder) {
    throw new DatabaseStoreError(
      `Source folder not found: ${fromPath}`,
      'NOT_FOUND'
    );
  }

  // A folder has to land somewhere, and not inside itself: the destination's
  // parent would be the folder being moved, which made the row its own parent
  // and took the whole subtree out of every listing.
  if (!toRel) {
    throw new DatabaseStoreError('A folder cannot be moved onto the root of its store', 'INVALID');
  }
  if (isInsideStoreFolder(toRel, sourceFolder.path)) {
    throw new DatabaseStoreError(`A folder cannot be moved inside itself: ${toPath}`, 'INVALID');
  }

  // Check destination doesn't exist. The lookup is case-insensitive, so a
  // case-only rename of the folder itself (lore → Lore) finds the source
  // row — that's allowed; any OTHER folder at the destination (in any
  // casing) is a conflict.
  const destFolder = await folderAt(toRel);
  if (destFolder && destFolder.id !== sourceFolder.id) {
    throw new DatabaseStoreError(
      `Destination folder already exists: ${toPath}`,
      'CONFLICT'
    );
  }
  // Nor may a file have the path, or lie above it. A change of the letter case
  // alone leaves the folder where it is.
  if (!destFolder) await assertRoomInStore(mountPointId, toRel, 'folder');
  // A folder this job deleted answers as gone above, but its row stays until
  // the batch is applied, and for good if somebody puts a file in it meanwhile.
  // The rename would then fail on the store's path index and take every
  // document the job wrote down with it (#1110). The whole-store listing still
  // shows the row.
  if (!destFolder && isJobChild()) {
    const deleted = (await repos.docMountFolders.findByMountPointId(mountPointId)).find((f) => sameStorePath(f.path, toRel));
    if (deleted) {
      logger.debug('Refused a folder move onto a folder this job deleted', { mountPointId, fromRel, toRel, folderId: deleted.id });
      throw new DatabaseStoreError(
        `The folder ${toPath} was deleted in this same turn, so its path is not free until the turn ends. Use another name, or move the folder in a later turn.`,
        'CONFLICT'
      );
    }
  }

  const afterLint = await lintInventoryChange({ kind: 'move-folder', mountPointId, fromPath: sourceFolder.path, toPath: toRel });

  const moved: Array<{ from: string; to: string }> = [];
  if (!isJobChild()) {
    const outcome = await repos.docMountFileLinks.moveFolderTree(mountPointId, sourceFolder.path, toRel);
    if ('refused' in outcome) throw folderMoveRefused(outcome, fromPath, toPath);
    // Documents (text content) track their old path in event payloads.
    moved.push(...outcome.moved.filter((file) => file.fileType !== 'blob'));
  } else {
    // Both lists are read before the first write, and strictly. The first write is
    // the destination's parent, below.
    const [allFolders, links] = await withStrictRepositoryFailures(() => Promise.all([
      repos.docMountFolders.findByMountPointId(mountPointId),
      repos.docMountFileLinks.findByMountPointId(mountPointId),
    ]));

    // Ensure parent of destination exists. Its id and path come from the ensure,
    // never from a second lookup: a parent the job child has just made is only
    // buffered, and the folder was left at the root of the store (#1110).
    const destDir = path.dirname(toRel);
    const destParent = destDir !== '.' ? await ensureFolder(mountPointId, destDir) : null;

    // Canonicalise: the destination directory may have been addressed in a
    // different casing than its stored path. What lies inside the source is
    // decided by the store's fold, not by the source's stored casing: a row
    // written as `lore/notes.md` belongs to the folder `Lore` and moves with it.
    const newName = path.basename(toRel);
    const canonicalToRel = destParent ? `${destParent.path}/${newName}` : newName;
    const rebase = (inside: string): string => `${canonicalToRel}/${inside.slice(sourceFolder.path.length + 1)}`;

    // The rows keep their ids, so the lists also say which folder each file is in
    // at its new path.
    const inside = allFolders.filter((folder) => folder.id !== sourceFolder.id && isInsideStoreFolder(folder.path, sourceFolder.path));
    const folderIdAt = new Map([
      [foldStorePath(canonicalToRel), sourceFolder.id],
      ...inside.map((folder): [string, string] => [foldStorePath(rebase(folder.path)), folder.id]),
    ]);

    // Update the source folder row itself
    await repos.docMountFolders.update(sourceFolder.id, {
      parentId: destParent?.id ?? null,
      name: newName,
      path: canonicalToRel,
    });

    // Update all descendant folder paths
    for (const folder of inside) {
      await repos.docMountFolders.update(folder.id, { path: rebase(folder.path) });
    }

    // Walk every link in the mount and move it when it falls inside the
    // renamed folder. Post-refactor, path/folder membership lives entirely on
    // doc_mount_file_links — documents and blobs are content-addressable and
    // don't know where they appear. `moveLink` is the one way a link moves: it
    // re-derives the link's policy from the new path, so a folder carried into
    // `Disguises/` closes its files and one carried out re-opens them.
    for (const link of links) {
      if (isInsideStoreFolder(link.relativePath, sourceFolder.path)) {
        const newPath = rebase(link.relativePath);
        await repos.docMountFileLinks.moveLink(link.id, {
          mountPointId,
          relativePath: newPath,
          fileName: path.basename(newPath),
          folderId: folderIdAt.get(foldStorePath(path.dirname(newPath))) ?? null,
        });
        logger.debug('Buffered the move of a link with its folder', { mountPointId, linkId: link.id });
        if (link.fileType !== 'blob') {
          moved.push({ from: link.relativePath, to: newPath });
        }
      }
    }
  }

  // The folder has moved. What follows is told once for each document, and a
  // listener that fails keeps nothing from the others.
  for (const { from, to } of moved) {
    await afterChange('tell that a document moved with its folder', { mountPointId }, async () => {
      emitDocumentMoved({ mountPointId, fromRelativePath: from, toRelativePath: to });
    }, undefined);
  }
  await afterChange('record the title lint of a moved folder', { mountPointId }, async () => { afterLint(); }, undefined);
  logger.debug('Moved a folder in a database-backed store', { mountPointId, documents: moved.length, buffered: isJobChild() });
}

export async function backfillFolderRowsForMountPoint(
  mountPointId: string
): Promise<{ foldersCreated: number; filesUpdated: number }> {
  const repos = getRepositories();

  let foldersCreated = 0;
  let filesUpdated = 0;
  const createdPaths = new Set<string>();

  try {
    // After the content/link split, folder membership lives on the link
    // row. One pass over links covers documents, blobs, and other files.
    const links = await repos.docMountFileLinks.findByMountPointId(mountPointId);
    for (const link of links) {
      const folderPath = path.dirname(link.relativePath);
      if (folderPath !== '.') {
        const folderId = await ensureFolderPath(mountPointId, folderPath);
        if (!createdPaths.has(folderPath)) {
          foldersCreated++;
          createdPaths.add(folderPath);
        }
        if (link.folderId !== folderId) {
          await repos.docMountFileLinks.update(link.id, { folderId });
          filesUpdated++;
        }
      }
    }

    logger.info('Backfilled folder rows for mount point', {
      mountPointId,
      foldersCreated,
      filesUpdated,
    });

    return { foldersCreated, filesUpdated };
  } catch (error) {
    logger.error('Failed to backfill folder rows for mount point', {
      mountPointId,
      error: getErrorMessage(error),
    });
    throw error;
  }
}

// ============================================================================
// EXISTENCE / FOLDER SEMANTICS
// ============================================================================

export async function databaseDocumentExists(
  mountPointId: string,
  relativePath: string
): Promise<boolean> {
  const repos = getRepositories();
  const rel = normaliseRelativePath(relativePath);
  const doc = await repos.docMountDocuments.findByMountPointAndPath(mountPointId, rel);
  return doc !== null;
}

export async function databaseFolderExists(
  mountPointId: string,
  relativePath: string
): Promise<boolean> {
  const repos = getRepositories();
  const rel = normaliseRelativePath(relativePath);
  const folder = await repos.docMountFolders.findByMountPointAndPath(mountPointId, rel);
  return folder !== null;
}

/**
 * Rehydrate (rechunk) all documents in a database-backed mount point.
 * Used by the scan endpoint for DB-backed stores — the filesystem scanner has
 * nothing to walk, so the equivalent operation is to re-chunk every document
 * the index says is unchunked: `chunkCount === 0` (a fresh import, or a write
 * that repointed the link and dropped its stale chunks) or a conversion that
 * never finished.
 *
 * It does NOT compare shas, and nothing on the link records which revision its
 * chunks were built from, so this pass cannot detect drift on its own. It does
 * not need to: `linkDocumentContent` deletes the chunks and zeroes the count
 * whenever it repoints a link at different content (bug 156), which is what
 * puts every un-re-chunked overwrite — including the in-child `doc_write_file`
 * writes that defer chunking here by design — into the predicate below.
 *
 * Afterwards it emits write events so the embedding scheduler picks up the new
 * null-embedding chunks.
 */
export async function rescanDatabaseMountPoint(mountPoint: DocMountPoint): Promise<number> {
  if (mountPoint.mountType !== 'database') {
    throw new Error('rescanDatabaseMountPoint called on non-database mount point');
  }
  const repos = getRepositories();
  // Lazy import to avoid a circular dep with the doc-edit module.
  const { reindexSingleFile } = await import('@/lib/doc-edit/reindex-file');

  // After the content/link split, every database-backed document has a
  // link row with conversionStatus + chunkCount + sha (joined view). Walk
  // links instead of documents to drive the rescan.
  const links = await repos.docMountFileLinks.findByMountPointId(mountPoint.id);
  const docLinks = links.filter(l => l.fileType !== 'blob');
  let rechunked = 0;

  for (const link of docLinks) {
    const needsRechunk =
      link.chunkCount === 0 ||
      link.conversionStatus !== 'converted';

    if (needsRechunk) {
      try {
        await reindexSingleFile(mountPoint.id, link.relativePath, '');
        rechunked++;
      } catch (err) {
        logger.warn('Failed to re-chunk database document during rescan', {
          mountPointId: mountPoint.id,
          relativePath: link.relativePath,
          error: getErrorMessage(err),
        });
      }
      // After a restore this runs while the server answers requests, and may chunk every file.
      await yieldToEventLoop();
    }

    emitDocumentWritten({ mountPointId: mountPoint.id, relativePath: link.relativePath });
  }
  logger.info('Rescanned database mount point', {
    mountPointId: mountPoint.id,
    documents: docLinks.length,
    rechunked,
  });
  return docLinks.length;
}
