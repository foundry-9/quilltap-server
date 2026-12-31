/**
 * Reading a document in a store, and asking whether one is there.
 *
 * `readDocument` is the one read with the one blob fallback (#134): a path in
 * a store with no document may still hold an uploaded blob — every upload is
 * one in a database store, `.md` included, and a folder-backed store can keep
 * some in the database too ({@link uploadedFileAt}) — and it is read through
 * `readDatabaseBlobForDocument` (a native-text upload's own bytes, otherwise
 * its converted text).
 *
 * @module lib/documents/core/read
 */

import { logger } from '@/lib/logger';
import { readFileWithMtime, readResolvedFileBytes, statResolvedFile, type ResolvedPath } from '@/lib/doc-edit';
import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import {
  readDatabaseBlobForDocument,
  readDatabaseBlobBytes,
  databaseDocumentExists,
  databaseFolderExists,
} from '@/lib/mount-index/database-store';
import { findHeldUpload, findUploadHoldingPath } from '@/lib/mount-index/indexed-place';
import { assertStoreFolderReachable } from '@/lib/mount-index/resolve-fs-absolute';
import { BINARY_CONTENT_FILE_TYPES } from '@/lib/mount-index/path-utils';
import { isSvgFilePath } from '@/lib/mount-index/text-file-types';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import { DocumentEncodingError, DocumentKeptAsPictureError } from './errors';

/** What {@link readDocument} found, and where the text came from. */
export interface DocumentRead {
  content: string;
  mtime: number;
  size: number;
  /**
   * `document` — the store's document (or the file on disk); `blob-bytes` —
   * an uploaded native-text blob's own bytes; `blob-text` — a converted
   * blob's extracted text, which is not the file's own bytes.
   */
  source: 'document' | 'blob-bytes' | 'blob-text';
  /** The blob's stored MIME type, for `blob-text`. */
  storedMimeType?: string;
  /**
   * The file's bytes are not valid UTF-8: `content` has a replacement
   * character for whatever did not decode. It may be shown, and never written
   * back ({@link readDocumentForEdit}, and `writeDocument` refuses it).
   */
  notUtf8?: true;
}

/**
 * Read a document: the document (or disk file) at the path, else the uploaded
 * blob there, whose bytes a folder-backed store may keep in the database as a
 * database store does (#1131). A write over such an upload in a folder-backed
 * store makes it a file on disk, and its index entry follows. Throws an `ENOENT`-coded error,
 * as {@link readFileWithMtime} does, when neither is there, and also when the
 * blob there has no text to read: a caller that tells anyone the path is empty
 * asks {@link pictureWithoutText} first.
 */
export async function readDocument(resolved: ResolvedPath): Promise<DocumentRead> {
  try {
    const read = await readFileWithMtime(resolved);
    return { ...read, source: 'document' };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    if (!resolved.mountPointId) throw error;
    // A row with no file on disk may only be out of date in a folder-backed store.
    const upload = resolved.mountType === 'database' ? null : await uploadedFileAt(resolved);
    if (resolved.mountType !== 'database' && !upload) throw error;
    const blob = await readDatabaseBlobForDocument(resolved.mountPointId, upload?.relativePath ?? resolved.relativePath);
    if (!blob) throw error;
    logger.debug('readDocument: no document at path; reading the uploaded blob', {
      mountPointId: resolved.mountPointId,
      relativePath: resolved.relativePath,
      source: blob.source,
      size: blob.size,
    });
    return {
      content: blob.content,
      mtime: blob.mtime,
      size: blob.size,
      source: blob.source,
      ...(blob.storedMimeType ? { storedMimeType: blob.storedMimeType } : {}),
      ...(blob.notUtf8 ? { notUtf8: true as const } : {}),
    };
  }
}

/**
 * {@link readDocument} for a caller about to change the text and write it
 * back: a file that is not valid UTF-8 is a {@link DocumentEncodingError}, and
 * one whose text is not its own content (`blob-text`), or that is a picture
 * with no text at all ({@link pictureWithoutText}), is a
 * {@link DocumentKeptAsPictureError}. `ENOENT` is left for a path that is
 * really empty.
 */
export async function readDocumentForEdit(resolved: ResolvedPath): Promise<DocumentRead> {
  let read: DocumentRead;
  try {
    read = await readDocument(resolved);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const picture = await pictureWithoutText(resolved);
    if (!picture) throw error;
    logger.info('readDocumentForEdit: refused to edit a file kept as a picture, which has no text', {
      mountPointId: resolved.mountPointId,
      relativePath: resolved.relativePath,
      storedMimeType: picture.storedMimeType,
    });
    throw new DocumentKeptAsPictureError(resolved.relativePath, picture.description !== null);
  }
  if (read.notUtf8) throw encodingRefusal(resolved, 'readDocumentForEdit');
  if (read.source === 'blob-text') {
    logger.info('readDocumentForEdit: refused to edit the text derived from a file kept as a picture', {
      mountPointId: resolved.mountPointId,
      relativePath: resolved.relativePath,
      storedMimeType: read.storedMimeType,
    });
    throw new DocumentKeptAsPictureError(resolved.relativePath);
  }
  return read;
}

/** What {@link pictureWithoutText} found. */
export interface PictureWithoutText {
  /** The picture's modification time, which a write over it must check. */
  mtime: number;
  /** The picture's own size in bytes. */
  size: number;
  storedMimeType: string;
  /** The caption on its link (**Edit description…**), or null when it has none. */
  description: string | null;
}

/**
 * The `.svg` at a path in a store that is kept as a picture and has
 * no album record or automatic description, so {@link readDocument} finds
 * nothing to read and says nothing is there. Null when the path really is
 * free. Only for a caller whose read failed with `ENOENT`, before it writes to
 * the path or tells anyone the file is missing (#1096).
 */
export async function pictureWithoutText(resolved: ResolvedPath): Promise<PictureWithoutText | null> {
  if (!resolved.mountPointId || !isSvgFilePath(resolved.relativePath)) return null;
  const link = await uploadedFileAt(resolved);
  if (link?.fileType !== 'blob') return null;
  // The stored type is on the blob's own row, not the link's.
  const blob = await getRepositories().docMountBlobs.findByMountPointAndPath(resolved.mountPointId, link.relativePath);
  const description = link.description?.trim() ? link.description : null;
  logger.debug('pictureWithoutText: a picture with no readable text holds the path', {
    mountPointId: resolved.mountPointId,
    relativePath: resolved.relativePath,
    hasDescription: description !== null,
  });
  return {
    mtime: new Date(link.lastModified).getTime(),
    size: link.fileSizeBytes,
    storedMimeType: blob?.storedMimeType ?? 'image/svg+xml',
    description,
  };
}

/**
 * Whether the file at the path is there and is not valid UTF-8, so that no
 * text read from it can be written over it. False when nothing is there.
 */
export async function heldInAnotherEncoding(resolved: ResolvedPath): Promise<boolean> {
  try {
    return (await readDocument(resolved)).notUtf8 === true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}

/** The refusal, logged. */
export function encodingRefusal(resolved: ResolvedPath, door: string): DocumentEncodingError {
  logger.info(`${door}: refused to edit a file that is not valid UTF-8`, {
    mountPointId: resolved.mountPointId,
    relativePath: resolved.relativePath,
  });
  return new DocumentEncodingError(resolved.relativePath);
}

/** What {@link readDocumentBytes} found. */
export interface DocumentBytes {
  data: Buffer;
  mtime: number;
  size: number;
  /** The blob's stored MIME type, when the bytes came from an uploaded blob. */
  storedMimeType?: string;
  source: 'document' | 'blob';
}

/**
 * Read the bytes at a path, for files that are not text (fonts, images): in
 * a database store, the document there as UTF-8, else the uploaded blob's
 * own bytes; on disk, the file, else an upload the store keeps in the database. Throws an `ENOENT`-coded error when nothing
 * is there.
 */
export async function readDocumentBytes(resolved: ResolvedPath): Promise<DocumentBytes> {
  if (resolved.mountType === 'database') {
    if (!resolved.mountPointId) {
      throw new Error('Database-backed ResolvedPath is missing mountPointId');
    }
    const blob = await readDatabaseBlobBytes(resolved.mountPointId, resolved.relativePath);
    if (blob) {
      return { data: blob.data, mtime: blob.mtime, size: blob.size, storedMimeType: blob.storedMimeType, source: 'blob' };
    }
    const doc = await readFileWithMtime(resolved);
    const data = Buffer.from(doc.content, 'utf-8');
    logger.debug('readDocumentBytes: read a document as bytes', {
      mountPointId: resolved.mountPointId,
      relativePath: resolved.relativePath,
      size: data.length,
    });
    return { data, mtime: doc.mtime, size: data.length, source: 'document' };
  }
  try {
    return { ...(await readResolvedFileBytes(resolved)), source: 'document' };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || !resolved.mountPointId) throw error;
    const upload = await uploadedFileAt(resolved);
    const blob = upload ? await readDatabaseBlobBytes(resolved.mountPointId, upload.relativePath) : null;
    if (!blob) throw error;
    return { ...blob, source: 'blob' };
  }
}

/**
 * What sits at a path: a `file` (a document in a database store, any regular
 * file on disk), a `folder` (a database folder row, or anything on disk that
 * is not a regular file), or nothing (`null`). An uploaded blob is not a
 * document here and answers `null`, though it can be read, moved and deleted:
 * a caller that must not call it missing asks {@link uploadedFileAt} next.
 * Errors other than absence (permissions, I/O) bubble.
 */
export async function statDocument(resolved: ResolvedPath): Promise<'file' | 'folder' | null> {
  if (resolved.mountType === 'database') {
    if (!resolved.mountPointId) {
      throw new Error('Database-backed ResolvedPath is missing mountPointId');
    }
    if (await databaseDocumentExists(resolved.mountPointId, resolved.relativePath)) return 'file';
    if (await databaseFolderExists(resolved.mountPointId, resolved.relativePath)) return 'folder';
    return null;
  }
  const stat = await statResolvedFile(resolved);
  if (!stat) return null;
  return stat.isFile ? 'file' : 'folder';
}

/**
 * The link row of the uploaded file at a path where {@link statDocument} found
 * nothing: a picture, a PDF, a Word document, or a text file kept as it was
 * uploaded. Null when no uploaded file is there. Its type is any of the kinds
 * whose bytes are kept whole, `pdf` and `docx` as well as `blob` (#1131). In a
 * folder-backed store its bytes must also be in the database (`source`): any
 * other row with no file on disk is only out of date. There a path through a
 * linked folder leads to the upload filed under its own path, so a caller goes
 * on with the row's `relativePath`, not the one it asked about.
 */
export async function uploadedFileAt(resolved: ResolvedPath): Promise<DocMountFileLinkWithContent | null> {
  if (!resolved.mountPointId) return null;
  const { mountPointId } = resolved;
  const { docMountFileLinks, docMountPoints } = getRepositories();
  let link = await withStrictRepositoryFailures(() => docMountFileLinks.findByMountPointAndPath(mountPointId, resolved.relativePath));
  if (resolved.mountType !== 'database' && link?.source !== 'database') {
    // Only a path the disk spells otherwise can lead to another entry.
    const store = resolved.diskRelativePath === undefined ? null : await withStrictRepositoryFailures(() => docMountPoints.findById(mountPointId));
    link = store ? await findHeldUpload(store, resolved.relativePath) : null;
  }
  const uploaded = !!link && BINARY_CONTENT_FILE_TYPES.includes(link.fileType);
  logger.debug('uploadedFileAt: no document at the path; asked the link row for an uploaded file', {
    mountPointId: resolved.mountPointId,
    relativePath: resolved.relativePath,
    uploaded,
  });
  return uploaded ? link : null;
}

/**
 * The upload a folder-backed store keeps in the database that holds a path
 * against a new file: the one there, or one whose accented name is this one in
 * other letter case or Unicode form (`findUploadHoldingPath`). Only for whether a
 * path is free: a read, a move or a delete asks {@link uploadedFileAt}.
 */
export async function uploadHoldingPath(resolved: ResolvedPath): Promise<DocMountFileLinkWithContent | null> {
  if (!resolved.mountPointId || resolved.mountType === 'database') return null;
  const { mountPointId } = resolved;
  const store = await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(mountPointId));
  const holder = store ? await findUploadHoldingPath(store, resolved.relativePath) : null;
  return holder && BINARY_CONTENT_FILE_TYPES.includes(holder.fileType) ? holder : null;
}

/**
 * Why a path at which nothing can be read is taken all the same: an upload has
 * its name in another spelling ({@link uploadHoldingPath}). Null when a file or
 * an upload of the path's own name is there, or nothing is.
 */
export async function takenByOtherSpelling(resolved: ResolvedPath): Promise<string | null> {
  const holder = await uploadHoldingPath(resolved);
  if (!holder || (await statDocument(resolved)) !== null || (await uploadedFileAt(resolved)) !== null) return null;
  logger.debug('An upload has the name of a new file in another spelling', {
    mountPointId: resolved.mountPointId, relativePath: resolved.relativePath, uploadLinkId: holder.id,
  });
  return `Nothing was written to ${resolved.relativePath}: the uploaded file ${holder.relativePath} has the same name `
    + 'in other letter case or accents. Choose another name, or use that one.';
}

/**
 * For a caller about to say that nothing is at a path: refuse when it is the
 * folder of a folder-backed store that is not there (an unplugged drive), since
 * every file in the store then reads as missing (#1148).
 *
 * @throws FileOpError('CONFLICT') when the store's folder cannot be reached
 */
export async function assertMissingNotUnreachable(resolved: ResolvedPath): Promise<void> {
  if (!resolved.mountPointId || resolved.mountType === 'database') return;
  const { mountPointId } = resolved;
  const store = await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(mountPointId));
  if (!store) return;
  logger.debug('Nothing is at the path; asking whether the store\'s folder is there', {
    mountPointId: store.id,
    relativePath: resolved.relativePath,
  });
  await assertStoreFolderReachable(
    store,
    resolved.relativePath,
    'The folder of a store cannot be reached, so its file is not taken for a missing one',
  );
}

/**
 * Whether a file a link can point at is at a path: a document, or an uploaded
 * file (a picture, a PDF). A database store answers for its documents and its
 * uploaded files, not its folders; on disk, anything at the path counts (a
 * directory too). An uploaded file has a link row and no document, in a
 * database store and in a filesystem-backed one alike, so the link row answers
 * for it ({@link uploadedFileAt}). A caller about to copy or move a file to the path asks
 * {@link pathTaken} instead; `createDocument` asks this of a folder-backed
 * store, where a document's link row with no file on disk holds nothing.
 */
export async function documentExists(resolved: ResolvedPath): Promise<boolean> {
  const occupant = await statDocument(resolved);
  if (resolved.mountType === 'database' ? occupant === 'file' : occupant !== null) {
    return true;
  }
  return (await uploadedFileAt(resolved)) !== null;
}

/**
 * Whether anything holds a path: the one answer to "is this destination
 * taken" for a create, a copy or a move, so none of them writes over a file.
 *
 * In a store the link row answers first. A document and an uploaded blob hold
 * their paths alike, and {@link statDocument} alone would call a blob's path
 * free (to it a blob is not a document); the same goes for a blob filed in a
 * filesystem-backed store, which has a link row and nothing on disk. Beyond
 * the link, a folder holds its path, and on disk anything at the path does. So
 * does an upload that the path leads to through a linked folder, or whose
 * accented name is only spelled otherwise ({@link uploadHoldingPath}).
 */
export async function pathTaken(resolved: ResolvedPath): Promise<boolean> {
  const { mountPointId } = resolved;
  if (mountPointId) {
    const link = await withStrictRepositoryFailures(() => getRepositories().docMountFileLinks.findByMountPointAndPath(
      mountPointId,
      resolved.relativePath,
    ));
    if (link) {
      logger.debug('pathTaken: the store holds a file at the path', {
        mountPointId: resolved.mountPointId,
        relativePath: resolved.relativePath,
        fileType: link.fileType,
      });
      return true;
    }
  }
  const occupant = await statDocument(resolved);
  logger.debug('pathTaken: checked the path', {
    mountPointId: resolved.mountPointId,
    relativePath: resolved.relativePath,
    occupant,
  });
  return occupant !== null || (await uploadHoldingPath(resolved)) !== null;
}
