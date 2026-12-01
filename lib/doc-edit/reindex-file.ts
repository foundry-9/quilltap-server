/**
 * Single-File Re-indexing
 *
 * Re-indexes a single file within a document store after an edit.
 * Reuses the conversion and chunking logic from the mount index scanner
 * but operates on a single file rather than scanning the entire mount point.
 *
 * Only applies to document_store scope files — project and general files
 * are not tracked in the mount index.
 *
 * @module doc-edit/reindex-file
 */

import path from 'path';
import fs from 'fs/promises';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { computeSha256 } from '@/lib/file-storage/scanner';
import { getRepositories } from '@/lib/repositories/factory';
import { convertToPlainText } from '@/lib/mount-index/converters';
import { chunkDocument } from '@/lib/mount-index/chunker';
import { policyFromContent, DEFAULT_DOCUMENT_POLICY } from '@/lib/doc-edit/document-policy';
import { isThemeDraftStorePath } from '@/lib/themes/drafts/location';

const logger = createServiceLogger('DocEdit:ReindexFile');

/**
 * Detect file type from extension (matches scanner.ts logic).
 */
function detectFileType(filePath: string): 'pdf' | 'docx' | 'markdown' | 'txt' | 'json' | 'jsonl' | null {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.pdf': return 'pdf';
    case '.docx': return 'docx';
    case '.md': case '.markdown': return 'markdown';
    case '.txt': return 'txt';
    case '.json': return 'json';
    case '.jsonl': case '.ndjson': return 'jsonl';
    default: return null;
  }
}

/**
 * Re-index a single file after it has been edited.
 *
 * This function:
 * 1. Reads the file from disk
 * 2. Computes its new SHA256 hash
 * 3. Converts to plain text
 * 4. Chunks the text
 * 5. Updates the file record and chunks in the mount index DB
 * 6. Embedding jobs are NOT enqueued here (same pattern as scanner)
 *
 * @param mountPointId - The mount point this file belongs to
 * @param relativePath - Path relative to mount point basePath (or virtual path for database-backed stores)
 * @param absolutePath - Absolute filesystem path to the file, or empty string for database-backed stores
 */
/**
 * A file that no longer has any text keeps no chunks. Without this, emptying
 * a document (or losing a blob's extracted text) left the chunks of its last
 * revision in the index, where search and every character's context went on
 * reading them.
 */
async function retireChunksOfTextlessFile(mountPointId: string, relativePath: string): Promise<void> {
  const repos = getRepositories();
  const link = await repos.docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath);
  if (!link) return;
  await repos.docMountChunks.deleteByLinkId(link.id);
  if (link.chunkCount > 0) {
    await repos.docMountFileLinks.update(link.id, { chunkCount: 0 });
  }
  logger.debug('Retired the chunks of a file that now has no text', {
    mountPointId,
    relativePath,
    hadChunks: link.chunkCount,
  });
}

export async function reindexSingleFile(
  mountPointId: string,
  relativePath: string,
  absolutePath: string
): Promise<void> {
  const repos = getRepositories();

  const fileType = detectFileType(relativePath);
  if (!fileType) {
    return;
  }

  try {
    // A theme draft's files (`Themes/` in Quilltap General) are a theme's
    // JSON and CSS, not knowledge: they are never chunked, so nothing of
    // them reaches search or a character's context. Any chunks a link
    // gathered before (a file moved into the folder) are dropped.
    if (await isThemeDraftStorePath(mountPointId, relativePath)) {
      const draftLink = await repos.docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath);
      if (draftLink && draftLink.chunkCount > 0) {
        await repos.docMountChunks.deleteByLinkId(draftLink.id);
        await repos.docMountFileLinks.update(draftLink.id, { chunkCount: 0 });
      }
      logger.debug('Not chunking a theme draft file', { mountPointId, relativePath, droppedChunks: draftLink?.chunkCount ?? 0 });
      return;
    }

    // Database-backed store: bytes come from doc_mount_documents, not the
    // filesystem. Skip fs.stat / convertToPlainText and chunk directly.
    const mountPoint = await repos.docMountPoints.findById(mountPointId);
    const isDatabaseBacked = mountPoint?.mountType === 'database';

    let plainText: string;
    let sha256: string;
    let fileSizeBytes: number;
    let lastModifiedIso: string;

    if (isDatabaseBacked) {
      // Two possible text sources for database-backed stores:
      //   1. doc_mount_documents.content — native text formats (.md/.txt/.json/...)
      //   2. doc_mount_blobs.extractedText — derived plain text for pdf/docx
      // sha + size reflect the source-of-truth bytes (the blob for blob-backed
      // files, the text content for native text) so file-mirror drift detection
      // stays meaningful.
      const doc = await repos.docMountDocuments.findByMountPointAndPath(mountPointId, relativePath);
      if (doc) {
        plainText = doc.content;
        sha256 = doc.contentSha256;
        fileSizeBytes = Buffer.byteLength(doc.content, 'utf-8');
        lastModifiedIso = doc.lastModified;
      } else {
        const blob = await repos.docMountBlobs.findByMountPointAndPath(mountPointId, relativePath);
        if (!blob || !blob.extractedText || blob.extractedText.trim().length === 0) {
          await retireChunksOfTextlessFile(mountPointId, relativePath);
          return;
        }
        plainText = blob.extractedText;
        sha256 = blob.sha256;
        fileSizeBytes = blob.sizeBytes;
        lastModifiedIso = blob.updatedAt;
      }
    } else {
      const [stat, computedSha] = await Promise.all([
        fs.stat(absolutePath),
        computeSha256(absolutePath),
      ]);
      const converted = await convertToPlainText(absolutePath, fileType);
      if (!converted || converted.trim().length === 0) {
        await retireChunksOfTextlessFile(mountPointId, relativePath);
        return;
      }
      plainText = converted;
      sha256 = computedSha;
      fileSizeBytes = stat.size;
      lastModifiedIso = stat.mtime.toISOString();
    }

    // Chunk the text
    const chunks = chunkDocument(plainText);

    // Per-document policy lives in the markdown frontmatter. For database
    // stores `plainText` IS the raw markdown (doc.content still carries the
    // frontmatter block); for filesystem stores `plainText` has already been
    // frontmatter-stripped by convertToPlainText, so re-read the raw bytes.
    let policy = DEFAULT_DOCUMENT_POLICY;
    if (fileType === 'markdown') {
      try {
        const rawForPolicy = isDatabaseBacked
          ? plainText
          : await fs.readFile(absolutePath, 'utf-8');
        policy = policyFromContent(rawForPolicy);
      } catch {
        policy = DEFAULT_DOCUMENT_POLICY;
      }
    }

    // Find existing link record
    const existingLink = await repos.docMountFileLinks.findByMountPointAndPath(
      mountPointId,
      relativePath
    );

    // Resolve the link the new chunks attach to.
    //
    // Database-backed stores keep their bytes in doc_mount_documents /
    // doc_mount_blobs, and their file row + link are written by the content
    // writer (linkDocumentContent / linkBlobContent) before reindex ever runs.
    // We must NOT route them through linkFilesystemFile: that helper resolves a
    // file row by (sha256, source = 'database') and, finding none — which is the
    // case whenever the content was copied in from a filesystem mount, whose
    // only file row carries source = 'filesystem' — forks a brand-new,
    // content-less file row and repoints the link to it. That severs the
    // document from its doc_mount_documents content row, leaving the file listed
    // but unopenable. So for database stores we refresh chunk metadata on the
    // existing link in place and leave the file row / content row untouched.
    let linkId: string;
    if (isDatabaseBacked) {
      if (!existingLink) {
        // The content writer always creates the link first; with no link there
        // is nothing to reindex against, and fabricating a file row here would
        // create exactly the content-less orphan this branch exists to avoid.
        logger.warn('Skipping reindex: database-backed file has no link row', {
          mountPointId,
          relativePath,
        });
        return;
      }
      await repos.docMountChunks.deleteByLinkId(existingLink.id);
      await repos.docMountFileLinks.update(existingLink.id, {
        conversionStatus: 'converted',
        plainTextLength: plainText.length,
        chunkCount: chunks.length,
        lastModified: lastModifiedIso,
      });
      // Only markdown carries policy frontmatter; non-markdown links keep their
      // permissive defaults, so don't disturb them here.
      if (fileType === 'markdown') {
        await repos.docMountFileLinks.updatePolicyFlags(existingLink.id, {
          allowEmbed: policy.embed,
          allowCharacterRead: policy.characterRead,
          allowCharacterWrite: policy.characterWrite,
        });
      }
      linkId = existingLink.id;
    } else {
      if (existingLink) {
        await repos.docMountChunks.deleteByLinkId(existingLink.id);
      }
      const link = await repos.docMountFileLinks.linkFilesystemFile({
        mountPointId,
        relativePath,
        fileName: path.basename(relativePath),
        fileType,
        sha256,
        fileSizeBytes,
        lastModified: lastModifiedIso,
        source: 'filesystem',
        conversionStatus: 'converted',
        plainTextLength: plainText.length,
        chunkCount: chunks.length,
        allowEmbed: policy.embed,
        allowCharacterRead: policy.characterRead,
        allowCharacterWrite: policy.characterWrite,
      });
      linkId = link.id;
    }

    // Insert new chunks
    if (chunks.length > 0) {
      const chunkData = chunks.map(chunk => ({
        linkId,
        mountPointId,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        tokenCount: chunk.tokenCount,
        headingContext: chunk.headingContext,
        embedding: null,
      }));
      await repos.docMountChunks.bulkInsert(chunkData);
    }

    // NOTE: Embedding jobs should be enqueued by the caller if needed,
    // following the same pattern as the scan runner.

  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    logger.warn('Failed to re-index file after edit', {
      mountPointId,
      relativePath,
      error: errorMsg,
    });
    // Non-fatal: the edit succeeded, re-indexing is best-effort
  }
}
