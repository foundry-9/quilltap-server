/**
 * User Photo Gallery API v1 - Collection Endpoint
 *
 * GET  /api/v1/photos          List the user's gallery (with optional query/tags/pagination);
 *                              `album=<mountPointId>` lists one store's album instead
 * GET  /api/v1/photos?action=albums  Every album `/photos` can show (characters, projects, stores)
 * POST /api/v1/photos          Save an image (a stored file's or an album
 *                              picture's `linkId`) to the gallery
 *
 * Backed by `lib/photos/user-gallery-service.ts`. The gallery lives at
 * `<userUploadsMountPointId>/photos/` and dedupes by sha256, so saving the
 * same image twice is rejected with a clear error.
 */

import { z } from 'zod';
import { createContextHandler, withCollectionActionDispatch, type RequestContext } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { successResponse, created, badRequest, notFound, serverError, type ApiResponse } from '@/lib/api/responses';
import { listAllPhotoAlbumOptions } from '@/lib/photos/photo-album-options';
import {
  saveToUserGallery,
  listUserGallery,
} from '@/lib/photos/user-gallery-service';
import { API } from '@/lib/api/contract';
import { isDomainError } from '@/lib/domain-error';
import { storeRefusalResponse } from '@/lib/api/stored-file-delete';
import { saveSchema } from '@/lib/api/contract/schemas/photos';
import { toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

const listQuerySchema = z.object({
  album: z.string().min(1).optional(),
  q: z.string().optional(),
  tags: z.array(z.string()).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).optional(),
});

async function handleListGallery(req: Request, { user, repos }: RequestContext): Promise<ApiResponse> {
  try {
    const url = new URL(req.url);
    const rawTags = url.searchParams.getAll('tag');
    const parsed = listQuerySchema.safeParse({
      album: url.searchParams.get('album') ?? undefined,
      q: url.searchParams.get('q') ?? undefined,
      tags: rawTags.length > 0 ? rawTags : undefined,
      limit: url.searchParams.has('limit')
        ? Number(url.searchParams.get('limit'))
        : undefined,
      offset: url.searchParams.has('offset')
        ? Number(url.searchParams.get('offset'))
        : undefined,
    });
    if (!parsed.success) {
      return badRequest(parsed.error.issues.map(i => i.message).join('; '));
    }

    const result = await listUserGallery({
      mountPointId: parsed.data.album,
      query: parsed.data.q,
      tags: parsed.data.tags,
      limit: parsed.data.limit,
      offset: parsed.data.offset,
      userId: user.id,
      repos,
    });

    return successResponse(result);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Album not found')) {
      return notFound('Album');
    }
    // A search whose words could not be embedded says why: the middleware's 400.
    if (isDomainError(error)) throw error;
    logger.error('[Photos v1] Error listing user gallery', { userId: user.id }, toError(error));
    return serverError('Failed to list gallery');
  }
}

// GET ?action=albums — the albums the /photos selector offers
async function handleListAlbums(_req: Request, { repos }: RequestContext): Promise<ApiResponse> {
  const albums = await listAllPhotoAlbumOptions(repos);
  logger.debug('[Photos v1] Listed albums for the gallery selector', { count: albums.length });
  return successResponse({ albums });
}

export const GET = createContextHandler(
  withCollectionActionDispatch(API['/api/v1/photos'].GET, { albums: handleListAlbums }, handleListGallery)
);

export const POST = createContextHandler(async (req: Request, { user, repos }) => {
  try {
    const body = await req.json();
    const parsed = saveSchema.safeParse(body);
    if (!parsed.success) {
      return badRequest(parsed.error.issues.map(i => i.message).join('; '));
    }

    const result = await saveToUserGallery({
      linkId: parsed.data.linkId,
      caption: parsed.data.caption ?? null,
      tags: parsed.data.tags,
      chatId: parsed.data.chatId ?? null,
      userId: user.id,
      repos,
    });

    return created(result);
  } catch (error) {
    const refused = storeRefusalResponse(error, 'save to gallery', { userId: user.id });
    if (refused) return refused;
    const message = publicErrorMessage(error, 'Failed to save image');
    // Save guard collisions, "not owned", "not an image" etc. surface as
    // user-correctable 400s so the UI can show a friendly inline error.
    if (
      message.includes('already saved') ||
      message.includes('not an image') ||
      message.includes('not owned') ||
      message.includes('Image not found') ||
      message.includes('Quilltap Uploads mount has not been provisioned')
    ) {
      return badRequest(message);
    }
    logger.error('[Photos v1] Error saving to gallery', { userId: user.id }, toError(error));
    return serverError(publicErrorMessage(error, 'Failed to save image'));
  }
});
