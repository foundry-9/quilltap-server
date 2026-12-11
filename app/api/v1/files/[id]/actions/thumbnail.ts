import { NextRequest, NextResponse } from 'next/server';
import type { RequestContext } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { badRequest, notFound, serverError } from '@/lib/api/responses';
import {
  DEFAULT_THUMBNAIL_SIZE,
  MAX_THUMBNAIL_SIZE,
  canGenerateThumbnail,
  generateThumbnail,
} from '@/lib/files/thumbnail-utils';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { mimeForExtension } from '@/lib/mount-index/path-utils';
import { readStoredFileBytes, resolveStoredFile } from '@/lib/files/stored-file-ref';
import {
  REVALIDATE_CACHE_CONTROL,
  ifNoneMatchHits,
  notModifiedResponse,
  storedBytesETag,
} from '@/lib/api/serve-stored-bytes';
import { toError } from '@/lib/error-utils';

/**
 * Serve a cached or freshly generated WebP thumbnail.
 *
 * A thumbnail follows its file's bytes, which can change under one id
 * (an overwrite upload, an edit on disk), so it is never cached as immutable:
 * the `ETag` is the file's sha256 and size plus the thumbnail edge, and a
 * matching `If-None-Match` is answered 304 without generating anything.
 */
export async function handleGetThumbnail(
  request: NextRequest,
  ctx: RequestContext,
  fileId: string
): Promise<NextResponse> {
  try {
    const sizeParam = request.nextUrl.searchParams.get('size');
    let size = DEFAULT_THUMBNAIL_SIZE;

    if (sizeParam) {
      const parsedSize = parseInt(sizeParam, 10);
      if (isNaN(parsedSize) || parsedSize < 1) {
        return badRequest('Invalid size parameter');
      }
      size = Math.min(parsedSize, MAX_THUMBNAIL_SIZE);
    }

    // The stored file the id names (a link id, or a `files.id` through its
    // link), else a `files` row whose bytes are outside every store. The
    // thumbnail is cached under the id requested.
    const resolved = await resolveStoredFile(fileId, ctx.repos, { fromText: true });
    let source: { mimeType: string; sha256: string | null; size: number; read(): Promise<Buffer> };
    if (resolved) {
      const { link } = resolved;
      source = {
        mimeType: link.originalMimeType || mimeForExtension(link.fileName),
        sha256: link.sha256,
        size: link.fileSizeBytes,
        read: async () => {
          const bytes = await readStoredFileBytes(link);
          if (!bytes) throw new Error(`Stored file ${link.id} has no readable bytes`);
          return bytes.bytes;
        },
      };
    } else {
      // By its own id, or the link it records when that link is gone.
      const fileEntry = await ctx.repos.files.findByIdOrMountLinkId(fileId);
      if (!fileEntry) {
        return notFound('File');
      }
      source = {
        mimeType: fileEntry.mimeType,
        sha256: fileEntry.sha256,
        size: fileEntry.size,
        read: () => fileStorageManager.downloadFile(fileEntry),
      };
    }

    if (!canGenerateThumbnail(source.mimeType)) {
      return badRequest('File is not a resizable image');
    }

    const etag = storedBytesETag(source.sha256, source.size, `t${size}`);
    if (ifNoneMatchHits(request, etag)) {
      logger.debug('[Files v1] Thumbnail unchanged since the client cached it', { fileId, size, etag });
      return notModifiedResponse(etag!);
    }

    const { buffer } = await generateThumbnail({ id: fileId, read: source.read }, size);

    logger.debug('[Files v1] Serving thumbnail', { fileId, size, etag });
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        'Content-Type': 'image/webp',
        'Content-Length': buffer.length.toString(),
        'Cache-Control': REVALIDATE_CACHE_CONTROL,
        ...(etag ? { ETag: etag } : {}),
      },
    });
  } catch (error) {
    logger.error('[Files v1] Error generating thumbnail', { fileId }, toError(error));
    return serverError('Failed to generate thumbnail');
  }
}