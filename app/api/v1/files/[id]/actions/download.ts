import { NextRequest, NextResponse } from 'next/server';
import type { RequestContext } from '@/lib/api/middleware';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { FileContentMissingError } from '@/lib/file-storage/errors';
import { logger } from '@/lib/logger';
import { notFound, serverError } from '@/lib/api/responses';
import { dispositionFor } from '@/lib/api/content-disposition';
import { readStoredFileBytes, resolveStoredFile } from '@/lib/files/stored-file-ref';
import {
  REVALIDATE_CACHE_CONTROL,
  ifNoneMatchHits,
  notModifiedResponse,
  serveStoredBytes,
  storedBytesETag,
} from '@/lib/api/serve-stored-bytes';
import { toError } from '@/lib/error-utils';

/**
 * Serve a stored file's bytes.
 *
 * The id resolves through `resolveStoredFile` (from text: it may come from a
 * URL in message prose): a link id, or a `files.id` through the link that
 * holds its row's bytes. An id that names no link may still be a `files` row
 * whose bytes are outside every store (an archive bundle, a disk-keyed row),
 * which is served from the row's storage key as it always was.
 *
 * `?download=1` switches the Content-Disposition from `inline` to
 * `attachment`, so the browser saves rather than renders and the Electron
 * shell streams through its `will-download` handler instead of the renderer
 * buffering a 4K image into a Blob. Headers come from `serveStoredBytes`:
 * only passive types are ever inline.
 *
 * The bytes under one fileId can change (an overwrite upload reuses the id;
 * an edit on disk keeps the storage key), so the response is never cached as
 * immutable: it carries an `ETag` of the row's sha256 and size, the browser
 * revalidates each use, and a matching `If-None-Match` is answered 304
 * without reading the bytes.
 */
export async function handleDownloadFile(
  ctx: RequestContext,
  fileId: string,
  request?: NextRequest
): Promise<NextResponse> {
  const disposition = dispositionFor(request);
  try {
    const resolved = await resolveStoredFile(fileId, ctx.repos, { fromText: true });
    if (resolved) {
      const { link } = resolved;
      const linkEtag = storedBytesETag(link.sha256, link.fileSizeBytes);
      if (ifNoneMatchHits(request, linkEtag)) {
        logger.debug('[Files v1] Stored file bytes unchanged since the client cached them', { fileId, linkId: link.id, etag: linkEtag });
        return notModifiedResponse(linkEtag!);
      }
      const bytes = await readStoredFileBytes(link);
      if (!bytes) {
        return notFound('File content');
      }
      logger.debug('[Files v1] Serving stored file bytes', {
        fileId,
        linkId: link.id,
        via: resolved.via,
        mimeType: bytes.mimeType,
        disposition,
        etag: linkEtag,
      });
      return serveStoredBytes(new Uint8Array(bytes.bytes), {
        mimeType: bytes.mimeType,
        // The stored leaf: images are transcoded to WebP on the way in, so an
        // original name's extension can mismatch the bytes served.
        filename: link.fileName,
        requested: disposition,
        cacheControl: REVALIDATE_CACHE_CONTROL,
        extra: linkEtag ? { ETag: linkEtag } : undefined,
      });
    }

    // Bytes outside every store: an archive bundle, or a row whose key is a
    // path under `files/`.
    // By its own id, or the link it records when that link is gone.
    const fileEntry = await ctx.repos.files.findByIdOrMountLinkId(fileId);
    if (!fileEntry) {
      return notFound('File');
    }

    if (!fileEntry.storageKey) {
      logger.error('[Files v1] File has no storage key', { fileId });
      return serverError('File not available - storage key missing');
    }

    const etag = storedBytesETag(fileEntry.sha256, fileEntry.size);
    if (ifNoneMatchHits(request, etag)) {
      logger.debug('[Files v1] File bytes unchanged since the client cached them', { fileId, etag });
      return notModifiedResponse(etag!);
    }

    const buffer = await fileStorageManager.downloadFile(fileEntry);

    logger.debug('[Files v1] Serving file bytes', { fileId, mimeType: fileEntry.mimeType, disposition, etag });
    return serveStoredBytes(new Uint8Array(buffer), {
      mimeType: fileEntry.mimeType,
      filename: fileEntry.originalFilename,
      requested: disposition,
      cacheControl: REVALIDATE_CACHE_CONTROL,
      extra: etag ? { ETag: etag } : undefined,
    });
  } catch (error) {
    // The row outlived its bytes (a dangling avatar, a deleted mount point).
    // That is permanent and the client's job to fall back from, so answer 404
    // rather than 500 — a server error invites a retry that can never work.
    if (error instanceof FileContentMissingError) {
      logger.warn('[Files v1] File row has no stored content', {
        fileId,
        storageKey: error.storageKey,
      });
      return notFound('File content');
    }
    logger.error('[Files v1] Error serving file', { fileId }, toError(error));
    return serverError('Failed to serve file');
  }
}
