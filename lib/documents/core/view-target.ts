/**
 * Which store files Document Mode shows read-only rather than edits.
 *
 * @module lib/documents/core/view-target
 */

import path from 'path';
import { isTextFile, statResolvedFile, type ResolvedPath } from '@/lib/doc-edit';
import { findHeldUpload, findIndexedEntry } from '@/lib/mount-index/indexed-place';
import { isSvgFilePath } from '@/lib/mount-index/text-file-types';
import { heldInAnotherEncoding, statDocument } from './read';
import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import type { DocumentViewTarget } from '@/lib/folder-browser/document-actions';

/**
 * Whether a resolved document is one Document Mode shows read-only rather
 * than edits: any file in a document store that is not a text file, or whose
 * text is not valid UTF-8 and so could not be saved back. Its bytes are never
 * handed on as text — the viewer fetches them itself, and no model is given
 * them through Document Mode. Null for any other text file, for a
 * file outside a store (the legacy project and general areas, which the
 * viewer cannot address), and for a store file that does not exist. A file named
 * through a linked folder is shown under its own path, where its entry is (#1135).
 */
export async function viewTargetFor(resolved: ResolvedPath): Promise<DocumentViewTarget | null> {
  if (!resolved.mountPointId) return null;
  // Both kinds of store keep the same text files as documents (#768), so one
  // list decides. The exception is a standalone SVG kept in the database as
  // a blob (too large, not text, or an upload a folder-backed store has not on
  // disk): it is an image to look at.
  const maybeSvgBlob = isSvgFilePath(resolved.relativePath)
    && (resolved.mountType === 'database' || (await statDocument(resolved)) === null);
  if (isTextFile(resolved.relativePath) && !maybeSvgBlob && !(await heldInAnotherEncoding(resolved))) return null;
  const { mountPointId } = resolved;
  const store = await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(mountPointId));
  if (!store) return null;
  const link = (await findIndexedEntry(store, resolved.relativePath))
    ?? ((await statDocument(resolved)) === null ? await findHeldUpload(store, resolved.relativePath) : null);
  if (maybeSvgBlob && link?.fileType !== 'blob') return null;
  if (link) {
    return {
      mountPointId: resolved.mountPointId,
      relativePath: link.relativePath,
      fileName: link.fileName,
      fileType: link.fileType,
      fileSizeBytes: link.fileSizeBytes,
      originalMimeType: link.originalMimeType ?? null,
      updatedAt: link.updatedAt,
    };
  }
  if (resolved.mountType === 'database' || !resolved.absolutePath) return null;
  // A file on disk the store does not index (its kind is outside the
  // include patterns) is still there to look at.
  const stat = await statResolvedFile(resolved);
  if (!stat || !stat.isFile) return null;
  return {
    mountPointId: resolved.mountPointId,
    relativePath: resolved.relativePath,
    fileName: path.basename(resolved.relativePath),
    fileType: 'blob',
    fileSizeBytes: stat.size,
    originalMimeType: null,
    updatedAt: stat.mtime.toISOString(),
  };
}
