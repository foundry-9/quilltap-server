/**
 * Filesystem Scanner
 *
 * Walks the files directory and returns inventory of physical files.
 * Used by the stray-file survey (`lib/files/stray-files.ts`), which reads
 * the directory itself to find files loose in no store.
 *
 * @module file-storage/scanner
 */

import { stat } from 'fs/promises';
import { join, extname } from 'path';
import { createLogger } from '@/lib/logging/create-logger';
import { walkTree } from '@/lib/files/walk';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createLogger('file-storage:scanner');

// ============================================================================
// TYPES
// ============================================================================

export interface ScannedFile {
  /** Path relative to the base files directory */
  relativePath: string;
  /** Filename only */
  name: string;
  /** File size in bytes */
  size: number;
  /** Last modified time */
  mtime: Date;
  /** Whether this entry is a directory */
  isDirectory: boolean;
}

// ============================================================================
// MIME TYPE DETECTION
// ============================================================================

const EXTENSION_MIME_MAP: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.tiff': 'image/tiff',
  '.tif': 'image/tiff',
  '.avif': 'image/avif',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.ts': 'text/typescript',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.csv': 'text/csv',
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.tar': 'application/x-tar',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.avi': 'video/x-msvideo',
};

/**
 * Detect MIME type from filename extension
 */
export function detectMimeType(filename: string): string {
  const ext = extname(filename).toLowerCase();
  return EXTENSION_MIME_MAP[ext] || 'application/octet-stream';
}

// ============================================================================
// SCANNER
// ============================================================================

/** Directories to skip during scanning */
const SKIP_DIRS = new Set(['_thumbnails']);

/** File patterns to skip */
function shouldSkipFile(name: string): boolean {
  return name.startsWith('.') || name.endsWith('.meta.json');
}

/**
 * Directories the store migrations (v4.3 onward) left as safety-net copies of
 * files they moved into document stores: `<projectId>_doc_store_archive`,
 * `_general/_uploads_archive`, `story-backgrounds_archive` and the like, and
 * a second pass's `…_archive_v2` (or, past `_v99`, `…_archive_<uuid>`) when
 * the plain name was taken. Their contents are not live storage and never
 * strays, so the scan does not walk them.
 */
const MIGRATION_ARCHIVE_DIR = /_archive(?:_v\d+|_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/i;

function isMigrationArchiveDir(name: string): boolean {
  return MIGRATION_ARCHIVE_DIR.test(name);
}

/**
 * Scan a directory tree relative to a base path.
 *
 * Returns all files and directories found, excluding:
 * - `_thumbnails/` directory
 * - Migration archive directories (`<projectId>_doc_store_archive/` at the top
 *   level, `*_archive/` siblings under `_general/`, and their `_vN` second
 *   passes)
 * - Hidden files (starting with `.`)
 * - Legacy `.meta.json` sidecar files
 *
 * @param basePath - The root files directory
 * @param relativeTo - Optional subdirectory to scope the scan (relative to basePath)
 * @returns Array of scanned file/directory entries
 */
export async function scanDirectory(
  basePath: string,
  relativeTo?: string
): Promise<ScannedFile[]> {
  const results: ScannedFile[] = [];

  await walkTree(
    basePath,
    async ({ name, relativePath, absolutePath, dirent }) => {
      // Skip hidden files and sidecars
      if (shouldSkipFile(name)) return false;

      if (dirent.isDirectory()) {
        // Skip special directories
        if (SKIP_DIRS.has(name) || isMigrationArchiveDir(name)) return false;
        try {
          const stats = await stat(absolutePath);
          results.push({ relativePath, name, size: 0, mtime: stats.mtime, isDirectory: true });
        } catch {
          // Skip inaccessible directories
          return false;
        }
        return true;
      }

      if (dirent.isFile()) {
        try {
          const stats = await stat(absolutePath);
          results.push({ relativePath, name, size: stats.size, mtime: stats.mtime, isDirectory: false });
        } catch {
          // Skip inaccessible files
        }
      }
      return false;
    },
    {
      from: relativeTo,
      separator: 'posix',
      onReadError: (relativeDir, error) => {
        if (error.code === 'ENOENT') return;
        logger.warn('Error reading directory during scan', {
          dir: relativeDir ? join(basePath, relativeDir) : basePath,
          error: getErrorMessage(error),
        });
      },
    },
  );

  return results;
}
