import path from 'node:path';
import { requestUrl } from '@/lib/api/request-url';
import type { RequestContext } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { badRequest, notFound, serverError, type ApiResponse } from '@/lib/api/responses';
import {
  DEFAULT_THUMBNAIL_SIZE,
  MAX_THUMBNAIL_SIZE,
  canGenerateThumbnail,
  generateThumbnail,
} from '@/lib/files/thumbnail-utils';
import { mimeForExtension } from '@/lib/mount-index/path-utils';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { assertLinkMayBeViewed } from '@/lib/mount-index/read-file';
import { fileOpFailure } from '@/lib/api/file-op-failure';
import { readStoredFileBytes, resolveStoredFile } from '@/lib/files/stored-file-ref';
import {
  ifNoneMatchHits,
  notModifiedResponse,
  serveStoredBytes,
  storedBytesETag,
} from '@/lib/api/serve-stored-bytes';
import { toError } from '@/lib/error-utils';

/**
 * The `ETag` qualifier for one thumbnail edge. The `v2` retires the tags sent
 * before 5.0.1: a file overwritten in place could have its old picture sent
 * under the new content's tag (#902), and a browser holding that pair would
 * otherwise be answered 304 and keep the old picture.
 */
const thumbnailETagQualifier = (size: number) => `t${size}v2`;

/**
 * Serve a cached or freshly generated WebP thumbnail.
 *
 * A thumbnail follows its file's bytes, which can change under one id
 * (an overwrite upload, an edit on disk), so it is never cached as immutable:
 * the `ETag` is the file's sha256 and size plus the thumbnail edge, and a
 * matching `If-None-Match` is answered 304 without generating anything.
 */
export async function handleGetThumbnail(
  request: Request,
  ctx: RequestContext,
  fileId: string
): Promise<ApiResponse> {
  try {
    const sizeParam = requestUrl(request).searchParams.get('size');
    let size = DEFAULT_THUMBNAIL_SIZE;

    if (sizeParam) {
      const parsedSize = parseInt(sizeParam, 10);
      if (isNaN(parsedSize) || parsedSize < 1) {
        return badRequest('Invalid size parameter');
      }
      size = Math.min(parsedSize, MAX_THUMBNAIL_SIZE);
    }

    // The stored file the id names (a link id, or an old `files.id` through
    // its alias). Nothing else has a thumbnail: an archive bundle is not an
    // image. The thumbnail is cached under the link's id and its content's
    // hash, both of which the daily sweep (`sweep-orphaned-thumbnails.ts`)
    // judges by (refactor 4.17 Phase 11).
    const resolved = await resolveStoredFile(fileId, ctx.repos, { fromText: true });
    if (!resolved) {
      logger.debug('[Files v1] Thumbnail names no stored file', { fileId });
      return notFound('File');
    }
    const { link } = resolved;
    // Before a kept thumbnail, and before "not modified".
    await assertLinkMayBeViewed(link);
    const source = {
      mimeType: link.originalMimeType || mimeForExtension(link.fileName),
      sha256: link.sha256,
      size: link.fileSizeBytes,
      read: async () => {
        const bytes = await readStoredFileBytes(link, { ownView: true });
        if (!bytes) throw new Error(`Stored file ${link.id} has no readable bytes`);
        return bytes.bytes;
      },
    };

    if (!canGenerateThumbnail(source.mimeType)) {
      return badRequest('File is not a resizable image');
    }

    const etag = storedBytesETag(source.sha256, source.size, thumbnailETagQualifier(size));
    if (ifNoneMatchHits(request, etag)) {
      logger.debug('[Files v1] Thumbnail unchanged since the client cached it', { fileId, size, etag });
      return notModifiedResponse(etag!, { mimeType: 'image/webp' });
    }

    const { buffer } = await generateThumbnail({ id: link.id, sha256: source.sha256, read: source.read }, size);

    logger.debug('[Files v1] Serving thumbnail', { fileId, size, etag });
    return serveStoredBytes(request, new Uint8Array(buffer), {
      mimeType: 'image/webp',
      filename: `${path.parse(link.fileName).name}.webp`,
      validator: etag,
    });
  } catch (error) {
    if (error instanceof FileOpError) return fileOpFailure(error, 'make a thumbnail', { fileId });
    logger.error('[Files v1] Error generating thumbnail', { fileId }, toError(error));
    return serverError('Failed to generate thumbnail');
  }
}