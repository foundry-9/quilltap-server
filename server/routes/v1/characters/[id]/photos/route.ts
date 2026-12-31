/**
 * Character photo gallery API v1 — Collection endpoint
 *
 * GET  /api/v1/characters/[id]/photos     List photos in the character's vault `photos/` folder
 * POST /api/v1/characters/[id]/photos     Upload a new photo (multipart/form-data: file, caption?, tags?),
 *                                          or save a stored file by link (JSON: { linkId, caption?, tags? })
 *
 * Phase 3 of the photo-albums work — Aurora's `EmbeddedPhotoGallery` reads
 * this endpoint instead of the legacy `/api/v1/images` + CHARACTER-tag
 * filter.
 *
 * Backed by `lib/photos/character-gallery-service.ts`.
 */

import { z } from 'zod';
import { createContextParamsHandler } from '@/lib/api/middleware';
import { photosListQuerySchema } from '@/lib/api/contract/schemas/characters';
import { logger } from '@/lib/logger';
import { successResponse, created, badRequest, notFound, serverError, serverFailure } from '@/lib/api/responses';
import { storeRefusalResponse } from '@/lib/api/stored-file-delete';
import type { CharacterPhotoSavedResponse } from '@/lib/api/contract/responses/characters';
import {
  saveToCharacterGallery,
  saveLinkToCharacterGallery,
  listCharacterGallery,
} from '@/lib/photos/character-gallery-service';
import { resolveStoredFile } from '@/lib/files/stored-file-ref';
import { linkIdField, refusedFileIdField } from '@/lib/schemas/stored-file-fields';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

export const GET = createContextParamsHandler<{ id: string }>(
  async (req: Request, { repos }, { id }) => {
    try {
      if (!id) return badRequest('Missing character id');

      const url = new URL(req.url);
      const parsed = photosListQuerySchema.safeParse({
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

      const result = await listCharacterGallery({
        characterId: id,
        limit: parsed.data.limit,
        offset: parsed.data.offset,
        repos,
      });

      return successResponse(result);
    } catch (error) {
      const message = getErrorMessage(error, 'Failed to list character gallery');
      if (message.startsWith('Character not found')) {
        return notFound('Character');
      }
      logger.error('[Characters/Photos v1] Error listing character gallery', { characterId: id }, toError(error));
      return serverFailure('Failed to list character gallery', error);
    }
  }
);

// A stored file is named by its link id; `fileId` is refused (refactor 4.17 Phase 5).
const saveByIdSchema = z.object({
  linkId: linkIdField(),
  ...refusedFileIdField,
  caption: z.string().nullable().optional(),
  tags: z.array(z.string()).optional(),
});

export const POST = createContextParamsHandler<{ id: string }>(
  async (req: Request, { repos }, { id }) => {
    try {
      if (!id) return badRequest('Missing character id');

      const contentType = req.headers.get('content-type') ?? '';

      if (contentType.includes('application/json')) {
        const body = await req.json();
        const parsed = saveByIdSchema.safeParse(body);
        if (!parsed.success) {
          return badRequest(parsed.error.issues.map(i => i.message).join('; '));
        }

        // The link that holds the picture is what is saved.
        const requestedId = parsed.data.linkId;
        const resolved = await resolveStoredFile(requestedId, repos);
        if (!resolved) {
          logger.debug('[Characters/Photos v1] Save refused: linkId names no stored file', { characterId: id, requestedId });
          return badRequest(`linkId must be a stored file's link id; ${requestedId} is not one`);
        }
        logger.debug('[Characters/Photos v1] Saving a stored file to the album', {
          characterId: id,
          requestedId,
          linkId: resolved.linkId,
          via: resolved.via,
        });
        const result = await saveLinkToCharacterGallery({
          characterId: id,
          sourceLinkId: resolved.linkId,
          caption: parsed.data.caption ?? null,
          tags: parsed.data.tags,
          repos,
        });

        return created<CharacterPhotoSavedResponse>(result);
      }

      const formData = await req.formData();
      const fileField = formData.get('file');
      if (!(fileField instanceof File)) {
        return badRequest('Missing "file" field in upload');
      }
      const caption = (formData.get('caption') as string | null) ?? null;
      const rawTags = formData.getAll('tags');
      const tags = rawTags
        .filter((t): t is string => typeof t === 'string' && t.length > 0);

      const buffer = Buffer.from(await fileField.arrayBuffer());
      const result = await saveToCharacterGallery({
        characterId: id,
        data: buffer,
        filename: fileField.name || 'upload',
        mimeType: fileField.type || 'application/octet-stream',
        caption,
        tags,
        repos,
      });

      return created<CharacterPhotoSavedResponse>(result);
    } catch (error) {
      // The vault is being converted, or has no room for the album; it says so.
      const refused = storeRefusalResponse(error, 'save photo', { characterId: id });
      if (refused) return refused;
      const message = publicErrorMessage(error, 'Failed to save photo');
      if (message.startsWith('Character not found')) {
        return notFound('Character');
      }
      if (
        message.includes('already in') ||
        message.includes('no linked database-backed vault') ||
        message.includes('Unsupported MIME type') ||
        message.includes('Uploaded image is empty') ||
        message.includes('not an image') ||
        message.includes('not found') ||
        message.includes('empty bytes')
      ) {
        return badRequest(message);
      }
      logger.error('[Characters/Photos v1] Error saving photo', { characterId: id }, toError(error));
      return serverError(publicErrorMessage(error, 'Failed to save photo'));
    }
  }
);
