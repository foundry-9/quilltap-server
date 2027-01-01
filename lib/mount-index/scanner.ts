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
import { skippedIds, type EveryRow, type SkippedRow } from '@/lib/database/repositories/every-row';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { isUnreadableError } from '@/lib/database/repository-errors';
import { convertBufferToPlainText, type SupportedFileType } from './converters';
import { chunkStoreFile } from './chunker';
import { textFileTypeFor } from './text-file-types';
import type { DocMountFileLinkWithContent, DocMountFolder, DocMountPoint } from '@/lib/schemas/mount-index.types';
import { DEFAULT_DOCUMENT_POLICY, isClosedBeyondPath, policyFor, strictestPolicy, type DocumentPolicy } from '@/lib/doc-edit/document-policy';
import { isUnderDisguisesFolder } from '@/lib/disguises/folders';
import { afterChange } from './after-change';
import { assertBasePathAvailable, checkBasePathAvailability } from './base-path-availability';
import { foldStorePath } from './store-path-fold';
import {
  closeOtherNames, flagsOf, folderBackedStores, folderStoresWithNamesToChange, isClosedAsMarkdown, isClosedFileRenamed, markdownNameInStores, noteClosedInPlace, noteEntryGone, otherNamesOf,
  policyAmongNames, textCloses,
} from './hard-link-names';
import { namesOnDisk } from './names-on-disk';
import { documentOfLeftover, isLeftBehind, isSafetyCopy, isWriteLeftover, leftoversTurn, rememberLeftovers } from './write-leftovers';
import { storeMayBeRead } from './capabilities';
import { mayHaveFrontmatter } from './unindexed-file-policy';
import { HeldUploadError } from '@/lib/database/repositories/held-upload-error';
import { dropDiskEntry } from './disk-entry';
import { settleConvertedEntries } from './converted-entries';
import { isGoneFromDisk } from './indexed-place';
import { withIndexPathLock } from './index-path-lock';
import { detectNativeText } from './path-utils';
import { isEvictedCloudPlaceholder } from '@/lib/files/cloud-placeholder';
import { walkTree } from '@/lib/files/walk';
import { isInside, locateEntry, PathOutsideBaseError, resolveInside } from '@/lib/paths/resolve-inside';
import { getErrorMessage } from '@/lib/error-utils';
import { isDiagramFilePath } from '@/lib/markdown/diagrams';
import { isJobChild } from '@/lib/process/runtime';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import { processSingleton } from '@/lib/utils/process-singleton';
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
  /** Its text closes it if another name of it is Markdown, and that could not be told now: the index is as it was. */
  | { status: 'names-unknown' }
  /** A file its store does not index, whose entry stays only to keep it closed. */
  | { status: 'closure-kept' }
  /** Another program put the file at the path of an upload with other bytes, whose only copy is in the database. The entry stays the upload's. */
  | { status: 'beside-upload' }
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
 * Whether a folder-backed store's patterns have the walk go to this path, of
 * whatever type. An entry for a file on disk at a path they do not admit is
 * dropped by the next scan, so whoever is about to make one asks first (#1157).
 */
export function admittedByPatterns(
  mountPoint: Pick<DocMountPoint, 'includePatterns' | 'excludePatterns'>,
  relativePath: string,
): boolean {
  return !excludedByPatterns(relativePath, mountPoint.excludePatterns ?? [])
    && includedByPatterns(relativePath, mountPoint.includePatterns ?? []);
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
  return admittedByPatterns(mountPoint, relativePath) ? fileType : null;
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
 * @param leftovers       - Collects what saves left beside documents in the folders
 *                          walked (`write-leftovers.ts`), whatever the include
 *                          patterns say of it. It is in no walk's answer.
 * @returns Array of { relativePath, absolutePath } for matching files
 */
export async function walkDirectory(
  basePath: string,
  includePatterns: string[],
  excludePatterns: string[],
  currentRelative: string = '',
  unreadable?: string[],
  leftovers?: string[],
): Promise<{ relativePath: string; absolutePath: string }[]> {
  const results: { relativePath: string; absolutePath: string }[] = [];

  await walkTree(
    basePath,
    ({ relativePath, absolutePath, dirent }) => {
      if (dirent.isSymbolicLink()) return false;
      if (dirent.isFile() && isWriteLeftover(relativePath)) {
        leftovers?.push(relativePath);
        return false;
      }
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

/** Whether the store's own folder is still there. When it is not, every path in it reads as missing. */
async function storeFolderIsThere(mountPoint: DocMountPoint): Promise<boolean> {
  return (await checkBasePathAvailability(mountPoint.basePath)).available;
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
export async function isListedOnDiskNow(mountPoint: DocMountPoint, relativePath: string): Promise<boolean> {
  if (!admittedByPatterns(mountPoint, relativePath)) return false;

  try {
    // The usual answer, without listing a directory: it is gone.
    await fs.lstat(await resolveInside(mountPoint.basePath, relativePath, { realpath: true }));
  } catch (err) {
    // Out of the store, or round in a circle: only by a symlink, which no walk follows.
    const throughSymlink = err instanceof PathOutsideBaseError || (err as NodeJS.ErrnoException).code === 'ELOOP';
    if (throughSymlink) return false;
    // Nothing is there when the store's own folder has gone (a drive unplugged
    // since the walk), and that says nothing about the file.
    if (isNotThereError(err) && (await storeFolderIsThere(mountPoint))) return false;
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
 * What the damaged rows among a store's folders keep in place: each of them, and
 * the folders above it, by its parent and by its path as they are stored. With a
 * line for each that a person can read.
 */
function damagedFolders(
  skipped: readonly SkippedRow[],
  places: ReadonlyArray<{ id: string; path: unknown; parentId: unknown }>,
): { kept: Set<string>; errors: string[] } {
  const byId = new Map(places.map(place => [place.id, place]));
  const kept = new Set<string>();
  const errors: string[] = [];
  for (const id of skippedIds(skipped)) {
    const damaged = byId.get(id);
    if (!damaged) continue;
    for (let at: typeof damaged | undefined = damaged; at && !kept.has(at.id); at = typeof at.parentId === 'string' ? byId.get(at.parentId) : undefined) {
      kept.add(at.id);
    }
    const folderPath = typeof damaged.path === 'string' ? damaged.path : null;
    if (folderPath !== null) {
      for (const place of places) {
        if (typeof place.path === 'string' && folderPath.startsWith(`${place.path}/`)) kept.add(place.id);
      }
    }
    errors.push(`${folderPath || `folder ${id}`}: the record of this folder is damaged (${id}), so it stays listed, with the folders above it, whether or not it is on disk`);
  }
  return { kept, errors };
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
 * is still filed under it. All of them survive when the folders or the files
 * cannot be read, or the store's own folder has gone since the walk: the scan
 * goes on then, and the next one looks again. A row that is damaged survives with
 * the rows above it, and `errors` names it.
 *
 * @returns how many rows were removed, and a line for each damaged one
 */
async function pruneFolderRowsWithoutDirectory(
  mountPoint: DocMountPoint,
  unreadableDirs: readonly string[],
): Promise<{ pruned: number; errors: string[] }> {
  const repos = getRepositories();
  const errors: string[] = [];
  const pruneNothing = (why: string, context: Record<string, unknown> = {}): { pruned: number; errors: string[] } => {
    logger.warn('No folder row was removed: it could not be told which folders are gone and empty', {
      mountPointId: mountPoint.id, why, ...context,
    });
    return { pruned: 0, errors };
  };
  const unreadReason = (err: unknown): string => {
    if (!isUnreadableError(err)) throw err;
    return getErrorMessage(err);
  };

  let folders: EveryRow<DocMountFolder>;
  let kept = new Set<string>();
  try {
    folders = await repos.docMountFolders.readEveryOfMountPoint(mountPoint.id);
    if (folders.skipped.length > 0) {
      const damaged = damagedFolders(folders.skipped, await repos.docMountFolders.readPlacesOfMountPoint(mountPoint.id));
      kept = damaged.kept;
      errors.push(...damaged.errors);
      logger.warn('The rows of some folders are damaged; they stay listed, with the folders above them', {
        mountPointId: mountPoint.id, folderIds: skippedIds(folders.skipped).slice(0, 20),
      });
    }
  } catch (err) {
    return pruneNothing('the folders could not be read', { error: unreadReason(err) });
  }
  const { rows } = folders;
  if (rows.length === 0) return { pruned: 0, errors };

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
  if (gone.size === 0) return { pruned: 0, errors };
  if (!(await storeFolderIsThere(mountPoint))) {
    return pruneNothing("the store's own folder is not there");
  }

  // Only now is the store's link list worth reading: most scans find nothing gone.
  let links: DocMountFileLinkWithContent[];
  try {
    links = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointId(mountPoint.id));
  } catch (err) {
    return pruneNothing('the files could not be read', { error: unreadReason(err), directoriesGone: gone.size });
  }
  const filedUnder = new Set(links.map(link => link.folderId).filter((id): id is string => !!id));
  const childRows = new Map<string, number>();
  for (const row of rows) {
    if (row.parentId) childRows.set(row.parentId, (childRows.get(row.parentId) ?? 0) + 1);
  }

  let pruned = 0;
  const deepestFirst = [...rows].sort((a, b) => b.path.split('/').length - a.path.split('/').length);
  for (const row of deepestFirst) {
    if (!gone.has(row.id) || kept.has(row.id) || filedUnder.has(row.id) || (childRows.get(row.id) ?? 0) > 0) continue;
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
  return { pruned, errors };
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
 *
 * An upload can take the entry over at any moment, since it does not wait for the
 * indexing lock. Both writes ask inside their own transactions, so either is refused
 * and leaves the upload its bytes, its entry and its chunks.
 *
 * @throws HeldUploadError for a path that is an upload's by now, unless `link` says
 *   that the file replaces it
 */
async function recordIndexedFile(
  existingLinkId: string | null,
  link: Omit<LinkFilesystemFileInput, 'chunkCount'>,
  chunks: ReturnType<typeof chunkStoreFile>,
): Promise<void> {
  const repos = getRepositories();
  if (existingLinkId) {
    await repos.docMountChunks.replaceForLink(
      existingLinkId, link.mountPointId, chunks, link.replacesUpload ? {} : { forDiskFile: link.sha256 });
    await repos.docMountFileLinks.linkFilesystemFile({ ...link, chunkCount: chunks.length });
    return;
  }
  const created = await repos.docMountFileLinks.linkFilesystemFile({ ...link, chunkCount: 0 });
  try {
    await repos.docMountChunks.replaceForLink(created.id, link.mountPointId, chunks, { forDiskFile: link.sha256 });
  } catch (err) {
    // The link is the upload's now, and not this pass's to take out.
    if (err instanceof HeldUploadError) throw err;
    logger.warn('Could not write the chunks of a newly indexed file; taking its link out again', {
      mountPointId: link.mountPointId,
      relativePath: link.relativePath,
      error: getErrorMessage(err),
    });
    await dropDiskEntry(created, 'its chunks could not be written').catch(gcErr => {
      logger.warn('Could not take out the link of a file whose chunks failed; the next scan may skip it', {
        mountPointId: link.mountPointId,
        relativePath: link.relativePath,
        error: getErrorMessage(gcErr),
      });
    });
    throw err;
  }
}

/** What is known of why a file is closed, beyond its name and its entry ({@link processMountFile}). */
interface ClosedBefore {
  asMarkdown?: boolean;
  closedAs?: DocumentPolicy;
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
 * { status: 'unchanged' } without touching the database, unless the entry lacks
 * the chunks its text should have ({@link lacksItsChunks}). `force` (the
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
 *   in the database; an entry of that upload becomes the file's. Without it a file
 *   with other bytes than the upload's is `beside-upload`: both are kept
 * @param options.asMarkdown - Read the text for frontmatter whatever the name: the
 *   file has just left a Markdown name or `Disguises/`, and its own text still closes it
 * @param options.closedAs - What closed the file its bytes were copied or moved from:
 *   the entry is made closed, before anything of it can be queued for embedding
 */
export async function processMountFile(
  mountPoint: DocMountPoint,
  absolutePath: string,
  relativePath: string,
  options: { force?: boolean; overUpload?: boolean } & ClosedBefore = {},
): Promise<ProcessFileOutcome> {
  if (isJobChild()) {
    throw new Error('processMountFile runs in the parent; the job child goes through changeFolderStoreIndex');
  }
  try {
    return await indexBehindLock(mountPoint, absolutePath, relativePath, options);
  } catch (error) {
    // An upload took the path while the file was being read.
    if (!(error instanceof HeldUploadError)) throw error;
    return besideUpload(mountPoint, relativePath);
  }
}

/** The answer for a file at the path of an upload, which keeps its entry. */
function besideUpload(mountPoint: DocMountPoint, relativePath: string): ProcessFileOutcome {
  logger.debug('A file on disk is at the path of an upload kept in the database; both are kept, and the file is not indexed', {
    mountPointId: mountPoint.id, relativePath,
  });
  return { status: 'beside-upload' };
}

/** {@link processMountFile}, less its answer for an upload that arrived meanwhile. */
async function indexBehindLock(
  mountPoint: DocMountPoint,
  absolutePath: string,
  relativePath: string,
  options: { force?: boolean; overUpload?: boolean } & ClosedBefore,
): Promise<ProcessFileOutcome> {
  const fileType = indexedFileType(mountPoint, relativePath);
  if (!fileType) {
    // A type the indexer reads was turned away by the store's patterns, and a
    // database-backed store has no file on disk: neither has anything to refresh.
    if (mountPoint.mountType === 'database') return { status: 'unsupported' };
    const unindexedType = detectFileType(relativePath);
    if (unindexedType) {
      return withIndexPathLock(mountPoint.id, relativePath, async () => {
        const replaced = !!options.overUpload && await giveReplacedUploadsEntry(mountPoint, absolutePath, relativePath);
        const outcome = await keepUnindexedFileClosed(mountPoint, absolutePath, relativePath, unindexedType, options);
        return replaced && outcome.status === 'unsupported' ? { status: 'modified', chunksCreated: 0 } : outcome;
      });
    }
    return withIndexPathLock(mountPoint.id, relativePath, () =>
      refreshUnreadableFile(mountPoint, absolutePath, relativePath, !!options.overUpload),
    );
  }

  let hasUnknownNames = false;
  const outcome = await withIndexPathLock(mountPoint.id, relativePath, () =>
    indexFileOnDisk(mountPoint, absolutePath, relativePath, fileType, { ...options, onUnknownNames: () => { hasUnknownNames = true; } }),
  );
  // Behind no lock: each name is indexed behind its own.
  if (hasUnknownNames) await closeNamesOnDisk(absolutePath, { onlyLeftOut: true });
  return outcome;
}

/**
 * Close the other names of a closed Markdown file, each by an entry of its own, so
 * that it stays closed when the Markdown name goes. A name its store's patterns
 * leave out has no entry otherwise, and is met by no scan, so nothing would say
 * afterwards that it was closed. `onlyLeftOut` is for the indexer, which closes the
 * entries it has itself ({@link closeOtherNames}); without it every name is closed,
 * one that no scan has met yet too. Answers how many names could not be given an
 * entry though they are there. Parent process only.
 */
export async function closeNamesOnDisk(absolutePath: string, { onlyLeftOut = false }: { onlyLeftOut?: boolean } = {}): Promise<number> {
  const stores: Array<{ store: DocMountPoint; base: string }> = [];
  // The indexer looks only in the stores that may be read. A name that is about to go is
  // the caller's change, and what it leaves behind is asked of every store.
  for (const store of (await (onlyLeftOut ? folderBackedStores() : folderStoresWithNamesToChange())).values()) {
    // A store whose folder is away has no name to close.
    const base = await fs.realpath(store.basePath).catch(() => null);
    if (base !== null) stores.push({ store, base });
  }
  const own = await fs.realpath(absolutePath).catch(() => absolutePath);
  const { paths, incomplete } = await namesOnDisk(absolutePath, stores.map(({ base }) => base));
  let closed = 0;
  let failed = 0;
  for (const name of paths) {
    const native = detectNativeText(name);
    if (name === own || native === null || native === 'markdown') continue;
    for (const { store, base } of stores) {
      if (!isInside(base, name, false)) continue;
      const relativePath = path.relative(base, name);
      if (onlyLeftOut && indexedFileType(store, relativePath)) continue;
      // It takes no entry, and its file is not opened: the name cannot be closed.
      if (!storeMayBeRead(store)) {
        logger.info('A name of a closed file is in a store that is out of sight; it cannot be closed there', { mountPointId: store.id });
        failed++;
        continue;
      }
      try {
        const outcome = await processMountFile(store, name, relativePath, { asMarkdown: true });
        // The entry is the upload's, and cannot say that the file beside it is closed.
        if (outcome.status === 'beside-upload') failed++;
        else if (outcome.status !== 'unsupported') closed++;
        if ((outcome.status === 'new' || outcome.status === 'modified') && outcome.chunksCreated > 0) {
          // The name is closed by now, whatever becomes of its vectors.
          await afterChange('queue the vectors of a closed file', { mountPointId: store.id, relativePath }, async () => {
            const { enqueueEmbeddingJobsForMountPoint } = await import('./embedding-scheduler');
            await enqueueEmbeddingJobsForMountPoint(store.id);
          }, undefined);
        }
      } catch (error) {
        if (!isNotThereError(error)) failed++;
        logger.warn('Another name of a closed file could not be given an entry that says so', {
          mountPointId: store.id, relativePath, error: getErrorMessage(error),
        });
      }
    }
  }
  if (incomplete) logger.warn('A closed file may have names in a folder that could not be looked at', { absolutePath, found: paths.length });
  logger.debug('Closed the names of a closed file on disk', { absolutePath, names: paths.length, closed, failed, onlyLeftOut });
  return failed;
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
 * entry whose bytes the store keeps in the database is not the disk's to change
 * (`beside-upload` when the file has other bytes), except after Quilltap has itself written the file over it (`overUpload`): the
 * entry then becomes the file's, or it would go on serving the replaced bytes.
 */
async function refreshUnreadableFile(
  mountPoint: DocMountPoint,
  absolutePath: string,
  relativePath: string,
  overUpload: boolean,
): Promise<ProcessFileOutcome> {
  const repos = getRepositories();
  const existing = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointAndPath(mountPoint.id, relativePath));
  const replacesUpload = overUpload && existing?.source === 'database';
  if (!existing) return { status: 'unsupported' };

  const stat = await fs.stat(absolutePath);
  if (isEvictedCloudPlaceholder(stat)) return { status: 'in-cloud' };

  const bytes = await fs.readFile(absolutePath);
  const sha256 = sha256OfBuffer(bytes);
  if (existing.source === 'database' && !replacesUpload) {
    // The copy a Deconvert left beside an upload the store's patterns do not
    // admit has the same bytes: nothing to tell anybody.
    return existing.sha256 === sha256 ? { status: 'unsupported' } : besideUpload(mountPoint, relativePath);
  }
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
    replacesUpload,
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

/**
 * After Quilltap has written a file over an upload at a path its store's patterns
 * leave out: the entry becomes the file's, as a picture's does, and loses the
 * chunks of the replaced text. Left as it was, it would still be an upload, with
 * the older version, beside the file. The next scan drops it, as the patterns ask.
 * Answers whether there was such an upload.
 */
async function giveReplacedUploadsEntry(mountPoint: DocMountPoint, absolutePath: string, relativePath: string): Promise<boolean> {
  const { docMountFileLinks, docMountChunks } = getRepositories();
  const upload = await withStrictRepositoryFailures(() => docMountFileLinks.findByMountPointAndPath(mountPoint.id, relativePath));
  if (upload?.source !== 'database') return false;
  if ((await refreshUnreadableFile(mountPoint, absolutePath, relativePath, true)).status !== 'modified') return false;
  const own = await withStrictRepositoryFailures(() => docMountFileLinks.findByMountPointAndPath(mountPoint.id, relativePath));
  if (own && own.id === upload.id && own.sha256 !== upload.sha256) {
    await docMountChunks.replaceForLink(own.id, mountPoint.id, [], { forDiskFile: own.sha256 });
  }
  return true;
}

/**
 * {@link processMountFile}'s pass over a text file its store's patterns leave
 * out. Such a file has no entry, with one exception: one that is not Markdown and
 * is closed as a file that was (`isClosedBeyondPath`), one that another program has
 * renamed (`isClosedFileRenamed`) and a hard link of one included. Nothing but an entry says
 * so, and the doc tools read what is not indexed too, so it keeps one, without
 * chunks, until its text no longer asks to be closed. A Markdown file needs none:
 * its text is asked (`policyOfUnindexedFile`).
 */
async function keepUnindexedFileClosed(
  mountPoint: DocMountPoint,
  absolutePath: string,
  relativePath: string,
  fileType: SupportedFileType,
  { asMarkdown = false, closedAs = DEFAULT_DOCUMENT_POLICY }: ClosedBefore,
): Promise<ProcessFileOutcome> {
  const native = detectNativeText(relativePath);
  if (native === null || native === 'markdown' || isUnderDisguisesFolder(relativePath)) return { status: 'unsupported' };
  const repos = getRepositories();
  const existing = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointAndPath(mountPoint.id, relativePath));
  if (existing?.source === 'database') return { status: 'unsupported' };
  const wasClosed = existing !== null && isClosedBeyondPath(relativePath, flagsOf(existing));
  const isKnownClosed = wasClosed || asMarkdown || isClosedBeyondPath(relativePath, closedAs);
  // Else it may be a closed file that another program renamed; most are not, by their first bytes.
  if (!isKnownClosed && !(await opensWithFrontmatterOnDisk(absolutePath))) return { status: 'unsupported' };

  const stat = await fs.stat(absolutePath);
  if (isEvictedCloudPlaceholder(stat)) return { status: 'in-cloud' };
  const bytes = await fs.readFile(absolutePath);
  const sha256 = sha256OfBuffer(bytes);
  const text = bytes.toString('utf-8');
  if (!isKnownClosed && !(stat.nlink > 1 && textCloses(text) && (await markdownNameInStores(absolutePath)) === 'yes')
    && !(await isClosedFileRenamed(mountPoint.id, relativePath, { absolutePath, bytes, sha256 }))) return { status: 'unsupported' };
  const policy = strictestPolicy(closedAs, policyFor(relativePath, 'markdown', text));
  if (!isClosedBeyondPath(relativePath, policy)) {
    // An upload can have taken the entry over while the file was read.
    if (wasClosed && !(await dropDiskEntry(existing, 'no longer asks to be closed'))) return besideUpload(mountPoint, relativePath);
    logger.debug('A file its store does not index no longer asks to be closed', { mountPointId: mountPoint.id, relativePath, wasClosed });
    return { status: 'unsupported' };
  }
  const now = existing && flagsOf(existing);
  if (now && isClosureOnly(existing) && existing.sha256 === sha256 && existing.relativePath === relativePath
    && now.embed === policy.embed && now.characterRead === policy.characterRead && now.characterWrite === policy.characterWrite) {
    return { status: 'closure-kept' };
  }
  await recordIndexedFile(existing?.id ?? null, {
    mountPointId: mountPoint.id,
    relativePath,
    fileName: path.basename(relativePath),
    fileType,
    sha256,
    fileSizeBytes: bytes.length,
    lastModified: stat.mtime.toISOString(),
    conversionStatus: CLOSURE_ONLY_STATUS,
    plainTextLength: null,
    allowEmbed: policy.embed,
    allowCharacterRead: policy.characterRead,
    allowCharacterWrite: policy.characterWrite,
  }, []);
  logger.debug('Kept an entry for a file its store does not index, to keep it closed', { mountPointId: mountPoint.id, relativePath, ...policy });
  return { status: 'closure-kept' };
}

/** Whether a file starts as frontmatter does. No for one that cannot be read, or whose bytes are in the cloud: neither is known to be closed. */
async function opensWithFrontmatterOnDisk(absolutePath: string): Promise<boolean> {
  try {
    return !isEvictedCloudPlaceholder(await fs.stat(absolutePath)) && await mayHaveFrontmatter(absolutePath);
  } catch (error) {
    logger.debug('A file its store does not index could not be looked at', { absolutePath, error: getErrorMessage(error) });
    return false;
  }
}

/** {@link processMountFile}'s pass over one file, behind its indexing lock. */
async function indexFileOnDisk(
  mountPoint: DocMountPoint,
  absolutePath: string,
  relativePath: string,
  fileType: SupportedFileType,
  { force: forced = false, overUpload = false, asMarkdown = false, closedAs: closedBefore, onUnknownNames }: {
    force?: boolean;
    overUpload?: boolean;
    /** Told when the file is closed as Markdown and the disk has more names of it than the index. */
    onUnknownNames?: () => void;
  } & ClosedBefore,
): Promise<ProcessFileOutcome> {
  const repos = getRepositories();

  const lookedAt = Date.now();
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
  const existing = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointAndPath(
    mountPoint.id,
    relativePath
  ));
  // The entry of an upload is not the disk's, unless Quilltap wrote the file over
  // it. A file with the very same bytes takes it over all the same: nothing is lost.
  const isUploads = existing?.source === 'database';
  if (isUploads && existing.sha256 !== sha256 && !overUpload) return besideUpload(mountPoint, relativePath);
  const adoptsUpload = isUploads && existing.sha256 === sha256;
  // The file's hard links: one with a Markdown name gives the text frontmatter
  // under every name. The text is what that is read from.
  const names = await otherNamesOf({ absolutePath, bytes, sha256, nlink: stat.nlink, entry: existing });
  // So does being closed as one that had such a name: a save opens it only when
  // the text no longer asks for it.
  // And so does having been one under another name, whatever had this path before.
  const readsAsMarkdown = asMarkdown || names.markdown === 'yes'
    || (existing !== null && isClosedBeyondPath(relativePath, flagsOf(existing)))
    || (existing?.sha256 !== sha256 && await isClosedFileRenamed(mountPoint.id, relativePath, { absolutePath, bytes, sha256 }));
  const hasFrontmatter = fileType === 'markdown' || readsAsMarkdown;
  // Under a Markdown name the text says it all.
  const closedByCaller = (fileType === 'markdown' ? undefined : closedBefore) ?? DEFAULT_DOCUMENT_POLICY;
  // The same bytes open nothing that their entry closes.
  const closedAs = adoptsUpload ? strictestPolicy(closedByCaller, flagsOf(existing)) : closedByCaller;
  // An entry closed because its text could not be read when it moved says nothing of the
  // text, and one kept while the store left the file out has no chunks of it. Nor is
  // one a scan could not index known to hold what its file does: its hash may be of
  // bytes that were never chunked, as when it was kept only to close the file (#1161).
  const force = forced || (existing !== null && (isClosedUnread(existing) || isClosureOnly(existing) || isFailedScan(existing) || lacksItsChunks(existing)))
    // Nor may the text of an upload ever have been chunked.
    || (adoptsUpload && !existing.chunkCount);
  if (names.markdown === 'unknown' && !hasFrontmatter && (force || existing?.sha256 !== sha256)) {
    // Closed flags would hold for good, and open ones would let search have the
    // text. Until its names can be looked for, the gates ask the file itself.
    logger.warn('Left a file out of the index for now: whether another name of it is Markdown cannot be told', {
      mountPointId: mountPoint.id, relativePath, indexed: existing !== null,
    });
    return { status: 'names-unknown' };
  }
  const rawText = hasFrontmatter ? bytes.toString('utf8') : '';
  if (hasFrontmatter && stat.nlink > names.sameFile.length + 1 && textCloses(rawText)) onUnknownNames?.();

  if (existing && existing.sha256 === sha256 && force) {
    logger.debug('Indexing a file with unchanged bytes again: forced', {
      mountPointId: mountPoint.id,
      relativePath,
    });
  } else if (existing && existing.sha256 === sha256) {
    if (adoptsUpload) {
      await repos.docMountFileLinks.linkFilesystemFile({
        mountPointId: mountPoint.id,
        relativePath,
        fileName: path.basename(relativePath),
        fileType,
        sha256,
        fileSizeBytes: stat.size,
        lastModified: stat.mtime.toISOString(),
        conversionStatus: existing.conversionStatus,
        conversionError: existing.conversionError ?? null,
        plainTextLength: existing.plainTextLength ?? null,
        chunkCount: existing.chunkCount ?? 0,
        allowEmbed: existing.allowEmbed,
        allowCharacterRead: existing.allowCharacterRead,
        allowCharacterWrite: existing.allowCharacterWrite,
      });
      logger.debug('A file on disk with the bytes of an upload took its entry over', {
        mountPointId: mountPoint.id, relativePath, linkId: existing.id,
      });
    }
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
    // Unchanged bytes keep their flags, unless the path or the text closes
    // them: a file already under `Disguises/` when the folder became closed to
    // characters is closed by its next scan, not only by its next write; and one
    // moved out of there is re-opened by its path alone (the link kept no record
    // of what the file asked for), so its own frontmatter is applied again here
    // (#429). It only ever closes; it never opens a flag.
    const now = flagsOf(existing);
    if ((hasFrontmatter || isClosedBeyondPath(relativePath, closedAs) || isUnderDisguisesFolder(relativePath)) && (now.embed || now.characterRead || now.characterWrite)) {
      const { embed, characterRead, characterWrite } = strictestPolicy(
        strictestPolicy(now, closedAs), policyAmongNames(relativePath, fileType, rawText, readsAsMarkdown));
      if (embed !== now.embed || characterRead !== now.characterRead || characterWrite !== now.characterWrite) {
        await repos.docMountFileLinks.updatePolicyFlags(existing.id, {
          allowEmbed: embed,
          allowCharacterRead: characterRead,
          allowCharacterWrite: characterWrite,
        });
        logger.debug('Closed an unchanged file as its path or its frontmatter asks', {
          mountPointId: mountPoint.id,
          relativePath,
          embed,
          characterRead,
          characterWrite,
        });
      }
    }
    await closeOtherNames(relativePath, rawText, names);
    await noteClosedInPlace(existing, absolutePath, lookedAt);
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
    replacesUpload: overUpload,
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
  // keep the permissive defaults, unless they are a hard link of a Markdown one,
  // or are closed as one that was.
  const policy = strictestPolicy(closedAs, policyAmongNames(relativePath, fileType, rawText, readsAsMarkdown));

  // linkFilesystemFile finds-or-creates the content row by sha (keeping its
  // UUID stable across rewrites) and (re)points the link at the new content.
  await recordIndexedFile(existing?.id ?? null, {
    ...content,
    plainTextLength: text.length,
    allowEmbed: policy.embed,
    allowCharacterRead: policy.characterRead,
    allowCharacterWrite: policy.characterWrite,
  }, chunks);
  await closeOtherNames(relativePath, rawText, names);
  if (isClosedBeyondPath(relativePath, policy) || (hasFrontmatter && textCloses(rawText)) || isUnderDisguisesFolder(relativePath)) {
    const entry = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointAndPath(mountPoint.id, relativePath));
    if (entry) await noteClosedInPlace(entry, absolutePath, lookedAt);
  }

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
 * The status of an entry kept only to close its file. It is not enough to know one
 * by: a stored blob has it too, with the chunks of its record when it is an album
 * picture. {@link isClosureOnly} asks the rest.
 */
export const CLOSURE_ONLY_STATUS = 'skipped' as const;

/**
 * Whether an entry was only kept to say that its file is closed, without chunks,
 * while the store's patterns left the file out ({@link keepUnindexedFileClosed}), or
 * before the file was put there (`closeBeforeArrival`).
 * When the store does index the path, the file's bytes are unchanged and its text
 * has never been indexed.
 *
 * It has no text and no chunks, and is closed beyond what its path asks, or has
 * since been moved into `Disguises/`, where the path closes everything. A picture
 * that a deconversion left on disk has the same status and source, and a pass over
 * its bytes would replace its record's chunks with none (#1154).
 */
const isClosureOnly = (
  entry: Pick<DocMountFileLinkWithContent,
    'source' | 'conversionStatus' | 'relativePath' | 'chunkCount' | 'plainTextLength' | 'allowEmbed' | 'allowCharacterRead' | 'allowCharacterWrite'>,
): boolean =>
  entry.source === 'filesystem' && entry.conversionStatus === CLOSURE_ONLY_STATUS
  && !entry.chunkCount && !entry.plainTextLength
  && (isClosedBeyondPath(entry.relativePath, flagsOf(entry)) || isUnderDisguisesFolder(entry.relativePath));

/**
 * Whether a scan marked the entry as one it could not index (`scanMountPoint`), or an
 * unfinished Convert gave it back without the text of its new bytes (`returnToDisk`).
 * The mark replaces whatever the status said before, so nothing can be told from
 * it but that the file is to be indexed again, changed or not.
 */
const isFailedScan = (entry: { source: string; conversionStatus: string }): boolean =>
  entry.source === 'filesystem' && entry.conversionStatus === 'failed';

/**
 * Whether an entry says that its file has text and no chunks: a backup that left
 * the chunks out was restored. An empty file has no text, so no scan reads it
 * again for this, and a diagram never has chunks (`chunkStoreFile`).
 */
const lacksItsChunks = (entry: Pick<DocMountFileLinkWithContent, 'relativePath' | 'chunkCount' | 'plainTextLength'>): boolean =>
  !entry.chunkCount && (entry.plainTextLength ?? 0) > 0 && !isDiagramFilePath(entry.relativePath);

/** What {@link isClosedUnread} knows an entry by, with every flag closed. */
export const CLOSED_UNREAD_STATUS = 'pending' as const;

/**
 * Whether an entry was closed because its file could not be read when it moved
 * (`moveFileLink`). The next pass that reads the file takes the flags from its text.
 */
function isClosedUnread(
  entry: { source: string; conversionStatus: string; relativePath: string; allowEmbed: boolean; allowCharacterRead: boolean; allowCharacterWrite: boolean },
): boolean {
  return entry.source === 'filesystem' && entry.conversionStatus === CLOSED_UNREAD_STATUS
    && !entry.allowEmbed && !entry.allowCharacterRead && !entry.allowCharacterWrite && !isUnderDisguisesFolder(entry.relativePath);
}

/**
 * Remove a file that is no longer on disk, and its chunks, from the mount index.
 * Waits for any indexer of the same file to finish first, so a removal never lands
 * between another pass's lookup of the link and its write.
 *
 * Only the entry the caller decided about goes. Another one that is at its path by
 * now stays, and so does the entry itself when an upload has taken it over
 * meanwhile (an upload to a taken path keeps the entry's id): the disk has
 * nothing to say of an upload, whose only bytes are in the database.
 *
 * @param mountPointId - The mount point containing the file
 * @param entry        - The file's index entry, as the caller read it
 * @param options.unless - Asked behind the file's indexing lock, just before
 *                         the removal: true leaves the record where it is
 * @returns true if a record was removed, false if none existed or it was kept
 */
export async function removeMountFile(
  mountPointId: string,
  entry: { id: string; relativePath: string },
  options: { unless?: () => Promise<boolean> } = {},
): Promise<boolean> {
  const { relativePath } = entry;
  return withIndexPathLock(mountPointId, relativePath, async () => {
    const repos = getRepositories();

    const existing = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointAndPath(
      mountPointId,
      relativePath
    ));
    if (!existing) return false;
    if (existing.id !== entry.id) {
      logger.debug('Kept a file in the index: it is not the one that was to be removed', {
        mountPointId, relativePath, linkId: existing.id, askedFor: entry.id,
      });
      return false;
    }
    if (await options.unless?.()) {
      logger.debug('Kept a file in the index: its removal no longer applies', { mountPointId, relativePath });
      return false;
    }

    if (!(await dropDiskEntry(existing, 'its file has gone from disk'))) return false;
    noteEntryGone(existing);
    logger.debug('Removed a file from the index', { mountPointId, relativePath });
    return true;
  });
}

/**
 * Recompute and persist a mount point's aggregate totals (file count,
 * chunk count, total bytes). Called after any mutation that could
 * affect the rollups. It writes the counts only: a scan may be running, and
 * its claim on the store is the scan's to end ({@link finishScan}).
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
  await repos.docMountPoints.updateTotals(mountPointId, totals);
}

/**
 * The end of a scan that ran to its end: the counts, the date, and the store's
 * mark back to idle. A store that was frozen while its first scan ran gets no date
 * (`updateLastScanned`): it waits for a person like any other. Counts that could not be read do not keep the claim: the
 * scan is over, and a store left marked as scanning refuses every later scan,
 * conversion and delete until the next start.
 */
async function finishScan(mountPoint: DocMountPoint): Promise<void> {
  const repos = getRepositories();
  const totals = await repos.docMountFiles.countByMountPointId(mountPoint.id);
  if (!totals) {
    logger.warn('Scan finished, but its files could not be counted; the store keeps its old counts', { mountPointId: mountPoint.id });
  }
  await repos.docMountPoints.updateLastScanned(mountPoint.id, totals);
}

/**
 * Whether the entry of a file the store's patterns leave out stays to keep the
 * file closed ({@link keepUnindexedFileClosed}). A file that is there and cannot
 * be read keeps it.
 */
export async function staysClosedUnindexed(
  mountPoint: DocMountPoint,
  entry: { relativePath: string; allowEmbed: boolean; allowCharacterRead: boolean; allowCharacterWrite: boolean },
): Promise<boolean> {
  if (indexedFileType(mountPoint, entry.relativePath) || !isClosedBeyondPath(entry.relativePath, flagsOf(entry))) return false;
  try {
    const absolutePath = await resolveInside(mountPoint.basePath, entry.relativePath, { realpath: true });
    return (await processMountFile(mountPoint, absolutePath, entry.relativePath)).status !== 'unsupported';
  } catch (err) {
    const kept = !(isNotThereError(err) || err instanceof PathOutsideBaseError);
    logger.debug('Could not read a closed file its store does not index', {
      mountPointId: mountPoint.id, relativePath: entry.relativePath, kept, error: getErrorMessage(err),
    });
    return kept;
  }
}

/** One look for renamed files that has not begun, and the entries it is for. */
interface RenameLook {
  closed: Map<string, DocMountFileLinkWithContent>;
  /** Paths the caller could not read, or did not. */
  unread: Set<string>;
  answer: Promise<ReadonlySet<string>>;
}

/** The look each store has waiting, which whoever comes meanwhile joins. */
const waitingLooks = processSingleton('mount-index.scanner.renameLooks', () => new Map<string, RenameLook>());
const oneLookAtATime = createKeyedLock('mount-index.renamedClosedFiles');

/**
 * Keep closed the files that closed ones were renamed to where the store's
 * patterns leave the new path out. Neither the scan nor the folder watcher looks
 * there, and the entry under the old name, about to go because the file has left
 * its path, is all that says the file was closed. So ask this before the entries
 * are removed. It walks the store, and only when one of them was closed as
 * Markdown; the folder watcher asks for each file by itself, so those that ask
 * while a walk goes on share the next one.
 *
 * Answers the ids of the entries that must stay for now: a file of the same size
 * could not be read, whether the store indexes it or not (`unread` names those the
 * caller failed at), or a folder could not be listed, and it may be the closed one.
 */
export async function keepRenamedFilesClosed(
  mountPoint: DocMountPoint,
  leaving: readonly { id: string }[],
  { unread = [] }: { unread?: readonly string[] } = {},
): Promise<ReadonlySet<string>> {
  if (isJobChild() || mountPoint.mountType === 'database' || leaving.length === 0) return new Set();
  const { docMountFileLinks } = getRepositories();
  const closed: DocMountFileLinkWithContent[] = [];
  for (const entry of await docMountFileLinks.findByIdsWithContent(leaving.map((one) => one.id))) {
    // One kept for a path the store leaves out is still in its place.
    if (entry.source !== 'database' && isClosedAsMarkdown(entry) && await isGoneFromDisk(mountPoint, entry.relativePath)) closed.push(entry);
  }
  if (closed.length === 0) return new Set();

  let look = waitingLooks.get(mountPoint.id);
  if (!look) {
    const started: RenameLook = { closed: new Map(), unread: new Set(), answer: Promise.resolve(new Set<string>()) };
    waitingLooks.set(mountPoint.id, started);
    started.answer = oneLookAtATime(mountPoint.id, async () => {
      waitingLooks.delete(mountPoint.id);
      return lookForRenamedFiles(mountPoint, [...started.closed.values()], started.unread);
    });
    look = started;
  }
  for (const entry of closed) look.closed.set(entry.id, entry);
  for (const relativePath of unread) look.unread.add(relativePath);
  return look.answer;
}

/** The one walk of {@link keepRenamedFilesClosed}. It holds each file only while it looks at it. */
async function lookForRenamedFiles(
  mountPoint: DocMountPoint,
  closed: readonly DocMountFileLinkWithContent[],
  unread: ReadonlySet<string>,
): Promise<ReadonlySet<string>> {
  const sizes = new Set(closed.map((entry) => entry.fileSizeBytes));
  const unsure = new Set<string>();
  /** Any of the closed files may be what could not be looked at, or only those of its size when that is known. */
  const keepEntries = (relativePath: string, size: number | null, reason: string): void => {
    for (const entry of closed) if (size === null || entry.fileSizeBytes === size) unsure.add(entry.id);
    logger.warn('A file or folder that could not be read may be a closed file under another name; the entry of that one stays', {
      mountPointId: mountPoint.id, relativePath, reason,
    });
  };
  let looked = 0;
  let kept = 0;
  await walkTree(mountPoint.basePath, async ({ relativePath, absolutePath, dirent }) => {
    if (dirent.isDirectory()) return true;
    const native = dirent.isFile() ? detectNativeText(relativePath) : null;
    if (native === null || native === 'markdown') return false;
    looked++;
    let size: number | null = null;
    try {
      const stat = await fs.stat(absolutePath);
      size = stat.size;
      if (!sizes.has(size)) return false;
      if (isEvictedCloudPlaceholder(stat)) keepEntries(relativePath, size, 'its bytes are in the cloud');
      else if (unread.has(relativePath)) keepEntries(relativePath, size, 'the scan could not index it');
      else {
        await (await fs.open(absolutePath, 'r')).close();
        // The scan and the watcher look at the other paths themselves.
        if (!indexedFileType(mountPoint, relativePath)
          && (await processMountFile(mountPoint, absolutePath, relativePath)).status === 'closure-kept') kept++;
      }
    } catch (error) {
      if (!isNotThereError(error)) keepEntries(relativePath, size, getErrorMessage(error));
    }
    return false;
  }, {
    onReadError: (relativeDir, error) => {
      if (!isNotThereError(error)) keepEntries(relativeDir, null, getErrorMessage(error));
    },
  });
  logger.debug('Looked for closed files that were renamed', {
    mountPointId: mountPoint.id, closed: closed.length, looked, kept, entriesKept: unsure.size,
  });
  return unsure;
}

/**
 * Say in the log which files saves have left in a store's folder. Nothing deletes
 * them but a person, on the store's page (`store-leftovers.ts`). A safety copy can be
 * the only whole copy of a document's text. A temporary file can be the only text
 * there is when its document is not there, because the first save of a new one was cut
 * off, so each is named by whether it is.
 */
async function nameLeftovers(mountPoint: DocMountPoint, leftovers: readonly string[]): Promise<void> {
  const copies = leftovers.filter(isSafetyCopy);
  if (copies.length > 0) {
    logger.warn('Files with the earlier text of a document are in the store\'s folder: a save was cut off, or is still running. They are not indexed and never deleted; compare one with the document before removing it', {
      mountPointId: mountPoint.id, copies,
    });
  }
  const statOf = (relativePath: string) => fs.stat(path.join(mountPoint.basePath, relativePath)).catch(() => null);
  const documentPresent: string[] = [];
  const noDocument: string[] = [];
  for (const relativePath of leftovers) {
    if (isSafetyCopy(relativePath)) continue;
    // One that has gone by now belonged to a save that has ended.
    const stat = await statOf(relativePath);
    if (!stat || !isLeftBehind(relativePath, stat.mtimeMs)) continue;
    const document = documentOfLeftover(relativePath);
    ((document !== null && await statOf(document)) ? documentPresent : noDocument).push(relativePath);
  }
  if (documentPresent.length > 0) {
    logger.warn('Temporary files of saves that did not finish are in the store\'s folder, each beside its document. The save did not change the document, and the temporary file may be deleted by hand. Quilltap leaves them', {
      mountPointId: mountPoint.id, documentPresent,
    });
  }
  if (noDocument.length > 0) {
    logger.warn('Temporary files of saves that did not finish are in the store\'s folder, and no document of that name was found beside them. Each may hold the only text of a new document whose first save was cut off; look at it before removing it. Quilltap leaves them', {
      mountPointId: mountPoint.id, noDocument,
    });
  }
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
      await finishScan(mountPoint);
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
    // The entries of a Convert that did not finish, where nothing has given them
    // back to their files yet (the folder was away). Without it they stay as uploads
    // do, and nothing is lost.
    await settleConvertedEntries(mountPoint.id).catch((error) => {
      logger.warn('Could not give the entries of an unfinished conversion back to their files', {
        mountPointId: mountPoint.id, error: getErrorMessage(error),
      });
    });

    // 2. Walk filesystem to get all matching files
    const unreadableDirs: string[] = [];
    const leftovers: string[] = [];
    const turnBefore = leftoversTurn();
    const filesOnDisk = await walkDirectory(
      mountPoint.basePath,
      mountPoint.includePatterns,
      mountPoint.excludePatterns,
      '',
      unreadableDirs,
      leftovers,
    );
    await nameLeftovers(mountPoint, leftovers);
    if (unreadableDirs.includes('')) {
      // The root was there a moment ago and could not be listed now.
      throw new Error("The store's folder could not be read");
    }
    // For the store's page, which shows them (`store-leftovers.ts`).
    rememberLeftovers(mountPoint, { paths: leftovers, unreadFolders: unreadableDirs.length, at: Date.now() }, turnBefore);
    result.filesScanned = filesOnDisk.length;

    // 3. Get existing files from database for this mount point. Keyed the way
    //    the index compares paths (ASCII case folded), so a file re-cased on
    //    disk is the same entry, not one deleted and one new.
    const existingFiles = await repos.docMountFiles.findByMountPointId(mountPoint.id);
    const existingByPath = new Map(existingFiles.map(f => [foldStorePath(f.relativePath), f]));

    // 4. Track which paths we see on disk (for stale detection). A cloud
    //    placeholder counts as seen, so its index entry survives the sweep.
    const seenPaths = new Set<string>();
    /** Files that are there and were not read: one of them may be a closed file under another name. */
    const unread: string[] = [];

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
            unread.push(relativePath);
            continue;
          case 'names-unknown':
            unread.push(relativePath);
            result.errors.push(`${relativePath}: a folder that may hold another name of this file could not be read; it is indexed by the next scan that can`);
            continue;
          case 'closure-kept':
            continue;
          case 'beside-upload':
            unread.push(relativePath);
            logger.warn('A file in the store\'s folder has the path of an uploaded file; it is not indexed', {
              mountPointId: mountPoint.id, relativePath,
            });
            result.errors.push(`${relativePath}: an uploaded file kept in the database has this path too, so the file in the folder is not indexed; rename or move the file to keep both, and the uploaded file stays under this name`);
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
        unread.push(relativePath);
        const errorMsg = getErrorMessage(fileError);
        logger.warn('Error processing file during mount scan', {
          relativePath,
          error: errorMsg,
        });
        result.errors.push(`${relativePath}: ${publicErrorMessage(fileError)}`);

        // Try to mark the link as failed if it exists in DB.
        const existing = existingByPath.get(foldStorePath(relativePath));
        if (existing && existing.source !== 'database') {
          await repos.docMountFileLinks.update(existing.id, {
            conversionStatus: 'failed',
            conversionError: publicErrorMessage(fileError),
          }).catch((markError: unknown) => {
            logger.warn('A file that could not be scanned could not be marked so', {
              mountPointId: mountPoint.id, relativePath, error: getErrorMessage(markError),
            });
          });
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
    const keptForNow = await keepRenamedFilesClosed(mountPoint, [...existingByPath]
      .filter(([foldedPath, existing]) => !seenPaths.has(foldedPath) && existing.source !== 'database').map(([, existing]) => existing), { unread });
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
      if (keptForNow.has(existing.id)) {
        result.errors.push(`${existing.relativePath}: no longer there, but closed to characters; its entry stays until a file or folder that may hold it under another name can be read`);
        continue;
      }
      if (await staysClosedUnindexed(mountPoint, existing)) continue;
      try {
        const removed = await removeMountFile(mountPoint.id, existing, {
          unless: async () => {
            const onDisk = await isListedOnDiskNow(mountPoint, existing.relativePath);
            if (onDisk) keptOnDisk++;
            return onDisk;
          },
        });
        if (removed) result.filesDeleted++;
      } catch (error) {
        // It stays until a scan can delete it, and holds up no other entry.
        logger.warn('Scan could not remove a file that is gone from the index', {
          mountPointId: mountPoint.id, relativePath: existing.relativePath, error: getErrorMessage(error),
        });
        result.errors.push(`${existing.relativePath}: ${publicErrorMessage(error)}`);
      }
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
    const { pruned: foldersPruned, errors: folderErrors } = await pruneFolderRowsWithoutDirectory(mountPoint, unreadableDirs);
    result.errors.push(...folderErrors);
    if (foldersPruned > 0) result.foldersPruned = foldersPruned;

    // 8. Update mount point with scan results
    await finishScan(mountPoint);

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
