/**
 * Single-File Re-indexing
 *
 * Re-indexes a single file within a document store after an edit.
 * Operates on a single file rather than scanning the entire mount point.
 *
 * Only applies to document_store scope files — project and general files
 * are not tracked in the mount index.
 *
 * Which files a store indexes is the scanner's one gate (`indexedFileType`),
 * so a file this re-chunks is a file the next scan keeps (#400). A file in a
 * folder-backed store is indexed by the scanner's own pass
 * (`processMountFile`); this module adds only the database-backed store's
 * read of its bytes from the index, and the theme-draft rule.
 *
 * @module doc-edit/reindex-file
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { chunkDocument, chunkStoreFile } from '@/lib/mount-index/chunker';
import { indexedFileType, processMountFile } from '@/lib/mount-index/scanner';
import { isExtractableBlobPath } from '@/lib/mount-index/path-utils';
import { isUploadWithoutFile } from '@/lib/mount-index/indexed-place';
import { withIndexPathLock } from '@/lib/mount-index/index-path-lock';
import { policyFor } from '@/lib/doc-edit/document-policy';
import { isUnderDisguisesFolder } from '@/lib/disguises/folders';
import { isThemeDraftStorePath } from '@/lib/themes/drafts/location';
import type { SupportedFileType } from '@/lib/mount-index/converters';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createServiceLogger('DocEdit:ReindexFile');

/**
 * A file that no longer has any text keeps no chunks. Without this, emptying
 * a document (or losing a blob's extracted text) left the chunks of its last
 * revision in the index, where search and every character's context went on
 * reading them.
 */
async function retireChunksOfTextlessFile(mountPointId: string, relativePath: string): Promise<void> {
  const repos = getRepositories();
  const link = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath));
  if (!link) return;
  await repos.docMountChunks.replaceForLink(link.id, mountPointId, []);
  logger.debug('Retired the chunks of a file that now has no text', {
    mountPointId,
    relativePath,
    hadChunks: link.chunkCount,
  });
}

/**
 * A theme draft's files (`Themes/` in Quilltap General) are a theme's JSON
 * and CSS, not knowledge: they are never chunked, so nothing of them reaches
 * search or a character's context. Any chunks a link gathered before (a file
 * moved into the folder) are dropped.
 */
async function dropThemeDraftChunks(mountPointId: string, relativePath: string): Promise<void> {
  const repos = getRepositories();
  const draftLink = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath));
  if (draftLink && draftLink.chunkCount > 0) {
    await repos.docMountChunks.replaceForLink(draftLink.id, mountPointId, []);
  }
  logger.debug('Not chunking a theme draft file', { mountPointId, relativePath, droppedChunks: draftLink?.chunkCount ?? 0 });
}

/**
 * What became of one file of a database-backed store when it was re-indexed
 * ({@link reindexDatabaseStoreFile}).
 */
export type DatabaseReindexOutcome =
  /** Chunked afresh from the text the index holds. */
  | { status: 'rechunked'; chunks: number }
  /** No text to chunk: any chunks it had are retired. */
  | { status: 'textless' }
  /** No link row at the path: nothing to index against. */
  | { status: 'no-link' }
  /** A theme draft's file: never chunked. */
  | { status: 'theme-draft' }
  /** Not a type the store indexes (`indexedFileType`). */
  | { status: 'unsupported' };

/**
 * Re-chunk one document of a database-backed store from the bytes the index
 * holds for it. Runs behind the file's indexing lock.
 *
 * Possible text sources:
 *   1. doc_mount_documents.content — native text formats (.md/.txt/.json/...)
 *   2. the blob link's extractedText — derived plain text for pdf/docx, and an
 *      uploaded text file's own text
 *   3. the same column on a link whose path nothing is extracted from
 *      (`isExtractableBlobPath`; of the indexed types, an `.svg`) — the
 *      picture's album record. It is Markdown about the picture and not the
 *      diagram's source, so it is chunked as the album save chunks it
 *      (`lib/photos/chunk-extracted-text.ts`), where `chunkStoreFile` would
 *      answer nothing for a diagram's path.
 */
async function reindexDatabaseDocument(
  mountPointId: string,
  relativePath: string,
  fileType: SupportedFileType,
): Promise<DatabaseReindexOutcome> {
  const repos = getRepositories();

  let plainText: string;
  let lastModifiedIso: string;
  let isPictureRecord = false;
  let policyText: string;
  const doc = await repos.docMountDocuments.findByMountPointAndPath(mountPointId, relativePath);
  if (doc) {
    plainText = doc.content;
    policyText = doc.content;
    lastModifiedIso = doc.lastModified;
  } else {
    const blob = await repos.docMountBlobs.findByMountPointAndPath(mountPointId, relativePath);
    if (!blob || !blob.extractedText || blob.extractedText.trim().length === 0) {
      await retireChunksOfTextlessFile(mountPointId, relativePath);
      return { status: 'textless' };
    }
    plainText = blob.extractedText;
    // The link's own time, not the shared bytes' row's: an editor holding the
    // mtime its save returned must still match it after this pass.
    lastModifiedIso = blob.lastModified;
    isPictureRecord = !isExtractableBlobPath(relativePath);
    // What an upload asks for is in its own bytes. The text on its link was
    // derived from them, and need not have kept the frontmatter.
    const bytes = fileType === 'markdown' ? await repos.docMountBlobs.readDataByFileId(blob.fileId) : null;
    policyText = bytes ? bytes.toString('utf-8') : plainText;
  }

  // The file row + link of a database-backed store are written by the content
  // writer (linkDocumentContent / linkBlobContent) before reindex ever runs.
  // They must NOT go through linkFilesystemFile: that helper resolves a file
  // row by (sha256, source = 'database') and, finding none — which is the case
  // whenever the content was copied in from a filesystem mount, whose only
  // file row carries source = 'filesystem' — forks a brand-new, content-less
  // file row and repoints the link to it. That severs the document from its
  // doc_mount_documents content row, leaving the file listed but unopenable.
  // So the chunks are rebuilt on the existing link in place and the file row
  // / content row are left untouched.
  const existingLink = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath));
  if (!existingLink) {
    // The content writer always creates the link first; with no link there
    // is nothing to reindex against, and fabricating a file row here would
    // create exactly the content-less orphan this branch exists to avoid.
    logger.warn('Skipping reindex: database-backed file has no link row', {
      mountPointId,
      relativePath,
    });
    return { status: 'no-link' };
  }

  const chunks = isPictureRecord ? chunkDocument(plainText) : chunkStoreFile(relativePath, plainText);

  // Per-document policy (`policyFor`): closed under `Disguises/`; elsewhere
  // the markdown frontmatter of the file's own text.
  const policy = policyFor(relativePath, fileType, policyText);

  // The chunks and the link's count change together, in one transaction.
  await repos.docMountChunks.replaceForLink(existingLink.id, mountPointId, chunks);
  await repos.docMountFileLinks.update(existingLink.id, {
    conversionStatus: 'converted',
    plainTextLength: plainText.length,
    chunkCount: chunks.length,
    lastModified: lastModifiedIso,
  });
  // Only markdown carries policy frontmatter; non-markdown links keep their
  // permissive defaults, so don't disturb them here — unless the path closes
  // them (`Disguises/`).
  if (fileType === 'markdown' || isUnderDisguisesFolder(relativePath)) {
    await repos.docMountFileLinks.updatePolicyFlags(existingLink.id, {
      allowEmbed: policy.embed,
      allowCharacterRead: policy.characterRead,
      allowCharacterWrite: policy.characterWrite,
    });
  }

  logger.debug('Re-chunked a database-backed document', {
    mountPointId,
    relativePath,
    fileType,
    pictureRecord: isPictureRecord,
    chunks: chunks.length,
  });
  return { status: 'rechunked', chunks: chunks.length };
}

/**
 * Re-index one file of a database-backed store: the file-type gate, the
 * theme-draft rule, then the re-chunk from the text the index holds, with the
 * link's policy flags (`policyFor`), behind the file's indexing lock.
 *
 * This is the one way a database store's file is indexed, and an upload whose
 * bytes a folder-backed store keeps in the database. `reindexSingleFile`
 * comes here after a write and swallows a failure; the operator reindex
 * (`lib/mount-index/reindex.ts`) comes here too and counts one, so this
 * throws what the repositories throw.
 */
export async function reindexDatabaseStoreFile(
  mountPoint: Pick<DocMountPoint, 'id' | 'mountType' | 'includePatterns' | 'excludePatterns'>,
  relativePath: string,
): Promise<DatabaseReindexOutcome> {
  const mountPointId = mountPoint.id;
  const fileType = indexedFileType(mountPoint, relativePath);
  if (!fileType) {
    logger.debug('Not re-indexing a file this store does not index', {
      mountPointId,
      relativePath,
      mountType: mountPoint.mountType,
    });
    return { status: 'unsupported' };
  }

  if (await isThemeDraftStorePath(mountPointId, relativePath)) {
    await withIndexPathLock(mountPointId, relativePath, () => dropThemeDraftChunks(mountPointId, relativePath));
    return { status: 'theme-draft' };
  }

  return withIndexPathLock(mountPointId, relativePath, () =>
    reindexDatabaseDocument(mountPointId, relativePath, fileType),
  );
}

/**
 * Re-index a single file after it has been edited: convert it to text, chunk
 * it, and replace the link's chunks. Embedding jobs are NOT enqueued here
 * (same pattern as the scanner); the caller enqueues them if needed.
 *
 * Best-effort: the edit has already succeeded, so a failure is logged and
 * swallowed.
 *
 * @param mountPointId - The mount point this file belongs to
 * @param relativePath - Path relative to mount point basePath (or virtual path for database-backed stores)
 * @param absolutePath - Absolute filesystem path to the file, or empty string for a file whose bytes are in the database
 * @param options.overUpload - The file was written over an upload kept in the database, whose entry is the file's now (`processMountFile`)
 */
export async function reindexSingleFile(
  mountPointId: string,
  relativePath: string,
  absolutePath: string,
  { overUpload = false }: { overUpload?: boolean } = {},
): Promise<void> {
  const repos = getRepositories();

  try {
    const mountPoint = await withStrictRepositoryFailures(() => repos.docMountPoints.findById(mountPointId));
    if (!mountPoint) {
      logger.debug('Not re-indexing a file in a store that is not there', { mountPointId, relativePath });
      return;
    }

    if (mountPoint.mountType === 'database' || await isUploadWithoutFile(mountPointId, relativePath, absolutePath)) {
      const outcome = await reindexDatabaseStoreFile(mountPoint, relativePath);
      logger.debug('Re-indexed a database-backed file after an edit', {
        mountPointId,
        relativePath,
        mountType: mountPoint.mountType,
        status: outcome.status,
      });
      return;
    }

    // One written over an upload has the upload's entry, whatever the patterns say.
    if (!overUpload && !indexedFileType(mountPoint, relativePath)) {
      logger.debug('Not re-indexing a file this store does not index', {
        mountPointId,
        relativePath,
        mountType: mountPoint.mountType,
      });
      return;
    }

    if (await isThemeDraftStorePath(mountPointId, relativePath)) {
      await withIndexPathLock(mountPointId, relativePath, () => dropThemeDraftChunks(mountPointId, relativePath));
      return;
    }

    // The scanner's own pass, lock included: a write the watcher has
    // already indexed reads as unchanged and is left alone.
    const outcome = await processMountFile(mountPoint, absolutePath, relativePath, { overUpload });
    logger.debug('Re-indexed a file on disk after an edit', {
      mountPointId,
      relativePath,
      status: outcome.status,
    });
  } catch (error) {
    const errorMsg = getErrorMessage(error);
    logger.warn('Failed to re-index file after edit', {
      mountPointId,
      relativePath,
      error: errorMsg,
    });
    // Non-fatal: the edit succeeded, re-indexing is best-effort
  }
}
