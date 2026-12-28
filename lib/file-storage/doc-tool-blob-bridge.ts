/**
 * Doc Tool Blob Bridge
 *
 * The write behind `doc_write_blob`: bytes a character or a console hands over
 * for a path in a document store. Like the bridges beside it, this module adds
 * only what is its own — here, that the tool overwrites the path it names and
 * that the file's text is indexed — and the write itself is `writeStoreBlob`,
 * over the ingest pipeline (`storeMountFile`): bitmaps are stored as WebP under
 * a `.webp` name, a PDF or DOCX has its text extracted, chunked and queued for
 * embedding, the document-written event fires and the store's stats refresh.
 * A file written by the tool is therefore stored exactly as the same file
 * uploaded through the Scriptorium (#427).
 *
 * The caller (the tool handler) resolves the store and runs every permission
 * and path gate first; nothing here decides who may write.
 *
 * Writes run on the parent's RW connection. The tool is reachable from the job
 * child (a character's tool call in an autonomous room's turn), where a
 * buffered write could neither extract text nor report the path and size of
 * what was stored, so the whole write is routed to the parent via host-RPC, the
 * way the avatar, Lantern and wardrobe bridges do. It commits at once, outside
 * the job's buffered batch.
 *
 * So the write lands before any delete or move the job buffered earlier. The
 * caller says what those are (`pendingInTurn`), and the parent refuses a path
 * that one of them still has to do with. Written there, the new bytes would go
 * into the old file's link and be deleted or carried off with it.
 *
 * @module file-storage/doc-tool-blob-bridge
 */

import { logger } from '@/lib/logger';
import type { PendingLinkChanges } from '@/lib/mount-index/store-file';
import { writeStoreBlob, type StoredBlob } from './store-blob';
import { isJobChild } from '@/lib/process/runtime';

const LOG_CONTEXT = 'file-storage.doc-tool-blob-bridge';

export interface WriteDocToolBlobInput {
  mountPointId: string;
  /** The canonical path asked for; the stored path may carry a `.webp` name. */
  relativePath: string;
  content: Buffer;
  contentType: string;
  originalFileName?: string;
  /**
   * The file's caption. Omitted means "no opinion": a new file gets none and
   * an overwritten one keeps the caption it had. A string replaces it.
   */
  description?: string;
  /**
   * What the running turn has deleted or moved that has not landed yet
   * (`linkChangesPendingInTurn`), null in the server process. Required, so that
   * no caller leaves the question out.
   */
  pendingInTurn: PendingLinkChanges | null;
}

/**
 * Store a doc tool's blob at `relativePath`, replacing a blob already there.
 * The result describes the bytes as stored.
 *
 * @throws FileOpError `CONFLICT` when the file at the path is still being moved
 *   or deleted in the running turn (its message alone, in the job child)
 */
export async function writeDocToolBlob(input: WriteDocToolBlobInput): Promise<StoredBlob> {
  if (isJobChild()) {
    const { callHost } = await import('@/lib/background-jobs/child/host-rpc-client');
    logger.debug('[DocToolBlobBridge] Routing a doc tool blob write to the parent', {
      context: LOG_CONTEXT,
      mountPointId: input.mountPointId,
      relativePath: input.relativePath,
      bytes: input.content.length,
      leaving: input.pendingInTurn?.leavingLinkIds.length ?? 0,
      arriving: input.pendingInTurn?.arrivingPaths.length ?? 0,
    });
    return callHost<StoredBlob>('writeDocToolBlob', input);
  }

  const stored = await writeStoreBlob({
    mountPointId: input.mountPointId,
    relativePath: input.relativePath,
    content: input.content,
    contentType: input.contentType,
    originalFileName: input.originalFileName,
    // Passed through as given: omitted keeps an overwritten file's caption.
    description: input.description,
    collision: 'overwrite',
    indexText: true,
    pendingInTurn: input.pendingInTurn,
  });

  logger.debug('[DocToolBlobBridge] Wrote a doc tool blob', {
    context: LOG_CONTEXT,
    mountPointId: stored.mountPointId,
    requestedPath: input.relativePath,
    relativePath: stored.relativePath,
    storedMimeType: stored.storedMimeType,
    sizeBytes: stored.sizeBytes,
    captionGiven: input.description !== undefined,
  });

  return stored;
}
