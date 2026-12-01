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
import { computeSha256 } from '@/lib/file-storage/scanner';
import { getRepositories } from '@/lib/repositories/factory';
import { convertToPlainText } from './converters';
import { chunkDocument } from './chunker';
import { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { policyFromContent, DEFAULT_DOCUMENT_POLICY } from '@/lib/doc-edit/document-policy';
import { assertBasePathAvailable, checkBasePathAvailability } from './base-path-availability';
import { foldStorePath } from './store-path-fold';
import { isEvictedCloudPlaceholder } from '@/lib/files/cloud-placeholder';
import { walkTree } from '@/lib/files/walk';
import { PathOutsideBaseError, resolveInside } from '@/lib/paths/resolve-inside';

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
 * Detect file type from extension.
 *
 * @param filePath - File path (relative or absolute)
 * @returns The logical file type, or null if not supported
 */
export function detectFileType(filePath: string): 'pdf' | 'docx' | 'markdown' | 'txt' | null {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.pdf': return 'pdf';
    case '.docx': return 'docx';
    case '.md': case '.markdown': return 'markdown';
    case '.txt': return 'txt';
    default: return null;
  }
}

/**
 * Check if a relative path matches a glob-like pattern (simple implementation).
 * Supports:
 *  - `*.md`, `*.txt` — file extension matching
 *  - `.git`, `node_modules` — directory/file name matching against any path segment
 *
 * @param relativePath - Path relative to the mount point basePath
 * @param pattern      - The include/exclude pattern
 * @returns True if the path matches the pattern
 */
export function matchesPattern(relativePath: string, pattern: string): boolean {
  if (pattern.startsWith('*.')) {
    // File extension match — compare the suffix after the '*'
    return relativePath.endsWith(pattern.substring(1));
  }
  // Directory/file name match — check if any path segment matches exactly
  const segments = relativePath.split(path.sep);
  return segments.some(seg => seg === pattern);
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
      if (
        dirent.isFile() &&
        (includePatterns.length === 0 || includePatterns.some(pattern => matchesPattern(relativePath, pattern)))
      ) {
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
          error: err instanceof Error ? err.message : String(err),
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
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') gone.add(row.id);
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

/**
 * Process a single file under a mount point — hash, compare, convert, chunk,
 * and persist if changed. Does NOT enqueue embedding jobs; callers are
 * responsible for that.
 *
 * Idempotent: if the on-disk sha256 matches the stored record, returns
 * { status: 'unchanged' } without touching the database.
 *
 * A file evicted to a cloud placeholder returns { status: 'in-cloud' } before
 * anything reads it — hashing it would make iCloud or OneDrive download it.
 * Its index entry, if any, is left as it was.
 *
 * @param mountPoint   - The mount point this file belongs to
 * @param absolutePath - Full path to the file on disk
 * @param relativePath - Path relative to the mount point's basePath
 */
export async function processMountFile(
  mountPoint: DocMountPoint,
  absolutePath: string,
  relativePath: string
): Promise<ProcessFileOutcome> {
  const repos = getRepositories();

  const fileType = detectFileType(relativePath);
  if (!fileType) return { status: 'unsupported' };

  const stat = await fs.stat(absolutePath);
  // No per-file log here: a scan of an iCloud-synced folder meets thousands
  // of these and rolled the log over several times. scanMountPoint logs one
  // summary line; the watcher logs its single file.
  if (isEvictedCloudPlaceholder(stat)) {
    return { status: 'in-cloud' };
  }

  const sha256 = await computeSha256(absolutePath);
  const existing = await repos.docMountFileLinks.findByMountPointAndPath(
    mountPoint.id,
    relativePath
  );

  if (existing && existing.sha256 === sha256) {
    // The lookup above is case-insensitive, so the same bytes under a
    // re-cased name are still "unchanged". The disk names the file: take its
    // spelling, and keep the chunks and embeddings.
    if (existing.relativePath !== relativePath) {
      await repos.docMountFileLinks.update(existing.id, {
        relativePath,
        fileName: path.basename(relativePath),
      });
      logger.debug('Adopted a re-cased path for an unchanged file', {
        mountPointId: mountPoint.id,
        from: existing.relativePath,
        to: relativePath,
      });
    }
    return { status: 'unchanged' };
  }

  const plainText = await convertToPlainText(absolutePath, fileType);
  if (!plainText || plainText.trim().length === 0) {
    if (!existing) return { status: 'empty' };
    // An indexed file that now has no text: its old chunks describe content
    // that is gone. Retire them and record the new bytes, so search stops
    // answering from the previous revision and the next scan sees the file
    // as unchanged instead of converting it again.
    await repos.docMountChunks.deleteByLinkId(existing.id);
    await repos.docMountFileLinks.linkFilesystemFile({
      mountPointId: mountPoint.id,
      relativePath,
      fileName: path.basename(relativePath),
      fileType,
      sha256,
      fileSizeBytes: stat.size,
      lastModified: stat.mtime.toISOString(),
      conversionStatus: 'converted',
      plainTextLength: 0,
      chunkCount: 0,
      allowEmbed: existing.allowEmbed,
      allowCharacterRead: existing.allowCharacterRead,
      allowCharacterWrite: existing.allowCharacterWrite,
    });
    logger.debug('Retired the chunks of a file that no longer has text', {
      mountPointId: mountPoint.id,
      relativePath,
    });
    return { status: 'modified', chunksCreated: 0 };
  }

  const chunks = chunkDocument(plainText);

  // Per-document policy lives in the markdown frontmatter, which
  // convertToPlainText has already stripped — parse it from the raw bytes.
  // Non-markdown files keep the permissive defaults.
  let policy = DEFAULT_DOCUMENT_POLICY;
  if (fileType === 'markdown') {
    try {
      policy = policyFromContent(await fs.readFile(absolutePath, 'utf-8'));
    } catch {
      policy = DEFAULT_DOCUMENT_POLICY;
    }
  }

  if (existing) {
    await repos.docMountChunks.deleteByLinkId(existing.id);
  }

  // Upsert the (file, link) pair. linkFilesystemFile finds-or-creates the
  // content row by sha (keeping its UUID stable across rewrites) and
  // (re)points the link at the new content.
  const link = await repos.docMountFileLinks.linkFilesystemFile({
    mountPointId: mountPoint.id,
    relativePath,
    fileName: path.basename(relativePath),
    fileType,
    sha256,
    fileSizeBytes: stat.size,
    lastModified: stat.mtime.toISOString(),
    conversionStatus: 'converted',
    plainTextLength: plainText.length,
    chunkCount: chunks.length,
    allowEmbed: policy.embed,
    allowCharacterRead: policy.characterRead,
    allowCharacterWrite: policy.characterWrite,
  });

  const outcome: 'new' | 'modified' = existing ? 'modified' : 'new';

  if (chunks.length > 0) {
    await repos.docMountChunks.bulkInsert(
      chunks.map(chunk => ({
        linkId: link.id,
        mountPointId: mountPoint.id,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        tokenCount: chunk.tokenCount,
        headingContext: chunk.headingContext,
        embedding: null,
      }))
    );
  }

  return { status: outcome, chunksCreated: chunks.length };
}

/**
 * Remove a file and its chunks from the mount index.
 *
 * @param mountPointId - The mount point containing the file
 * @param relativePath - Path relative to the mount point's basePath
 * @returns true if a record was removed, false if none existed
 */
export async function removeMountFile(
  mountPointId: string,
  relativePath: string
): Promise<boolean> {
  const repos = getRepositories();

  const existing = await repos.docMountFileLinks.findByMountPointAndPath(
    mountPointId,
    relativePath
  );
  if (!existing) return false;

  await repos.docMountFileLinks.deleteWithGC(existing.id);
  return true;
}

/**
 * Recompute and persist a mount point's aggregate totals (file count,
 * chunk count, total bytes). Called after any mutation that could
 * affect the rollups.
 */
export async function updateMountPointTotals(mountPointId: string): Promise<void> {
  const repos = getRepositories();
  const files = await repos.docMountFiles.findByMountPointId(mountPointId);
  const totalChunks = files.reduce((sum, f) => sum + (f.chunkCount || 0), 0);
  const totalSize = files.reduce((sum, f) => sum + (f.fileSizeBytes || 0), 0);
  await repos.docMountPoints.updateLastScanned(
    mountPointId,
    files.length,
    totalChunks,
    totalSize
  );
}

/**
 * Scan a single mount point: walk the filesystem, detect changes,
 * convert files to plain text, chunk, and persist to the database.
 *
 * @param mountPoint - The mount point configuration to scan
 * @returns ScanResult with counts and any errors encountered
 */
export async function scanMountPoint(mountPoint: DocMountPoint): Promise<ScanResult> {
  const repos = getRepositories();
  const result = emptyScanResult(mountPoint.id);

  // Database-backed stores have no filesystem to walk. Delegate to
  // rescanDatabaseMountPoint, which re-emits write events so the embedding
  // scheduler rechunks every document.
  if (mountPoint.mountType === 'database') {
    logger.info('Starting database-backed mount point rescan', {
      mountPointId: mountPoint.id,
      name: mountPoint.name,
    });
    await repos.docMountPoints.updateScanStatus(mountPoint.id, 'scanning');
    try {
      const { rescanDatabaseMountPoint } = await import('./database-store');
      const count = await rescanDatabaseMountPoint(mountPoint);
      result.filesScanned = count;
      result.filesModified = count;
      await updateMountPointTotals(mountPoint.id);
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      logger.error('Database-backed rescan failed', {
        mountPointId: mountPoint.id,
        error: errorMsg,
      });
      await repos.docMountPoints.updateScanStatus(mountPoint.id, 'error', errorMsg);
      result.errors.push(`Rescan failed: ${errorMsg}`);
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
    await repos.docMountPoints.updateScanStatus(mountPoint.id, 'error', availability.message);
    result.errors.push(availability.message);
    result.unavailable = availability.message;
    return result;
  }

  logger.info('Starting mount point scan', {
    mountPointId: mountPoint.id,
    basePath: mountPoint.basePath,
    name: mountPoint.name,
  });

  // 1. Update scan status to 'scanning'
  await repos.docMountPoints.updateScanStatus(mountPoint.id, 'scanning');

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
      throw new Error(`The path '${mountPoint.basePath}' could not be read`);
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
        const errorMsg = fileError instanceof Error ? fileError.message : String(fileError);
        logger.warn('Error processing file during mount scan', {
          relativePath,
          error: errorMsg,
        });
        result.errors.push(`${relativePath}: ${errorMsg}`);

        // Try to mark the link as failed if it exists in DB.
        const existing = existingByPath.get(foldStorePath(relativePath));
        if (existing) {
          await repos.docMountFileLinks.update(existing.id, {
            conversionStatus: 'failed',
            conversionError: errorMsg,
          }).catch(() => {});
        }
      }
    }

    // 6. Detect deleted files (in DB but not on disk). A file under a
    //    directory the walk could not read was not looked for, so its absence
    //    from `seenPaths` means nothing: it keeps its index entry.
    let keptUnderUnreadable = 0;
    for (const [foldedPath, existing] of existingByPath) {
      if (seenPaths.has(foldedPath)) continue;
      if (unreadableDirs.some(dir => isAtOrUnder(existing.relativePath, dir))) {
        keptUnderUnreadable++;
        continue;
      }
      if (await removeMountFile(mountPoint.id, existing.relativePath)) {
        result.filesDeleted++;
      }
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
    const errorMsg = error instanceof Error ? error.message : String(error);
    logger.error('Mount point scan failed', {
      mountPointId: mountPoint.id,
      error: errorMsg,
    });
    await repos.docMountPoints.updateScanStatus(mountPoint.id, 'error', errorMsg);
    result.errors.push(`Scan failed: ${errorMsg}`);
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
          error: err instanceof Error ? err.message : String(err),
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
