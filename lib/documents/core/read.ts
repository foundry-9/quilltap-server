/**
 * Reading a document in a store, and asking whether one is there.
 *
 * `readDocument` is the one read with the one blob fallback (#134): a path in
 * a database store with no document may still hold an uploaded blob — every
 * upload is one, `.md` included — and it is read through
 * `readDatabaseBlobForDocument` (a native-text upload's own bytes, otherwise
 * its converted text).
 *
 * @module lib/documents/core/read
 */

import { logger } from '@/lib/logger';
import { readFileWithMtime, readResolvedFileBytes, statResolvedFile, type ResolvedPath } from '@/lib/doc-edit';
import { getRepositories } from '@/lib/repositories/factory';
import {
  readDatabaseBlobForDocument,
  readDatabaseBlobBytes,
  databaseDocumentExists,
  databaseFolderExists,
} from '@/lib/mount-index/database-store';
import { isSvgFilePath } from '@/lib/mount-index/text-file-types';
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
 * Read a document: the document (or disk file) at the path, else — in a
 * database store — the uploaded blob there. Throws an `ENOENT`-coded error,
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
    if (resolved.mountType !== 'database' || !resolved.mountPointId) throw error;
    const blob = await readDatabaseBlobForDocument(resolved.mountPointId, resolved.relativePath);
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
 * The `.svg` at a path in a database store that is kept as a picture and has
 * no album record or automatic description, so {@link readDocument} finds
 * nothing to read and says nothing is there. Null when the path really is
 * free. Only for a caller whose read failed with `ENOENT`, before it writes to
 * the path or tells anyone the file is missing (#1096).
 */
export async function pictureWithoutText(resolved: ResolvedPath): Promise<PictureWithoutText | null> {
  if (resolved.mountType !== 'database' || !resolved.mountPointId || !isSvgFilePath(resolved.relativePath)) return null;
  const repos = getRepositories();
  const link = await repos.docMountFileLinks.findByMountPointAndPath(resolved.mountPointId, resolved.relativePath);
  if (link?.fileType !== 'blob') return null;
  // The stored type is on the blob's own row, not the link's.
  const blob = await repos.docMountBlobs.findByMountPointAndPath(resolved.mountPointId, resolved.relativePath);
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
 * own bytes; on disk, the file. Throws an `ENOENT`-coded error when nothing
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
  const file = await readResolvedFileBytes(resolved);
  return { ...file, source: 'document' };
}

/**
 * What sits at a path: a `file` (a document in a database store, any regular
 * file on disk), a `folder` (a database folder row, or anything on disk that
 * is not a regular file), or nothing (`null`). An uploaded blob is not a
 * document here: it can be read and deleted, but not moved. Errors other than
 * absence (permissions, I/O) bubble.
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
 * Whether a file a link can point at is at a path: a document, or an uploaded
 * file (a picture, a PDF). A database store answers for its documents and its
 * uploaded files, not its folders; on disk, anything at the path counts (a
 * directory too). An uploaded file has a link row and no document, in a
 * database store and in a filesystem-backed one alike, so the link row answers
 * for it. A caller about to copy or move a file to the path asks
 * {@link pathTaken} instead; `createDocument` asks this of a folder-backed
 * store, where a document's link row with no file on disk holds nothing.
 */
export async function documentExists(resolved: ResolvedPath): Promise<boolean> {
  const occupant = await statDocument(resolved);
  if (resolved.mountType === 'database' ? occupant === 'file' : occupant !== null) {
    return true;
  }
  if (!resolved.mountPointId) return false;
  const link = await getRepositories().docMountFileLinks.findByMountPointAndPath(
    resolved.mountPointId,
    resolved.relativePath,
  );
  const uploaded = link?.fileType === 'blob';
  logger.debug('documentExists: no document at the path; asked the link row for an uploaded file', {
    mountPointId: resolved.mountPointId,
    relativePath: resolved.relativePath,
    uploaded,
  });
  return uploaded;
}

/**
 * Whether anything holds a path: the one answer to "is this destination
 * taken" for a create, a copy or a move, so none of them writes over a file.
 *
 * In a store the link row answers first. A document and an uploaded blob hold
 * their paths alike, and {@link statDocument} alone would call a blob's path
 * free (to it a blob is not a document); the same goes for a blob filed in a
 * filesystem-backed store, which has a link row and nothing on disk. Beyond
 * the link, a folder holds its path, and on disk anything at the path does.
 */
export async function pathTaken(resolved: ResolvedPath): Promise<boolean> {
  if (resolved.mountPointId) {
    const link = await getRepositories().docMountFileLinks.findByMountPointAndPath(
      resolved.mountPointId,
      resolved.relativePath,
    );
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
  return occupant !== null;
}
