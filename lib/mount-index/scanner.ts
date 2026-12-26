/**
 * Mount Point Scanner
 *
 * Core service that orchestrates scanning a single document mount point.
 * Walks the filesystem under the mount point's basePath, applies include/exclude
 * patterns, detects new/modified/deleted files, converts them to plain text,
 * chunks the text, and persists the results to the mount index database.
 *
 * Embedding jobs are NOT enqueued here — the scan runner handles that after
 * scanning completes, to avoid overwhelming the job queue during large scans.
 *
 * @module mount-index/scanner
 */

import path from 'path';
import fs from 'fs/promises';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { getRepositories } from '@/lib/repositories/factory';
import { convertBufferToPlainText, type SupportedFileType } from './converters';
import { chunkStoreFile } from './chunker';
import { textFileTypeFor } from './text-file-types';
import { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { policyFor } from '@/lib/doc-edit/document-policy';
import { isUnderDisguisesFolder } from '@/lib/disguises/folders';
import { assertBasePathAvailable, checkBasePathAvailability } from './base-path-availability';
import { foldStorePath } from './store-path-fold';
import { withIndexPathLock } from './index-path-lock';
import { isEvictedCloudPlaceholder } from '@/lib/files/cloud-placeholder';
import { walkTree } from '@/lib/files/walk';
import { locateEntry, PathOutsideBaseError, resolveInside } from '@/lib/paths/resolve-inside';
import { getErrorMessage } from '@/lib/error-utils';
import { isJobChild } from '@/lib/process/runtime';
import { publicErrorMessage } from '@/lib/public-error-text';

const logger = createServiceLogger('MountIndex:Scanner');

export interface ScanResult {
  mountPointId: string;
  filesScanned: number;
  filesNew: number;
  filesModified: number;
  filesDeleted: number;
  /**
   * Files left alone because a cloud-sync provider has evicted them to a
   * placeholder. Reading one would download it; the index keeps whatever it
   * had and the watcher catches the file when it comes back.
   */
  filesInCloud: number;
  chunksCreated: number;
  /**
   * Folder rows removed because their directory is no longer on disk and
   * nothing in the index is filed under them. Absent when none were.
   */
  foldersPruned?: number;
  errors: string[];
  /**
   * Set when the scan was refused because the store's folder could not be
   * reached: the operator-facing reason. Nothing was read and the index was
   * left exactly as it was.
   */
  unavailable?: string;
}

/** A ScanResult with every count at zero, for callers that build one by hand. */
export function emptyScanResult(mountPointId: string, errors: string[] = []): ScanResult {
  return {
    mountPointId,
    filesScanned: 0,
    filesNew: 0,
    filesModified: 0,
    filesDeleted: 0,
    filesInCloud: 0,
    chunksCreated: 0,
    errors,
  };
}

export type ProcessFileOutcome =
  | { status: 'unchanged' }
  | { status: 'unsupported' }
  | { status: 'empty' }
  | { status: 'in-cloud' }
  | { status: 'new'; chunksCreated: number }
  | { status: 'modified'; chunksCreated: number };

/**
 * The type the indexer converts a file as, from its extension in any case.
 * Every type here has a converter (`convertBufferToPlainText`); whether a
 * given store indexes the file is {@link indexedFileType}.
 *
 * @param filePath - File path (relative or absolute)
 * @returns The logical file type, or null if the indexer cannot read it
 */
export function detectFileType(filePath: string): SupportedFileType | null {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (ext === '.docx') return 'docx';
  // Every text file, by the one text-file door (#768).
  return textFileTypeFor(filePath);
}

/** A store-relative path's segments, split on either separator. */
function pathSegments(relativePath: string): string[] {
  return relativePath.split(/[\\/]/);
}

/**
 * Check if a relative path matches a glob-like pattern (simple implementation).
 * Supports:
 *  - `*.md`, `*.txt` — file extension matching
 *  - `.git`, `node_modules` — directory/file name matching against any path segment
 *
 * Letters are compared without regard to case (ASCII, the way the index folds
 * paths), so `*.pdf` takes `Report.PDF` and `.trash` takes `.Trash` (#400).
 *
 * @param relativePath - Path relative to the mount point basePath
 * @param pattern      - The include/exclude pattern
 * @returns True if the path matches the pattern
 */
export function matchesPattern(relativePath: string, pattern: string): boolean {
  const folded = foldStorePath(pattern);
  if (pattern.startsWith('*.')) {
    // File extension match — compare the suffix after the '*'
    return foldStorePath(relativePath).endsWith(folded.substring(1));
  }
  // Directory/file name match — check if any path segment matches exactly
  return pathSegments(relativePath).some(seg => foldStorePath(seg) === folded);
}

/** Include patterns: an empty list takes every file, otherwise one must match. */
function includedByPatterns(relativePath: string, includePatterns: readonly string[]): boolean {
  return includePatterns.length === 0 || includePatterns.some(pattern => matchesPattern(relativePath, pattern));
}

/**
 * Exclude patterns, applied as the walk applies them: to every folder on the
 * way down and then to the file, so a file inside an excluded folder is out.
 */
function excludedByPatterns(relativePath: string, excludePatterns: readonly string[]): boolean {
  if (excludePatterns.length === 0) return false;
  const segments = pathSegments(relativePath);
  for (let depth = 1; depth <= segments.length; depth++) {
    const atDepth = segments.slice(0, depth).join('/');
    if (excludePatterns.some(pattern => matchesPattern(atDepth, pattern))) return true;
  }
  return false;
}

/**
 * Whether a store indexes this path, and as what: the one file-type gate
 * every indexer asks (#400) — the scan and the watcher, the document core's
 * re-chunk after a write, an operator reindex.
 *
 * A folder-backed store indexes a file whose type the indexer can read and
 * whose path its include and exclude patterns admit, exactly the files a
 * scan walks to. A database-backed store has nothing to walk: what its
 * writers put in it is indexed by type alone.
 *
 * Two indexers that disagreed here are how a `.json` a tool wrote into a
 * folder store was chunked at once and then dropped by the next scan.
 *
 * @returns the type to convert the file as, or null when the store does not index it
 */
export function indexedFileType(
  mountPoint: Pick<DocMountPoint, 'mountType' | 'includePatterns' | 'excludePatterns'>,
  relativePath: string,
): SupportedFileType | null {
  const fileType = detectFileType(relativePath);
  if (!fileType || mountPoint.mountType === 'database') return fileType;
  if (excludedByPatterns(relativePath, mountPoint.excludePatterns ?? [])) return null;
  return includedByPatterns(relativePath, mountPoint.includePatterns ?? []) ? fileType : null;
}

/**
 * Recursively walk a directory, yielding files that match include patterns
 * and don't match exclude patterns. Symlinks are skipped.
 *
 * @param basePath        - Absolute root path of the mount point
 * @param includePatterns - Glob-like patterns for files to include
 * @param excludePatterns - Glob-like patterns for files/directories to exclude
 * @param currentRelative - Relative folder to start from; default the root
 * @param unreadable      - Collects each directory the walk could not read
 *                          (`''` for the root). A caller that deletes what the
 *                          walk did not see must pass this: a directory that
 *                          could not be read says nothing about its contents.
 * @returns Array of { relativePath, absolutePath } for matching files
 */
export async function walkDirectory(
  basePath: string,
  includePatterns: string[],
  excludePatterns: string[],
  currentRelative: string = '',
  unreadable?: string[],
): Promise<{ relativePath: string; absolutePath: string }[]> {
  const results: { relativePath: string; absolutePath: string }[] = [];

  await walkTree(
    basePath,
    ({ relativePath, absolutePath, dirent }) => {
      if (dirent.isSymbolicLink()) return false;
      // Exclude patterns apply to directory and file names alike
      if (excludePatterns.some(pattern => matchesPattern(relativePath, pattern))) return false;
      if (dirent.isDirectory()) return true;
      // Include patterns: empty list means "all", otherwise must match one
      if (dirent.isFile() && includedByPatterns(relativePath, includePatterns)) {
        results.push({ relativePath, absolutePath });
      }
      return false;
    },
    {
      from: currentRelative,
      onReadError: (relativeDir, err) => {
        unreadable?.push(relativeDir);
        logger.warn('Unable to read directory during walk', {
          path: relativeDir ? path.join(basePath, relativeDir) : basePath,
          error: getErrorMessage(err),
        });
      },
    },
  );

  return results;
}

/** True when `relativePath` is `dir` or lies beneath it (native separators). */
function isAtOrUnder(relativePath: string, dir: string): boolean {
  return dir === '' || relativePath === dir || relativePath.startsWith(dir + path.sep);
}

/** True for the errors that mean a path is not there, rather than unreadable. */
function isNotThereError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * Whether a walk of the store made now would list this indexed path.
 *
 * The scan lists the index after it has walked the disk, so a file written
 * and indexed (or moved) in between is in the index and not in the walk
 * (#941). This looks again, for that one path, by the walk's own rules: the
 * patterns must still admit it, no part of it may be a symlink, and the disk
 * must list it under the spelling the index has. The last is why a bare stat
 * will not do: a disk that ignores case or Unicode normalization answers for
 * the old spelling of a file the walk has just indexed under its new one.
 *
 * A look that fails for any reason but "not there" answers true: a read that
 * failed is no evidence that the file is gone.
 */
async function isListedOnDiskNow(mountPoint: DocMountPoint, relativePath: string): Promise<boolean> {
  if (
    excludedByPatterns(relativePath, mountPoint.excludePatterns) ||
    !includedByPatterns(relativePath, mountPoint.includePatterns)
  ) {
    return false;
  }

  try {
    // The usual answer, without listing a directory: it is gone.
    await fs.lstat(await resolveInside(mountPoint.basePath, relativePath, { realpath: true }));
  } catch (err) {
    // Out of the store, or round in a circle: only by a symlink, which no walk follows.
    const throughSymlink = err instanceof PathOutsideBaseError || (err as NodeJS.ErrnoException).code === 'ELOOP';
    if (throughSymlink) return false;
    // Nothing is there when the store's own folder has gone (a drive unplugged
    // since the walk), and that says nothing about the file.
    if (isNotThereError(err) && (await checkBasePathAvailability(mountPoint.basePath)).available) return false;
    logger.warn('Could not check an indexed file on disk; its index entry is kept', {
      mountPointId: mountPoint.id,
      relativePath,
      error: getErrorMessage(err),
    });
    return true;
  }

  const wanted = foldStorePath(pathSegments(relativePath).join('/'));
  let listed = false;
  await walkTree(
    mountPoint.basePath,
    ({ relativePath: walked, dirent }) => {
      const found = foldStorePath(walked);
      if (found === wanted) listed ||= dirent.isFile();
      return dirent.isDirectory() && wanted.startsWith(`${found}/`);
    },
    {
      separator: 'posix',
      onReadError: (relativeDir, err) => {
        if (isNotThereError(err)) return;
        listed = true;
        logger.warn('Could not list a folder to check an indexed file; its index entry is kept', {
          mountPointId: mountPoint.id,
          relativePath,
          folder: relativeDir,
          error: getErrorMessage(err),
        });
      },
    },
  );
  return listed;
}

/**
 * Remove the folder rows of a folder-backed store whose directory has gone.
 *
 * Indexing a file records its folders as rows, and nothing else took them
 * away again: a directory renamed or deleted outside Quilltap (Finder,
 * Obsidian, git) left a row the browser went on showing as an empty folder
 * that could not be opened or deleted. Run after the stale-file pass, so the
 * files that were in such a directory have already left the index.
 *
 * A row survives when its directory is still there, when the walk could not
 * read it (absence proves nothing), or when a file or a surviving folder row
 * is still filed under it.
 *
 * @returns how many rows were removed
 */
async function pruneFolderRowsWithoutDirectory(
  mountPoint: DocMountPoint,
  unreadableDirs: readonly string[],
): Promise<number> {
  const repos = getRepositories();
  const rows = await repos.docMountFolders.findByMountPointId(mountPoint.id);
  if (rows.length === 0) return 0;

  const unreadable = unreadableDirs.map(dir => dir.split(path.sep).join('/'));
  const underUnreadable = (folderPath: string): boolean =>
    unreadable.some(dir => dir === '' || folderPath === dir || folderPath.startsWith(`${dir}/`));

  const gone = new Set<string>();
  for (const row of rows) {
    if (underUnreadable(row.path)) continue;
    try {
      const stat = await fs.stat(await resolveInside(mountPoint.basePath, row.path));
      if (!stat.isDirectory()) gone.add(row.id);
    } catch (err) {
      if (isNotThereError(err)) gone.add(row.id);
    }
  }
  if (gone.size === 0) return 0;

  // Only now is the store's link list worth reading: most scans find nothing gone.
  const links = await repos.docMountFileLinks.findByMountPointId(mountPoint.id);
  const filedUnder = new Set(links.map(link => link.folderId).filter((id): id is string => !!id));
  const childRows = new Map<string, number>();
  for (const row of rows) {
    if (row.parentId) childRows.set(row.parentId, (childRows.get(row.parentId) ?? 0) + 1);
  }

  let pruned = 0;
  const deepestFirst = [...rows].sort((a, b) => b.path.split('/').length - a.path.split('/').length);
  for (const row of deepestFirst) {
    if (!gone.has(row.id) || filedUnder.has(row.id) || (childRows.get(row.id) ?? 0) > 0) continue;
    await repos.docMountFolders.delete(row.id);
    if (row.parentId) childRows.set(row.parentId, (childRows.get(row.parentId) ?? 1) - 1);
    pruned++;
  }

  logger.debug('Checked folder rows against the directories on disk', {
    mountPointId: mountPoint.id,
    folderRows: rows.length,
    directoriesGone: gone.size,
    pruned,
  });
  return pruned;
}

type LinkFilesystemFileInput = Parameters<
  ReturnType<typeof getRepositories>['docMountFileLinks']['linkFilesystemFile']
>[0];

/**
 * Record a file on disk in the index: its link and content row, and its
 * chunks. The chunks and the link's chunk count change in one transaction
 * (`replaceForLink`); the link's own upsert is a second one, and the order
 * of the two is what makes a failure between them heal at the next scan:
 *
 *  - a file already indexed gets its chunks first, keyed to its link, and its
 *    new bytes recorded after. Fail in between and the link still carries the
 *    old sha, so the next scan sees the file as changed and does it again;
 *  - a new file's link is created first, with no chunks, and taken out again
 *    if its chunks cannot be written, so the next scan sees it as new.
 */
async function recordIndexedFile(
  existingLinkId: string | null,
  link: Omit<LinkFilesystemFileInput, 'chunkCount'>,
  chunks: ReturnType<typeof chunkStoreFile>,
): Promise<void> {
  const repos = getRepositories();
  if (existingLinkId) {
    await repos.docMountChunks.replaceForLink(existingLinkId, link.mountPointId, chunks);
    await repos.docMountFileLinks.linkFilesystemFile({ ...link, chunkCount: chunks.length });
    return;
  }
  const created = await repos.docMountFileLinks.linkFilesystemFile({ ...link, chunkCount: 0 });
  try {
    await repos.docMountChunks.replaceForLink(created.id, link.mountPointId, chunks);
  } catch (err) {
    logger.warn('Could not write the chunks of a newly indexed file; taking its link out again', {
      mountPointId: link.mountPointId,
      relativePath: link.relativePath,
      error: getErrorMessage(err),
    });
    await repos.docMountFileLinks.deleteWithGC(created.id).catch(gcErr => {
      logger.warn('Could not take out the link of a file whose chunks failed; the next scan may skip it', {
        mountPointId: link.mountPointId,
        relativePath: link.relativePath,
        error: getErrorMessage(gcErr),
      });
    });
    throw err;
  }
}

/**
 * Process a single file under a mount point — hash, compare, convert, chunk,
 * and persist if changed. Does NOT enqueue embedding jobs; callers are
 * responsible for that.
 *
 * This is the one way a file on disk is indexed: the scan, the watcher, the
 * store's file operations and the document core's re-chunk after a write
 * (`reindexSingleFile`) all come here. A path the store does not index
 * ({@link indexedFileType}) is `unsupported`, whoever asks, with one
 * exception: a picture or other file the indexer cannot read that already has
 * an entry (a Deconvert leaves them) has that entry's hash kept true to the
 * disk ({@link refreshUnreadableFile}). Indexers of the same file run one
 * after another (`withIndexPathLock`).
 *
 * Idempotent: if the on-disk sha256 matches the stored record, returns
 * { status: 'unchanged' } without touching the database. `force` (the
 * operator's forced reindex) takes the same pass over unchanged bytes too,
 * so the link's chunks, type and policy flags are rebuilt from the file.
 *
 * A file evicted to a cloud placeholder returns { status: 'in-cloud' } before
 * anything reads it — hashing it would make iCloud or OneDrive download it.
 * Its index entry, if any, is left as it was.
 *
 * Parent process only. In the job child the index writes would wait for the
 * job to end and then undo what the watcher had recorded meanwhile, so it
 * throws before the first one; the child sends a `file-written` change through
 * `changeFolderStoreIndex` (`folder-store-index.ts`) instead (#1121).
 *
 * @param mountPoint   - The mount point this file belongs to
 * @param absolutePath - Full path to the file on disk
 * @param relativePath - Path relative to the mount point's basePath
 * @param options.force - Index the file even when its bytes are unchanged
 * @param options.overUpload - Quilltap wrote the file, perhaps over an upload kept
 *   in the database; an entry of that upload becomes the file's
 */
export async function processMountFile(
  mountPoint: DocMountPoint,
  absolutePath: string,
  relativePath: string,
  options: { force?: boolean; overUpload?: boolean } = {},
): Promise<ProcessFileOutcome> {
  if (isJobChild()) {
    throw new Error('processMountFile runs in the parent; the job child goes through changeFolderStoreIndex');
  }
  const fileType = indexedFileType(mountPoint, relativePath);
  if (!fileType) {
    // A type the indexer reads was turned away by the store's patterns, and a
    // database-backed store has no file on disk: neither has anything to refresh.
    if (mountPoint.mountType === 'database' || detectFileType(relativePath)) return { status: 'unsupported' };
    return withIndexPathLock(mountPoint.id, relativePath, () =>
      refreshUnreadableFile(mountPoint, absolutePath, relativePath, !!options.overUpload),
    );
  }

  return withIndexPathLock(mountPoint.id, relativePath, () =>
    indexFileOnDisk(mountPoint, absolutePath, relativePath, fileType, !!options.force),
  );
}

/**
 * {@link processMountFile}'s pass over a file of a type the indexer cannot
 * read (a picture, a recording), behind its indexing lock.
 *
 * A folder-backed store does not index such a file, so one with no entry stays
 * `unsupported` and is not read. A store that was deconverted keeps the
 * entries its files had in the database, though, and what is served by an
 * entry's id trusts its sha256: the thumbnail's cache key and both `ETag`s. So
 * an entry that names a file on disk follows the file's bytes (#1032). Only
 * the content row, size and date change: the caption, the link's own text and
 * its chunks were never derived from the bytes, and nothing is extracted. An
 * entry whose bytes the store keeps in the database is not the disk's to change,
 * except after Quilltap has itself written the file over it (`overUpload`): the
 * entry then becomes the file's, or it would go on serving the replaced bytes.
 */
async function refreshUnreadableFile(
  mountPoint: DocMountPoint,
  absolutePath: string,
  relativePath: string,
  overUpload: boolean,
): Promise<ProcessFileOutcome> {
  const repos = getRepositories();
  const existing = await repos.docMountFileLinks.findByMountPointAndPath(mountPoint.id, relativePath);
  const replacesUpload = overUpload && existing?.source === 'database';
  if (!existing || (existing.source !== 'filesystem' && !replacesUpload)) return { status: 'unsupported' };

  const stat = await fs.stat(absolutePath);
  if (isEvictedCloudPlaceholder(stat)) return { status: 'in-cloud' };

  const bytes = await fs.readFile(absolutePath);
  const sha256 = sha256OfBuffer(bytes);
  // Nothing is converted here, so `failed` can only be a scan's note that it
  // could not read the file. It has been read now.
  const failedBefore = existing.conversionStatus === 'failed';
  const conversion = failedBefore
    ? { conversionStatus: existing.plainTextLength ? 'converted' as const : 'skipped' as const, conversionError: null }
    : { conversionStatus: existing.conversionStatus, conversionError: existing.conversionError ?? null };

  if (existing.sha256 === sha256 && !replacesUpload) {
    if (failedBefore) {
      await repos.docMountFileLinks.update(existing.id, { ...conversion });
      logger.debug('Cleared the failure of an indexed file that can be read again', {
        mountPointId: mountPoint.id,
        relativePath,
      });
    }
    return { status: 'unchanged' };
  }

  await repos.docMountFileLinks.linkFilesystemFile({
    mountPointId: mountPoint.id,
    relativePath,
    fileName: path.basename(relativePath),
    fileType: existing.fileType,
    sha256,
    fileSizeBytes: bytes.length,
    lastModified: stat.mtime.toISOString(),
    ...conversion,
    plainTextLength: existing.plainTextLength ?? null,
    chunkCount: existing.chunkCount ?? 0,
    allowEmbed: existing.allowEmbed,
    allowCharacterRead: existing.allowCharacterRead,
    allowCharacterWrite: existing.allowCharacterWrite,
  });
  logger.debug('Recorded the new bytes of an indexed file the indexer does not read', {
    mountPointId: mountPoint.id,
    relativePath,
    linkId: existing.id,
    replacesUpload,
    fromSha256: existing.sha256,
    toSha256: sha256,
  });
  return { status: 'modified', chunksCreated: 0 };
}

/** {@link processMountFile}'s pass over one file, behind its indexing lock. */
async function indexFileOnDisk(
  mountPoint: DocMountPoint,
  absolutePath: string,
  relativePath: string,
  fileType: SupportedFileType,
  force: boolean,
): Promise<ProcessFileOutcome> {
  const repos = getRepositories();

  const stat = await fs.stat(absolutePath);
  // No per-file log here: a scan of an iCloud-synced folder meets thousands
  // of these and rolled the log over several times. scanMountPoint logs one
  // summary line; the watcher logs its single file.
  if (isEvictedCloudPlaceholder(stat)) {
    return { status: 'in-cloud' };
  }

  // One read: the bytes that are hashed are the bytes that are chunked.
  const bytes = await fs.readFile(absolutePath);
  const sha256 = sha256OfBuffer(bytes);
  const existing = await repos.docMountFileLinks.findByMountPointAndPath(
    mountPoint.id,
    relativePath
  );

  if (existing && existing.sha256 === sha256 && force) {
    logger.debug('Indexing a file with unchanged bytes again: forced', {
      mountPointId: mountPoint.id,
      relativePath,
    });
  } else if (existing && existing.sha256 === sha256) {
    // The lookup above is case-insensitive, so the same bytes under a
    // re-cased name are still "unchanged". The disk names the file: take its
    // spelling, and keep the chunks and embeddings.
    if (existing.relativePath !== relativePath) {
      await repos.docMountFileLinks.moveLink(existing.id, {
        mountPointId: mountPoint.id,
        relativePath,
        fileName: path.basename(relativePath),
        folderId: existing.folderId ?? null,
      });
      logger.debug('Adopted a re-cased path for an unchanged file', {
        mountPointId: mountPoint.id,
        from: existing.relativePath,
        to: relativePath,
      });
    }
    // Unchanged bytes keep their flags — unless the path closes them: a file
    // already under `Disguises/` when the folder became closed to characters
    // is closed by its next scan, not only by its next write.
    if (isUnderDisguisesFolder(relativePath) && (existing.allowCharacterRead || existing.allowCharacterWrite || existing.allowEmbed)) {
      const closed = policyFor(relativePath, fileType, null);
      await repos.docMountFileLinks.updatePolicyFlags(existing.id, {
        allowEmbed: closed.embed,
        allowCharacterRead: closed.characterRead,
        allowCharacterWrite: closed.characterWrite,
      });
      logger.debug('Closed an unchanged file under Disguises/ to characters', {
        mountPointId: mountPoint.id,
        relativePath,
      });
    }
    // Elsewhere, an unchanged Markdown file is closed where its own
    // frontmatter closes it and the link does not: a file moved out of
    // `Disguises/` is re-opened by its path alone (the link kept no record of
    // what the file asked for), and this pass is what applies the file's own
    // settings again (#429). It only ever closes; it never opens a flag.
    else if (fileType === 'markdown' && (existing.allowCharacterRead || existing.allowCharacterWrite || existing.allowEmbed)) {
      const asked = policyFor(relativePath, fileType, bytes.toString('utf8'));
      const allowEmbed = existing.allowEmbed && asked.embed;
      const allowCharacterRead = existing.allowCharacterRead && asked.characterRead;
      const allowCharacterWrite = existing.allowCharacterWrite && asked.characterWrite;
      if (
        allowEmbed !== existing.allowEmbed ||
        allowCharacterRead !== existing.allowCharacterRead ||
        allowCharacterWrite !== existing.allowCharacterWrite
      ) {
        await repos.docMountFileLinks.updatePolicyFlags(existing.id, {
          allowEmbed,
          allowCharacterRead,
          allowCharacterWrite,
        });
        logger.debug('Closed an unchanged Markdown file as its frontmatter asks', {
          mountPointId: mountPoint.id,
          relativePath,
          allowEmbed,
          allowCharacterRead,
          allowCharacterWrite,
        });
      }
    }
    return { status: 'unchanged' };
  }

  // The text chunked is the text a database-backed store chunks for the same
  // file (`convertBufferToPlainText`): a text file's own characters, its
  // Markdown headings included, and the extracted text of a PDF or DOCX. The
  // stripped Markdown this path used to chunk had lost every `#`, so no chunk
  // of a folder-backed store ever knew its section (#400).
  const text = await convertBufferToPlainText(bytes, fileType);
  const content = {
    mountPointId: mountPoint.id,
    relativePath,
    fileName: path.basename(relativePath),
    fileType,
    sha256,
    fileSizeBytes: stat.size,
    lastModified: stat.mtime.toISOString(),
    conversionStatus: 'converted' as const,
  };

  if (!text || text.trim().length === 0) {
    if (!existing) return { status: 'empty' };
    // An indexed file that now has no text: its old chunks describe content
    // that is gone. Retire them and record the new bytes, so search stops
    // answering from the previous revision and the next scan sees the file
    // as unchanged instead of converting it again.
    await recordIndexedFile(existing.id, {
      ...content,
      plainTextLength: 0,
      allowEmbed: existing.allowEmbed,
      allowCharacterRead: existing.allowCharacterRead,
      allowCharacterWrite: existing.allowCharacterWrite,
    }, []);
    logger.debug('Retired the chunks of a file that no longer has text', {
      mountPointId: mountPoint.id,
      relativePath,
    });
    return { status: 'modified', chunksCreated: 0 };
  }

  const chunks = chunkStoreFile(relativePath, text);

  // Per-document policy (`policyFor`): closed under `Disguises/`; elsewhere
  // the markdown frontmatter, which the text still carries. Non-markdown files
  // keep the permissive defaults.
  const policy = policyFor(relativePath, fileType, text);

  // linkFilesystemFile finds-or-creates the content row by sha (keeping its
  // UUID stable across rewrites) and (re)points the link at the new content.
  await recordIndexedFile(existing?.id ?? null, {
    ...content,
    plainTextLength: text.length,
    allowEmbed: policy.embed,
    allowCharacterRead: policy.characterRead,
    allowCharacterWrite: policy.characterWrite,
  }, chunks);

  const outcome: 'new' | 'modified' = existing ? 'modified' : 'new';
  logger.debug('Indexed a file on disk', {
    mountPointId: mountPoint.id,
    relativePath,
    fileType,
    status: outcome,
    chunks: chunks.length,
    withHeadings: chunks.filter(chunk => chunk.headingContext).length,
  });
  return { status: outcome, chunksCreated: chunks.length };
}

/**
 * Remove a file and its chunks from the mount index. Waits for any indexer
 * of the same file to finish first, so a removal never lands between another
 * pass's lookup of the link and its write.
 *
 * @param mountPointId - The mount point containing the file
 * @param relativePath - Path relative to the mount point's basePath
 * @param options.unless - Asked behind the file's indexing lock, just before
 *                         the removal: true leaves the record where it is
 * @returns true if a record was removed, false if none existed or it was kept
 */
export async function removeMountFile(
  mountPointId: string,
  relativePath: string,
  options: { unless?: () => Promise<boolean> } = {},
): Promise<boolean> {
  return withIndexPathLock(mountPointId, relativePath, async () => {
    const repos = getRepositories();

    const existing = await repos.docMountFileLinks.findByMountPointAndPath(
      mountPointId,
      relativePath
    );
    if (!existing) return false;
    if (await options.unless?.()) {
      logger.debug('Kept a file in the index: its removal no longer applies', { mountPointId, relativePath });
      return false;
    }

    await repos.docMountFileLinks.deleteWithGC(existing.id);
    logger.debug('Removed a file from the index', { mountPointId, relativePath });
    return true;
  });
}

/**
 * Recompute and persist a mount point's aggregate totals (file count,
 * chunk count, total bytes). Called after any mutation that could
 * affect the rollups.
 */
export async function updateMountPointTotals(mountPointId: string): Promise<void> {
  const repos = getRepositories();
  // Counted in SQL: the folder watcher calls this after every change it sees,
  // and building a row per file each time is the cost a burst of changes
  // must not pay.
  const totals = await repos.docMountFiles.countByMountPointId(mountPointId);
  if (!totals) {
    logger.debug('Store totals left as they were: the mount index could not be counted', { mountPointId });
    return;
  }
  await repos.docMountPoints.updateLastScanned(
    mountPointId,
    totals.files,
    totals.linkChunks,
    totals.bytes
  );
}

/**
 * Scan a single mount point: walk the filesystem, detect changes,
 * convert files to plain text, chunk, and persist to the database.
 *
 * A caller that has claimed the store (`docMountPoints.beginScan`) passes
 * `claimed: true`, and the scan leaves the claim's `scanning` mark as it is
 * rather than writing it again; every path still settles it (`idle` when the
 * totals are written, `error` when the scan cannot run).
 *
 * @param mountPoint - The mount point configuration to scan
 * @param opts.claimed - The caller already holds the store's scan claim
 * @returns ScanResult with counts and any errors encountered
 */
export async function scanMountPoint(
  mountPoint: DocMountPoint,
  opts: { claimed?: boolean } = {},
): Promise<ScanResult> {
  const repos = getRepositories();
  const result = emptyScanResult(mountPoint.id);
  const markScanning = async () => {
    if (opts.claimed) {
      logger.debug('Scan runs under the caller\'s claim', { mountPointId: mountPoint.id });
      return;
    }
    await repos.docMountPoints.updateScanStatus(mountPoint.id, 'scanning');
  };

  // Database-backed stores have no filesystem to walk. Delegate to
  // rescanDatabaseMountPoint, which re-emits write events so the embedding
  // scheduler rechunks every document.
  if (mountPoint.mountType === 'database') {
    logger.info('Starting database-backed mount point rescan', {
      mountPointId: mountPoint.id,
      name: mountPoint.name,
    });
    await markScanning();
    try {
      const { rescanDatabaseMountPoint } = await import('./database-store');
      const count = await rescanDatabaseMountPoint(mountPoint);
      result.filesScanned = count;
      result.filesModified = count;
      await updateMountPointTotals(mountPoint.id);
    } catch (error) {
      const errorMsg = getErrorMessage(error);
      logger.error('Database-backed rescan failed', {
        mountPointId: mountPoint.id,
        error: errorMsg,
      });
      await repos.docMountPoints.updateScanStatus(mountPoint.id, 'error', publicErrorMessage(error));
      result.errors.push(`Rescan failed: ${publicErrorMessage(error)}`);
    }
    return result;
  }

  // A folder that is not there (an unmounted drive, an offline share, a host
  // path this container was never given) is not an empty folder. Walking it
  // would find nothing, and the stale sweep below would then delete the whole
  // index, chunks and embeddings included. Refuse instead, for every caller.
  const availability = await checkBasePathAvailability(mountPoint.basePath);
  if (!availability.available) {
    logger.warn('Mount point base path is not available; scan refused, index left as it is', {
      mountPointId: mountPoint.id,
      basePath: mountPoint.basePath,
      reason: availability.reason,
    });
    await repos.docMountPoints.updateScanStatus(mountPoint.id, 'error', availability.storeMessage);
    result.errors.push(availability.storeMessage);
    result.unavailable = availability.storeMessage;
    return result;
  }

  logger.info('Starting mount point scan', {
    mountPointId: mountPoint.id,
    basePath: mountPoint.basePath,
    name: mountPoint.name,
  });

  // 1. Update scan status to 'scanning' (unless the caller's claim already did)
  await markScanning();

  try {
    // 2. Walk filesystem to get all matching files
    const unreadableDirs: string[] = [];
    const filesOnDisk = await walkDirectory(
      mountPoint.basePath,
      mountPoint.includePatterns,
      mountPoint.excludePatterns,
      '',
      unreadableDirs,
    );
    if (unreadableDirs.includes('')) {
      // The root was there a moment ago and could not be listed now.
      throw new Error("The store's folder could not be read");
    }
    result.filesScanned = filesOnDisk.length;

    // 3. Get existing files from database for this mount point. Keyed the way
    //    the index compares paths (ASCII case folded), so a file re-cased on
    //    disk is the same entry, not one deleted and one new.
    const existingFiles = await repos.docMountFiles.findByMountPointId(mountPoint.id);
    const existingByPath = new Map(existingFiles.map(f => [foldStorePath(f.relativePath), f]));

    // 4. Track which paths we see on disk (for stale detection). A cloud
    //    placeholder counts as seen, so its index entry survives the sweep.
    const seenPaths = new Set<string>();

    // 5. Process each file on disk
    for (const { relativePath, absolutePath } of filesOnDisk) {
      seenPaths.add(foldStorePath(relativePath));

      try {
        const outcome = await processMountFile(mountPoint, absolutePath, relativePath);
        switch (outcome.status) {
          case 'unsupported':
            continue;
          case 'unchanged':
            continue;
          case 'empty':
            continue;
          case 'in-cloud':
            result.filesInCloud++;
            continue;
          case 'new':
            result.filesNew++;
            result.chunksCreated += outcome.chunksCreated;
            break;
          case 'modified':
            result.filesModified++;
            result.chunksCreated += outcome.chunksCreated;
            break;
        }
      } catch (fileError) {
        const errorMsg = getErrorMessage(fileError);
        logger.warn('Error processing file during mount scan', {
          relativePath,
          error: errorMsg,
        });
        result.errors.push(`${relativePath}: ${publicErrorMessage(fileError)}`);

        // Try to mark the link as failed if it exists in DB.
        const existing = existingByPath.get(foldStorePath(relativePath));
        if (existing) {
          await repos.docMountFileLinks.update(existing.id, {
            conversionStatus: 'failed',
            conversionError: publicErrorMessage(fileError),
          }).catch(() => {});
        }
      }
    }

    // 6. Detect deleted files (in DB but not on disk). A file under a
    //    directory the walk could not read was not looked for, so its absence
    //    from `seenPaths` means nothing: it keeps its index entry. Nor does a
    //    file whose bytes the store keeps in the database (a blob written with
    //    `assetStorage: 'database'`, e.g. a Console attachment in Quilltap
    //    General after a Deconvert): it was never on disk, and removing its
    //    link would garbage-collect the only copy of the bytes. And the walk
    //    is older than the index it is held against: a file written or moved
    //    since is looked for again before its entry goes (#941).
    let keptUnderUnreadable = 0;
    let keptDatabaseHeld = 0;
    let keptOnDisk = 0;
    for (const [foldedPath, existing] of existingByPath) {
      if (seenPaths.has(foldedPath)) continue;
      if (existing.source === 'database') {
        keptDatabaseHeld++;
        continue;
      }
      if (unreadableDirs.some(dir => isAtOrUnder(existing.relativePath, dir))) {
        keptUnderUnreadable++;
        continue;
      }
      const removed = await removeMountFile(mountPoint.id, existing.relativePath, {
        unless: async () => {
          const onDisk = await isListedOnDiskNow(mountPoint, existing.relativePath);
          if (onDisk) keptOnDisk++;
          return onDisk;
        },
      });
      if (removed) result.filesDeleted++;
    }
    if (keptOnDisk > 0) {
      logger.debug('Scan kept indexed files its walk had missed', {
        mountPointId: mountPoint.id,
        filesKept: keptOnDisk,
      });
    }
    if (keptDatabaseHeld > 0) {
      logger.debug('Scan kept database-held files that have no copy on disk', {
        mountPointId: mountPoint.id,
        filesKept: keptDatabaseHeld,
      });
    }
    if (unreadableDirs.length > 0) {
      result.errors.push(
        ...unreadableDirs.map(dir => `${dir}: directory could not be read; its files were left as indexed`),
      );
      logger.warn('Scan could not read some directories; their indexed files were kept', {
        mountPointId: mountPoint.id,
        unreadableDirs: unreadableDirs.length,
        filesKept: keptUnderUnreadable,
      });
    }

    // 7. Folder rows whose directory left with those files.
    const foldersPruned = await pruneFolderRowsWithoutDirectory(mountPoint, unreadableDirs);
    if (foldersPruned > 0) result.foldersPruned = foldersPruned;

    // 8. Update mount point with scan results
    await updateMountPointTotals(mountPoint.id);

    logger.info('Mount point scan completed', {
      mountPointId: mountPoint.id,
      filesScanned: result.filesScanned,
      filesNew: result.filesNew,
      filesModified: result.filesModified,
      filesDeleted: result.filesDeleted,
      filesInCloud: result.filesInCloud,
      chunksCreated: result.chunksCreated,
      foldersPruned,
      errorCount: result.errors.length,
    });

    if (result.filesInCloud > 0) {
      logger.info('Left cloud-evicted files unread; they are indexed once downloaded', {
        mountPointId: mountPoint.id,
        name: mountPoint.name,
        filesInCloud: result.filesInCloud,
      });
    }

  } catch (error) {
    const errorMsg = getErrorMessage(error);
    logger.error('Mount point scan failed', {
      mountPointId: mountPoint.id,
      error: errorMsg,
    });
    await repos.docMountPoints.updateScanStatus(mountPoint.id, 'error', publicErrorMessage(error));
    result.errors.push(`Scan failed: ${publicErrorMessage(error)}`);
  }

  return result;
}

// ============================================================================
// Filesystem helpers for API route handlers
// (keeps fs access out of route files)
// ============================================================================

/**
 * Walk a filesystem-backed mount and return every directory's relative path
 * (POSIX-style, forward slashes). Respects `excludePatterns` so the picker
 * matches what the scanner considers. Symlinks are skipped.
 *
 * @param basePath        - Absolute root path of the mount point
 * @param excludePatterns - Patterns to exclude (same syntax as scanner)
 * @param currentRelative - Relative folder to start from; default the root
 * @returns Array of POSIX-style relative directory paths
 */
export async function listFilesystemFolders(
  basePath: string,
  excludePatterns: string[],
  currentRelative = ''
): Promise<string[]> {
  const results: string[] = [];

  await walkTree(
    basePath,
    ({ relativePath, dirent }) => {
      if (dirent.isSymbolicLink() || !dirent.isDirectory()) return false;
      if (excludePatterns.some(pattern => matchesPattern(relativePath, pattern))) return false;
      results.push(relativePath.split(path.sep).join('/'));
      return true;
    },
    {
      from: currentRelative,
      onReadError: (relativeDir, err) => {
        logger.warn('Unable to read directory while listing mount folders', {
          path: relativeDir ? path.join(basePath, relativeDir) : basePath,
          error: getErrorMessage(err),
        });
      },
    },
  );

  return results;
}

/**
 * Create a directory inside a filesystem-backed mount point, enforcing that
 * the target stays within the mount's basePath (path-traversal guard).
 *
 * @param basePath    - Absolute root path of the mount point
 * @param mountPointId - Used only for logging
 * @param relativePath - POSIX-style relative path to create (must be safe)
 * @throws Error if the resolved target escapes the mount root
 */
export async function createFilesystemFolder(
  basePath: string,
  mountPointId: string,
  relativePath: string
): Promise<void> {
  let target: string;
  try {
    target = await resolveInside(basePath, relativePath, { realpath: true });
    // The folder is a directory entry, so its own place must be in the store
    // too, not only the place a link there leads to.
    if (!(await locateEntry(basePath, target)).inside) {
      throw new PathOutsideBaseError('outside-base', basePath, relativePath);
    }
  } catch (err) {
    if (!(err instanceof PathOutsideBaseError)) throw err;
    logger.warn('Folder path escapes mount base — refusing to create', {
      mountPointId,
      relativePath,
      basePath,
      reason: err.reason,
    });
    throw new Error('Folder path escapes mount point boundary');
  }

  // The mkdir below is recursive, which is what makes this check load-bearing
  // rather than merely polite. Without it, a mount whose basePath is absent —
  // a store pointing at an unmounted volume, or at a host path that was never
  // bound into this container — sends mkdir walking all the way up to the
  // topmost missing ancestor and creating the entire chain. Where the process
  // has the privileges to do that, the folder is reported as created while
  // living in a fabricated tree that has nothing to do with the user's store.
  // Fail loudly against the absent base instead.
  await assertBasePathAvailable(basePath);

  logger.debug('Creating filesystem folder', { mountPointId, basePath, relativePath, target });

  await fs.mkdir(target, { recursive: true });
}
