/**
 * Mount-point storage-backend conversion
 *
 * Moves a Scriptorium document store between filesystem-backed storage
 * (mountType === 'filesystem' | 'obsidian', bytes on disk) and
 * database-backed storage (mountType === 'database', bytes inside the
 * encrypted quilltap-mount-index.db).
 *
 * Both directions move the bytes and keep every link row, so the links'
 * chunks and their embeddings survive and nothing is embedded again. Neither
 * direction removes the copy it read from until the copy it wrote is whole:
 * a convert leaves the files on disk, and a deconvert that cannot write every
 * file changes nothing in the database.
 *
 * These functions do the byte work only. The store row, its conversion
 * status and its watcher belong to `store-admin.ts`, the one caller.
 *
 * @module mount-index/conversion
 */

import { constants as fsConstants, promises as fs } from 'fs';
import path from 'path';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { sha256OfBuffer, sha256OfString } from '@/lib/utils/sha256';
import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import type { DocMountPoint, DocMountFile } from '@/lib/schemas/mount-index.types';
import { assertPersistentTarget } from './persistent-target';
import { flagsToClose, hardLinkDiffersOnDisk, noteEntryGone, policyAsHardLink, settleHardLinkGroup } from './hard-link-names';
import { detectBlobFileType, textDocumentTypeOf } from './path-utils';
import { isTextDocumentFileType } from '@/lib/schemas/mount-index.types';
import { foldStorePath } from './store-path-fold';
import { admittedByPatterns } from './scanner';
import { dropDiskEntry } from './disk-entry';
import { settleConvertedEntries } from './converted-entries';
import { findUploadBesideFile } from './indexed-place';
import { countStoreFolders, countStoreLinks } from './store-row-counts';
import { PathOutsideBaseError, resolveInsideSync } from '@/lib/paths/resolve-inside';
import { checkBasePathAvailability } from './base-path-availability';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

const logger = createServiceLogger('MountIndex:Conversion');

export interface ConvertResult {
  mountPointId: string;
  /** Files whose bytes are now in the database, those already there included. */
  filesMigrated: number;
  /** Of those, files whose bytes the store already kept in the database (nothing was read from disk). */
  filesAlreadyInDatabase: number;
  documentsWritten: number;
  blobsWritten: number;
  filesSkipped: number;
  /** Files that stay in the folder and are not in the store: an upload with other bytes has the path, and it is the upload the store goes on with. */
  leftBesideUploads: string[];
  errors: Array<{ relativePath: string; error: string }>;
}

export interface DeconvertResult {
  mountPointId: string;
  filesWritten: number;
  /** Folders of the store that are now directories, empty ones included. */
  foldersWritten: number;
  blobsWritten: number;
  bytesWritten: number;
  errors: Array<{ relativePath: string; error: string }>;
}

/**
 * A conversion into the database that could not account for every file. The
 * store must stay folder-backed: a file whose bytes were not read is still
 * only on disk, and a database store has no disk to read it from. Links that
 * did reach the database are marked as moved, and the caller gives them back to
 * their files (`settleConvertedEntries`); nothing was deleted except links whose
 * file was verifiably gone from the disk.
 */
export class ConvertIncompleteError extends Error {
  constructor(public readonly result: ConvertResult) {
    const count = result.errors.length;
    const first = result.errors[0];
    super(
      `${count} ${count === 1 ? 'file' : 'files'} could not be moved into the database ` +
      `(first: ${first.relativePath ? `${first.relativePath}: ` : ''}${first.error}). ` +
      `The store was left folder-backed; nothing on disk was removed.`,
    );
    this.name = 'ConvertIncompleteError';
  }
}

/**
 * A deconversion that could not write every file and folder. Thrown before anything in
 * the database is touched: the store is still database-backed and whole, and
 * `result.errors` names those that did not reach the disk. The target
 * directory holds a partial copy.
 */
export class DeconvertIncompleteError extends Error {
  constructor(
    public readonly result: DeconvertResult,
    public readonly targetPath: string,
  ) {
    const count = result.errors.length;
    const first = result.errors[0];
    super(
      `${count} ${count === 1 ? 'file or folder' : 'files or folders'} could not be written to ${targetPath} ` +
      `(first: ${first.relativePath ? `${first.relativePath}: ` : ''}${first.error}). Nothing in the store was changed. ` +
      `The directory holds a partial copy; empty it or choose another before trying again.`,
    );
    this.name = 'DeconvertIncompleteError';
  }
}

function mimeTypeForFileType(fileType: DocMountFile['fileType']): string {
  switch (fileType) {
    case 'pdf':
      return 'application/pdf';
    case 'docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case 'markdown':
      return 'text/markdown';
    case 'txt':
      return 'text/plain';
    case 'json':
      return 'application/json';
    case 'jsonl':
      return 'application/x-ndjson';
    case 'blob':
      // Arbitrary binary with no canonical MIME — callers that care about
      // the true type should consult doc_mount_blobs.storedMimeType instead.
      return 'application/octet-stream';
  }
}

// ============================================================================
// CONVERT: filesystem/obsidian → database
// ============================================================================

/**
 * Read every file under the mount point's basePath and move its bytes into
 * the encrypted mount-index database. Text files (markdown/txt) land in
 * doc_mount_documents; other file types (pdf, docx) land in doc_mount_blobs.
 * The doc_mount_files row and its chunks stay in place so embeddings survive.
 *
 * Hard links stay what they are on disk: the names of one closed file share a
 * hard-link group in the database, and a former link that has become a file of
 * its own, in this store or another, is in no group with them (`settleHardLinkGroup`).
 *
 * Does NOT delete the user's original files on disk. A file whose bytes the
 * store already keeps in the database is left as it is (there is nothing on
 * disk to read). Only a file the disk says is not there (`ENOENT`) loses its
 * link; any other read failure keeps the link and is an error. Throws
 * {@link ConvertIncompleteError} when any file was not accounted for, so the
 * caller never switches a store whose bytes are not all in the database. On
 * success the caller should update the mount point (mountType = 'database',
 * basePath = '') and detach the filesystem watcher. Either way it then calls
 * `settleConvertedEntries`: until the store has switched, each entry moved here is
 * marked as one whose file is still in the folder, so that a stop of the server in
 * between does not leave it looking like an upload.
 */
export async function convertMountPointToDatabase(
  mountPoint: DocMountPoint
): Promise<ConvertResult> {
  if (mountPoint.mountType !== 'filesystem' && mountPoint.mountType !== 'obsidian') {
    throw new Error(
      `convertMountPointToDatabase called on non-filesystem mount point (type: ${mountPoint.mountType})`
    );
  }
  if (!mountPoint.basePath) {
    throw new Error('Cannot convert mount point with empty basePath');
  }

  // A folder that is not there is not a folder whose files are all gone:
  // every read below would fail, and nothing it says about a file would be
  // true. Refuse before anything is read or changed.
  const availability = await checkBasePathAvailability(mountPoint.basePath);
  if (!availability.available) {
    logger.warn('Convert refused: the store folder is not available', {
      mountPointId: mountPoint.id,
      basePath: mountPoint.basePath,
      reason: availability.reason,
    });
    throw new Error(availability.storeMessage);
  }

  const repos = getRepositories();
  const result: ConvertResult = {
    mountPointId: mountPoint.id,
    filesMigrated: 0,
    filesAlreadyInDatabase: 0,
    documentsWritten: 0,
    blobsWritten: 0,
    filesSkipped: 0,
    leftBesideUploads: [],
    errors: [],
  };

  // What an earlier Convert moved and did not finish is on disk, perhaps edited since.
  await settleConvertedEntries(mountPoint.id);

  const files = await repos.docMountFiles.findByMountPointId(mountPoint.id);
  // The list read answers `[]` when it fails; "nothing to move" and "could
  // not see what to move" must not look alike to a caller about to make the
  // store database-backed. The count comes from a read that throws.
  const listed = countStoreLinks(mountPoint.id);
  logger.info('Starting filesystem → database conversion', {
    mountPointId: mountPoint.id,
    basePath: mountPoint.basePath,
    fileCount: files.length,
    listed,
  });
  if (files.length < listed) {
    result.errors.push({
      relativePath: '',
      error: `the store lists ${listed} files but only ${files.length} could be read from the index`,
    });
  }

  for (const file of files) {
    // A folder store can hold files whose bytes were never on disk (a blob
    // written with `assetStorage: 'database'`, a Console attachment). The
    // database already holds them, and the disk has nothing to read: the link
    // stays as it is, and the store's switch makes it what it already was.
    // A hard link of a file in a store that an earlier version converted says so
    // too, and its file here may have a text of its own by now.
    if (file.source === 'database' && !(await hardLinkDiffersOnDisk(mountPoint, file))) {
      logger.debug('File already held in the database; link kept as it is', {
        mountPointId: mountPoint.id,
        relativePath: file.relativePath,
        linkId: file.id,
      });
      if (await findUploadBesideFile(mountPoint, file.relativePath)) {
        logger.warn('A file in the folder has the path of an upload, which the store keeps; the file is not converted', {
          mountPointId: mountPoint.id,
          relativePath: file.relativePath,
        });
        result.leftBesideUploads.push(file.relativePath);
      }
      result.filesMigrated += 1;
      result.filesAlreadyInDatabase += 1;
      continue;
    }

    try {
      const absolutePath = containedPath(mountPoint.basePath, file.relativePath);
      let bytes: Buffer;
      try {
        bytes = await fs.readFile(absolutePath);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        const msg = getErrorMessage(err);
        if (code !== 'ENOENT') {
          // Unreadable is not gone: the bytes may be there (a permission, a
          // cloud placeholder, a busy volume). The link stays, and the store
          // does not switch while it is not in the database.
          logger.warn('Source file could not be read during convert; link kept', {
            mountPointId: mountPoint.id,
            relativePath: file.relativePath,
            code,
            error: msg,
          });
          result.errors.push({ relativePath: file.relativePath, error: `could not be read: ${publicErrorMessage(err)}` });
          continue;
        }
        // The disk says the file is not there, and the bytes were only ever
        // on disk: the index entry is stale, as the next scan would find.
        logger.warn('Source file is gone from disk during convert; dropping its link and chunks', {
          mountPointId: mountPoint.id,
          relativePath: file.relativePath,
          absolutePath,
        });
        if (!(await dropDiskEntry(file, 'its file was gone when the store was converted'))) {
          // An upload whose write had begun before the conversion: the database holds it.
          result.filesMigrated += 1;
          result.filesAlreadyInDatabase += 1;
          continue;
        }
        // It may be at another name by another program's doing, in this store or
        // another: remembered, as a scan remembers it, so that it is known there.
        noteEntryGone(file);
        result.filesSkipped += 1;
        continue;
      }

      // The last pass that can ask the disk which files are hard links of
      // each other: `notes.txt` is closed only because it is `notes.md` too.
      const sha256 = sha256OfBuffer(bytes);
      const names = await settleHardLinkGroup(mountPoint, file, {
        absolutePath, bytes, sha256, nlink: (await fs.stat(absolutePath)).nlink, anyHash: true,
      });
      // Closed by the write itself: a retry passes over a file the database holds.
      // A closed file that another program put at this path since the last scan
      // has only its text to say so, and the database keeps no trace of the rename.
      const closedAs = await policyAsHardLink(
        file.relativePath, { bytes, sha256, onDisk: { mountPointId: mountPoint.id, absolutePath } }, file, names.markdown);

      // A database store holds text as a string. A text-named file that is
      // not valid UTF-8 would not survive that, so it keeps its bytes as a
      // blob instead. Every text type the store keeps as a document goes in as
      // one: a `.json` stored as a blob under a text type was a file the
      // database store looked for in its documents and did not find.
      const textType = isTextDocumentFileType(file.fileType) ? file.fileType : null;
      // Not UTF-8, or a standalone SVG over the cap (#768): the bytes, as a blob.
      const keptAsText = textType !== null && textDocumentTypeOf(file.relativePath, bytes) !== null;
      let contentRow: DocMountFile;
      if (textType && keptAsText) {
        const content = bytes.toString('utf-8');
        const contentSha256 = sha256OfString(content);
        const linked = await repos.docMountFileLinks.linkDocumentContent({
          mountPointId: mountPoint.id,
          relativePath: file.relativePath,
          fileName: file.fileName,
          folderId: file.folderId ?? null,
          fileType: textType,
          content,
          contentSha256,
          plainTextLength: content.length,
          fileSizeBytes: Buffer.byteLength(content, 'utf-8'),
          ...flagsToClose(file.relativePath, closedAs),
          movedByConversion: true,
        });
        contentRow = linked.file;
        result.documentsWritten += 1;
      } else {
        // pdf, docx, or text that is not UTF-8: the original bytes, as a blob.
        const isText = textType !== null;
        if (isText) {
          logger.warn('Text file cannot be a document (not UTF-8, or an SVG over the cap); stored as a blob so its bytes survive', {
            mountPointId: mountPoint.id,
            relativePath: file.relativePath,
          });
        }
        const blobFileType = isText ? 'blob' : detectBlobFileType(file.relativePath);
        const storedMimeType = mimeTypeForFileType(blobFileType);
        const linked = await repos.docMountFileLinks.linkBlobContent({
          mountPointId: mountPoint.id,
          relativePath: file.relativePath,
          fileName: file.fileName,
          folderId: file.folderId ?? null,
          fileType: blobFileType,
          originalFileName: file.fileName,
          originalMimeType: storedMimeType,
          storedMimeType,
          sha256,
          data: bytes,
          ...flagsToClose(file.relativePath, closedAs),
          movedByConversion: true,
        });
        contentRow = linked.file;
        result.blobsWritten += 1;
      }

      // Both writers find a database content row for the bytes (or make one)
      // and re-point the link at it; the row the scanner made, which says the
      // bytes are on disk, is collected once no folder-backed store's link
      // still reads it. The link keeps its chunks: the bytes did not change.
      logger.debug('Converted a file into the database', {
        mountPointId: mountPoint.id,
        relativePath: file.relativePath,
        fileId: contentRow.id,
        fileType: contentRow.fileType,
      });
      result.filesMigrated += 1;
    } catch (err) {
      const msg = getErrorMessage(err);
      logger.error(
        'Failed to migrate file during filesystem → database conversion',
        {
          mountPointId: mountPoint.id,
          relativePath: file.relativePath,
          error: msg,
        },
        toError(err)
      );
      result.errors.push({ relativePath: file.relativePath, error: publicErrorMessage(err) });
    }
  }

  if (result.errors.length > 0) {
    logger.error('Filesystem → database conversion could not move every file; store left folder-backed', {
      mountPointId: mountPoint.id,
      filesMigrated: result.filesMigrated,
      errors: result.errors.length,
    });
    throw new ConvertIncompleteError(result);
  }

  logger.info('Completed filesystem → database conversion', {
    mountPointId: mountPoint.id,
    filesMigrated: result.filesMigrated,
    filesAlreadyInDatabase: result.filesAlreadyInDatabase,
    documentsWritten: result.documentsWritten,
    blobsWritten: result.blobsWritten,
    filesSkipped: result.filesSkipped,
    leftBesideUploads: result.leftBesideUploads.length,
    errors: result.errors.length,
  });

  return result;
}

// ============================================================================
// DECONVERT: database → filesystem
// ============================================================================

/**
 * Validate that a target path is usable as a new filesystem-backed mount
 * basePath: absolute, and either nonexistent (will be created) or an
 * existing empty writable directory.
 */
export async function validateDeconvertTarget(targetPath: string): Promise<void> {
  if (!targetPath || !path.isAbsolute(targetPath)) {
    throw new Error('Target path must be an absolute filesystem path');
  }
  // Deconvert deletes the database copy once the files are written, so a
  // target in the container's own layer would leave the only copy somewhere
  // the next recreate destroys.
  await assertPersistentTarget(targetPath);
  let stat;
  try {
    stat = await fs.stat(targetPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      // Will be created during deconvert.
      return;
    }
    throw err;
  }
  if (!stat.isDirectory()) {
    throw new Error(`Target path exists but is not a directory: ${targetPath}`);
  }
  const entries = await fs.readdir(targetPath);
  if (entries.length > 0) {
    throw new Error(
      `Target directory is not empty: ${targetPath} (${entries.length} entries)`
    );
  }
  try {
    await fs.access(targetPath, fsConstants.W_OK);
  } catch {
    throw new Error(`Target directory is not writable: ${targetPath}`);
  }
}

/**
 * Write every document and blob in a database-backed store out to disk under
 * `targetPath`, and make a directory for each of its folders: the scan that
 * follows a conversion drops the row of a folder that has none, so an empty
 * folder would be gone. Reads only: nothing in the database changes here.
 *
 * Throws {@link DeconvertIncompleteError} when any of them could not be written,
 * so a caller can never go on to release the database copy of a file that is
 * not on disk.
 */
export async function writeStoreToDirectory(
  mountPoint: DocMountPoint,
  targetPath: string
): Promise<DeconvertResult> {
  if (mountPoint.mountType !== 'database') {
    throw new Error(
      `writeStoreToDirectory called on non-database mount point (type: ${mountPoint.mountType})`
    );
  }
  await validateDeconvertTarget(targetPath);
  await fs.mkdir(targetPath, { recursive: true });

  const repos = getRepositories();
  const result: DeconvertResult = {
    mountPointId: mountPoint.id,
    filesWritten: 0,
    foldersWritten: 0,
    blobsWritten: 0,
    bytesWritten: 0,
    errors: [],
  };

  logger.info('Starting database → filesystem conversion', {
    mountPointId: mountPoint.id,
    targetPath,
  });

  // What each write put on disk, checked again once every write is done.
  const written: Array<{ relativePath: string; absolutePath: string; sha256: string }> = [];

  const documents = await repos.docMountDocuments.findByMountPointId(mountPoint.id);
  for (const doc of documents) {
    try {
      const absolutePath = containedPath(targetPath, doc.relativePath);
      await fs.mkdir(path.dirname(absolutePath), { recursive: true });
      await fs.writeFile(absolutePath, doc.content, 'utf-8');
      const bytes = Buffer.byteLength(doc.content, 'utf-8');
      written.push({ relativePath: doc.relativePath, absolutePath, sha256: sha256OfString(doc.content) });
      result.filesWritten += 1;
      result.bytesWritten += bytes;
    } catch (err) {
      const msg = getErrorMessage(err);
      logger.error(
        'Failed to write database document to disk',
        {
          mountPointId: mountPoint.id,
          relativePath: doc.relativePath,
          error: msg,
        },
        toError(err)
      );
      result.errors.push({ relativePath: doc.relativePath, error: publicErrorMessage(err) });
    }
  }

  const blobs = await repos.docMountBlobs.listByMountPoint(mountPoint.id);
  for (const blob of blobs) {
    try {
      const absolutePath = containedPath(targetPath, blob.relativePath);
      const data = await repos.docMountBlobs.readData(blob.id);
      if (!data) {
        throw new Error('Blob bytes missing from repository');
      }
      await fs.mkdir(path.dirname(absolutePath), { recursive: true });
      await fs.writeFile(absolutePath, data);
      written.push({ relativePath: blob.relativePath, absolutePath, sha256: sha256OfBuffer(data) });
      result.blobsWritten += 1;
      result.bytesWritten += data.length;
    } catch (err) {
      const msg = getErrorMessage(err);
      logger.error(
        'Failed to write database blob to disk',
        {
          mountPointId: mountPoint.id,
          relativePath: blob.relativePath,
          error: msg,
        },
        toError(err)
      );
      result.errors.push({ relativePath: blob.relativePath, error: publicErrorMessage(err) });
    }
  }

  // After the files, so that a folder whose path a file has taken is what is named.
  const folders = await repos.docMountFolders.findByMountPointId(mountPoint.id);
  for (const folder of folders) {
    if (!folder.path) continue; // the root is the target directory itself
    try {
      await fs.mkdir(containedPath(targetPath, folder.path), { recursive: true });
      result.foldersWritten += 1;
    } catch (err) {
      logger.error('Failed to make a store folder on disk', {
        mountPointId: mountPoint.id,
        relativePath: folder.path,
        error: getErrorMessage(err),
      }, toError(err));
      result.errors.push({ relativePath: folder.path, error: publicErrorMessage(err) });
    }
  }
  // As for the files below: the list answers empty when it could not be read.
  const listedFolders = countStoreFolders(mountPoint.id);
  if (folders.length < listedFolders) {
    result.errors.push({
      relativePath: '',
      error: `the store lists ${listedFolders} folders but only ${folders.length} could be read`,
    });
  }

  // Every file the store lists must have been written. The two reads above
  // answer an empty list when they fail, and an empty list written out is an
  // empty folder that the store would then be pointed at. So the count comes
  // from a read that throws instead.
  const listed = countStoreLinks(mountPoint.id);
  if (written.length + result.errors.length < listed) {
    const have = new Set(written.map(w => foldStorePath(w.relativePath)));
    for (const e of result.errors) have.add(foldStorePath(e.relativePath));
    const links = await repos.docMountFileLinks.findByMountPointId(mountPoint.id);
    const missing = links.filter(l => !have.has(foldStorePath(l.relativePath)));
    for (const link of missing) {
      result.errors.push({ relativePath: link.relativePath, error: 'has no content in the database to write' });
    }
    if (missing.length === 0) {
      result.errors.push({
        relativePath: '',
        error: `the store lists ${listed} files but only ${written.length} could be read`,
      });
    }
  }

  // A write that reported success is not yet a file that is there. Two store
  // paths can be one name to the disk (`Café.md` and `CAFÉ.md` on a
  // case-insensitive volume), and the second write then replaces the first
  // without a word. Read everything back before anything is released.
  for (const file of written) {
    try {
      const onDisk = sha256OfBuffer(await fs.readFile(file.absolutePath));
      if (onDisk !== file.sha256) {
        result.errors.push({
          relativePath: file.relativePath,
          error: 'the file on disk is not what was written; another document may share its name on this disk',
        });
      }
    } catch (err) {
      logger.warn('A converted file could not be read back', { mountPointId: mountPoint.id, relativePath: file.relativePath, error: getErrorMessage(err) });
      result.errors.push({
        relativePath: file.relativePath,
        error: `could not be read back: ${publicErrorMessage(err)}`,
      });
    }
  }

  if (result.errors.length > 0) {
    logger.error('Database → filesystem conversion could not write every file; store left as it was', {
      mountPointId: mountPoint.id,
      targetPath,
      filesWritten: result.filesWritten,
      foldersWritten: result.foldersWritten,
      blobsWritten: result.blobsWritten,
      errors: result.errors.length,
    });
    throw new DeconvertIncompleteError(result, targetPath);
  }

  logger.info('Wrote database-backed store to disk', {
    mountPointId: mountPoint.id,
    targetPath,
    filesWritten: result.filesWritten,
    foldersWritten: result.foldersWritten,
    blobsWritten: result.blobsWritten,
    bytesWritten: result.bytesWritten,
  });

  return result;
}

/** What {@link adoptDiskAsSource} did. */
export interface AdoptDiskResult {
  linksAdopted: number;
  /** Links whose file was not on disk, or could not be re-pointed; left as they were. */
  linksLeft: number;
  /**
   * Stored files (pictures, PDFs and other uploads) at paths the store's
   * patterns do not admit: still read from the database, as an upload to a
   * folder-backed store is.
   */
  linksKeptInDatabase: number;
}

/**
 * Re-point every link of a store that has just been written to disk
 * ({@link writeStoreToDirectory}) at a filesystem-source content row, in
 * place. The link rows keep their ids, so their chunks and embeddings stay,
 * and the next scan finds each file unchanged. A database payload is collected
 * as its last link leaves it (`linkFilesystemFile`); one another store still
 * links stays, and the caller's orphan sweep catches anything left over.
 *
 * `mountPoint` is the store as it is NOW: filesystem-backed, with `basePath`
 * the directory that was written. A link whose file is not there is left
 * alone; the scan that follows a conversion decides what becomes of it.
 *
 * A stored file (a blob: a picture, a PDF, any upload kept as it came) at a
 * path the store's patterns do not admit is not re-pointed (#1157). The scan
 * that follows drops an entry for a file on disk it does not walk to, and the
 * entry is all that holds the picture's caption and its place in the store's
 * list. Left reading from the database, it is what an upload to a folder-backed
 * store always is, which the scan keeps; the copy written to disk is only a
 * copy. A text document at such a path is still re-pointed and then dropped
 * from the index, as the patterns ask: its file is on disk, whole.
 */
export async function adoptDiskAsSource(mountPoint: DocMountPoint): Promise<AdoptDiskResult> {
  const repos = getRepositories();
  const result: AdoptDiskResult = { linksAdopted: 0, linksLeft: 0, linksKeptInDatabase: 0 };
  const storedFiles = new Set(
    (await repos.docMountBlobs.listByMountPoint(mountPoint.id)).map(blob => foldStorePath(blob.relativePath)),
  );

  // Every link of the store: the store was database-backed until now, so each
  // read its bytes from the database, whatever its content row once said.
  const links = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointId(mountPoint.id));
  for (const link of links) {
    // Neither a file on disk nor an upload kept beside a folder shares its bytes
    // with a file in another store the way two database links can, so each leaves
    // its hard-link group.
    if (link.linkGroupId) await repos.docMountFileLinks.clearLinkGroup(link.id);
    if (storedFiles.has(foldStorePath(link.relativePath)) && !admittedByPatterns(mountPoint, link.relativePath)) {
      result.linksKeptInDatabase += 1;
      logger.debug('Left a stored file reading from the database: the store\'s patterns do not admit its path', {
        mountPointId: mountPoint.id,
        relativePath: link.relativePath,
      });
      continue;
    }
    try {
      const stat = await fs.stat(containedPath(mountPoint.basePath, link.relativePath));
      await repos.docMountFileLinks.linkFilesystemFile({
        mountPointId: mountPoint.id,
        relativePath: link.relativePath,
        fileName: link.fileName,
        fileType: link.fileType,
        sha256: link.sha256,
        fileSizeBytes: stat.size,
        lastModified: stat.mtime.toISOString(),
        conversionStatus: link.conversionStatus,
        conversionError: link.conversionError ?? null,
        plainTextLength: link.plainTextLength ?? null,
        chunkCount: link.chunkCount ?? 0,
        allowEmbed: link.allowEmbed,
        allowCharacterRead: link.allowCharacterRead,
        allowCharacterWrite: link.allowCharacterWrite,
        // Its bytes have just been written out and read back.
        replacesUpload: true,
      });
      result.linksAdopted += 1;
    } catch (err) {
      result.linksLeft += 1;
      logger.warn('Could not re-point a link at its file on disk; left as it was', {
        mountPointId: mountPoint.id,
        relativePath: link.relativePath,
        error: getErrorMessage(err),
      });
    }
  }

  logger.info('Re-pointed store links at their files on disk', {
    mountPointId: mountPoint.id,
    ...result,
  });
  return result;
}

// ============================================================================
// Internal helpers
// ============================================================================

/**
 * `relativePath` under `base`, refused when it would land outside, by its
 * real location as well as its spelling (the rule `resolveFsAbsolute` holds
 * for a store's own folder; a deconversion's target is not yet a store's).
 * The paths come from index rows, which an imported bundle can supply, and
 * what is at one on disk need not be what was indexed there.
 */
function containedPath(base: string, relativePath: string): string {
  try {
    return resolveInsideSync(base, relativePath, { realpath: true });
  } catch (err) {
    if (err instanceof PathOutsideBaseError) {
      throw new Error(`Path is outside the store directory: ${relativePath}`);
    }
    throw err;
  }
}

