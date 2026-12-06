/**
 * Files API v1 - File Proxy Route
 *
 * Serves files stored in the local filesystem backend through the API with proper authentication.
 * GET /api/v1/files/proxy/:key - Download a file by storage key
 * GET /api/v1/files/proxy/:key?download=1 - …as an attachment rather than inline
 *
 * This route provides access to files managed by the centralized file storage system.
 * It verifies user authentication and ownership before serving the file.
 */

import { NextRequest, NextResponse } from 'next/server';
import { createContextParamsHandler, type RequestContext } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { notFound, forbidden, serverError } from '@/lib/api/responses';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { FileContentMissingError } from '@/lib/file-storage/errors';
import { dispositionFor } from '@/lib/api/content-disposition';
import {
  REVALIDATE_CACHE_CONTROL,
  ifNoneMatchHits,
  notModifiedResponse,
  serveStoredBytes,
  storedBytesETag,
} from '@/lib/api/serve-stored-bytes';

/**
 * GET /api/v1/files/proxy/[...key]
 * Serve a file from local filesystem backend by storage key
 */
async function handleGet(
  request: NextRequest,
  ctx: RequestContext,
  { key: keyArray }: { key: string[] }
): Promise<NextResponse> {
  const { user, repos } = ctx;

  try {
    // Extract storage key from params
    if (!keyArray || keyArray.length === 0) {
      return notFound('File');
    }

    const encodedKey = keyArray.join('/');
    const storageKey = decodeURIComponent(encodedKey);

    // Find the file in the database by storageKey
    const fileEntry = await repos.files.findByStorageKey(storageKey);
    if (!fileEntry) {
      return notFound('File');
    }

    // The bytes under one storage key can change (an edit on disk, an
    // overwrite upload), so the client revalidates by ETag every use.
    const etag = storedBytesETag(fileEntry.sha256, fileEntry.size);
    if (ifNoneMatchHits(request, etag)) {
      logger.debug('[Files v1] Proxy: file bytes unchanged since the client cached them', {
        fileId: fileEntry.id,
        etag,
      });
      return notModifiedResponse(etag!);
    }

    // Download the file content using the file storage manager
    let buffer: Buffer;
    try {
      buffer = await fileStorageManager.downloadFile(fileEntry);
    } catch (downloadError) {
      // Same rule as the by-id download: an absent object is 404, not 500.
      if (downloadError instanceof FileContentMissingError) {
        logger.warn('[Files v1] Proxy: file row has no stored content', {
          fileId: fileEntry.id,
          storageKey,
        });
        return notFound('File content');
      }
      logger.error('[Files v1] Proxy: Failed to download file from storage', {
        fileId: fileEntry.id,
        storageKey,
        error: downloadError instanceof Error ? downloadError.message : 'Unknown error',
      });
      return serverError('Failed to download file');
    }

    // `?download=1` saves rather than renders; only passive types are ever
    // inline (lib/api/serve-stored-bytes).
    logger.debug('[Files v1] Proxy: serving file bytes', { fileId: fileEntry.id, mimeType: fileEntry.mimeType, etag });
    return serveStoredBytes(new Uint8Array(buffer), {
      mimeType: fileEntry.mimeType,
      filename: fileEntry.originalFilename,
      requested: dispositionFor(request),
      cacheControl: REVALIDATE_CACHE_CONTROL,
      extra: etag ? { ETag: etag } : undefined,
    });
  } catch (error) {
    logger.error('[Files v1] Proxy: Error serving file', {}, error instanceof Error ? error : undefined);
    return serverError('Failed to serve file');
  }
}

export const GET = createContextParamsHandler<{ key: string[] }>(handleGet);
