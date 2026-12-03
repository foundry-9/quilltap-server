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

import fs from 'fs/promises';
import path from 'path';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { sha256OfBuffer, sha256OfString } from '@/lib/utils/sha256';
import { getRepositories } from '@/lib/repositories/factory';
import type { DocMountPoint, DocMountFile } from '@/lib/schemas/mount-index.types';
import { assertPersistentTarget } from './persistent-target';
import { detectBlobFileType, isValidUtf8 } from './path-utils';
import { isTextDocumentFileType } from '@/lib/schemas/mount-index.types';
import { foldStorePath } from './store-path-fold';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { PathOutsideBaseError, resolveInsideSync } from '@/lib/paths/resolve-inside';

const logger = createServiceLogger('MountIndex:Conversion');

export interface ConvertResult {
  mountPointId: string;
  filesMigrated: number;
  documentsWritten: number;
  blobsWritten: number;
  filesSkipped: number;
  errors: Array<{ relativePath: string; error: string }>;
}

export interface DeconvertResult {
  mountPointId: string;
  filesWritten: number;
  blobsWritten: number;
  bytesWritten: number;
  errors: Array<{ relativePath: string; error: string }>;
}

/**
 * A deconversion that could not write every file. Thrown before anything in
 * the database is touched: the store is still database-backed and whole, and
 * `result.errors` names the files that did not reach the disk. The target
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
      `${count} ${count === 1 ? 'file' : 'files'} could not be written to ${targetPath} ` +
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
 * Does NOT delete the user's original files on disk. The caller should
 * update the mount point (mountType = 'database', basePath = '') and detach
 * the filesystem watcher after this function returns.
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

  const repos = getRepositories();
  const result: ConvertResult = {
    mountPointId: mountPoint.id,
    filesMigrated: 0,
    documentsWritten: 0,
    blobsWritten: 0,
    filesSkipped: 0,
    errors: [],
  };

  const files = await repos.docMountFiles.findByMountPointId(mountPoint.id);
  logger.info('Starting filesystem → database conversion', {
    mountPointId: mountPoint.id,
    basePath: mountPoint.basePath,
    fileCount: files.length,
  });

  for (const file of files) {
    try {
      const absolutePath = containedPath(mountPoint.basePath, file.relativePath);
      let bytes: Buffer;
      try {
        bytes = await fs.readFile(absolutePath);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logger.warn('Source file missing during convert; dropping row and its chunks', {
          mountPointId: mountPoint.id,
          relativePath: file.relativePath,
          absolutePath,
          error: msg,
        });
        await repos.docMountFileLinks.deleteWithGC(file.id);
        result.filesSkipped += 1;
        result.errors.push({ relativePath: file.relativePath, error: `source missing: ${msg}` });
        continue;
      }

      // A database store holds text as a string. A text-named file that is
      // not valid UTF-8 would not survive that, so it keeps its bytes as a
      // blob instead. Every text type the store keeps as a document goes in as
      // one: a `.json` stored as a blob under a text type was a file the
      // database store looked for in its documents and did not find.
      const textType = isTextDocumentFileType(file.fileType) ? file.fileType : null;
      let contentRow: DocMountFile;
      if (textType && isValidUtf8(bytes)) {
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
        });
        contentRow = linked.file;
        result.documentsWritten += 1;
      } else {
        // pdf, docx, or text that is not UTF-8: the original bytes, as a blob.
        const isText = textType !== null;
        if (isText) {
          logger.warn('Text file is not valid UTF-8; stored as a blob so its bytes survive', {
            mountPointId: mountPoint.id,
            relativePath: file.relativePath,
          });
        }
        const blobFileType = isText ? 'blob' : detectBlobFileType(file.relativePath);
        const storedMimeType = mimeTypeForFileType(blobFileType);
        const sha256 = sha256OfBuffer(bytes);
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
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(
        'Failed to migrate file during filesystem → database conversion',
        {
          mountPointId: mountPoint.id,
          relativePath: file.relativePath,
          error: msg,
        },
        err instanceof Error ? err : undefined
      );
      result.errors.push({ relativePath: file.relativePath, error: msg });
    }
  }

  logger.info('Completed filesystem → database conversion', {
    mountPointId: mountPoint.id,
    filesMigrated: result.filesMigrated,
    documentsWritten: result.documentsWritten,
    blobsWritten: result.blobsWritten,
    filesSkipped: result.filesSkipped,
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
    await fs.access(targetPath, (await import('fs')).constants.W_OK);
  } catch {
    throw new Error(`Target directory is not writable: ${targetPath}`);
  }
}

/**
 * Write every document and blob in a database-backed store out to disk under
 * `targetPath`. Reads only: nothing in the database changes here.
 *
 * Throws {@link DeconvertIncompleteError} when any file could not be written,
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
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(
        'Failed to write database document to disk',
        {
          mountPointId: mountPoint.id,
          relativePath: doc.relativePath,
          error: msg,
        },
        err instanceof Error ? err : undefined
      );
      result.errors.push({ relativePath: doc.relativePath, error: msg });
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
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(
        'Failed to write database blob to disk',
        {
          mountPointId: mountPoint.id,
          relativePath: blob.relativePath,
          error: msg,
        },
        err instanceof Error ? err : undefined
      );
      result.errors.push({ relativePath: blob.relativePath, error: msg });
    }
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
      result.errors.push({
        relativePath: file.relativePath,
        error: `could not be read back: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  if (result.errors.length > 0) {
    logger.error('Database → filesystem conversion could not write every file; store left as it was', {
      mountPointId: mountPoint.id,
      targetPath,
      filesWritten: result.filesWritten,
      blobsWritten: result.blobsWritten,
      errors: result.errors.length,
    });
    throw new DeconvertIncompleteError(result, targetPath);
  }

  logger.info('Wrote database-backed store to disk', {
    mountPointId: mountPoint.id,
    targetPath,
    filesWritten: result.filesWritten,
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
 */
export async function adoptDiskAsSource(mountPoint: DocMountPoint): Promise<AdoptDiskResult> {
  const repos = getRepositories();
  const result: AdoptDiskResult = { linksAdopted: 0, linksLeft: 0 };

  // Every link of the store: the store was database-backed until now, so each
  // read its bytes from the database, whatever its content row once said.
  const links = await repos.docMountFileLinks.findByMountPointId(mountPoint.id);
  for (const link of links) {
    try {
      const stat = await fs.stat(containedPath(mountPoint.basePath, link.relativePath));
      // A file on disk cannot share its bytes with a file in another store the
      // way two database links can, so it leaves its hard-link group.
      if (link.linkGroupId) {
        await repos.docMountFileLinks.clearLinkGroup(link.id);
      }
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
      });
      result.linksAdopted += 1;
    } catch (err) {
      result.linksLeft += 1;
      logger.warn('Could not re-point a link at its file on disk; left as it was', {
        mountPointId: mountPoint.id,
        relativePath: link.relativePath,
        error: err instanceof Error ? err.message : String(err),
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
 * How many files a store lists. Reads the index directly and throws when it
 * cannot, where the repository's list reads answer `[]`: "the store is empty"
 * and "the store could not be read" must not look alike to a caller about to
 * release the database copy.
 */
function countStoreLinks(mountPointId: string): number {
  const db = getRawMountIndexDatabase();
  if (!db) throw new Error('Mount index database not initialized');
  const row = db
    .prepare('SELECT COUNT(*) AS c FROM doc_mount_file_links WHERE mountPointId = ?')
    .get(mountPointId) as { c: number };
  return row.c;
}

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

