/**
 * Character photo gallery API v1 — Collection endpoint
 *
 * GET  /api/v1/characters/[id]/photos     List photos in the character's vault `photos/` folder
 * POST /api/v1/characters/[id]/photos     Upload a new photo (multipart/form-data: file, caption?, tags?)
 *
 * Phase 3 of the photo-albums work — Aurora's `EmbeddedPhotoGallery` reads
 * this endpoint instead of the legacy `/api/v1/images` + CHARACTER-tag
 * filter.
 *
 * Backed by `lib/photos/character-gallery-service.ts`.
 */

import { NextRequest } from 'next/server';
import { z } from 'zod';
import { createContextParamsHandler } from '@/lib/api/middleware';
import { photosListQuerySchema } from '@/lib/api/contract/schemas/characters';
import { logger } from '@/lib/logger';
import { successResponse, created, badRequest, notFound, serverError } from '@/lib/api/responses';
import {
  saveToCharacterGallery,
  saveFileToCharacterGallery,
  saveLinkToCharacterGallery,
  listCharacterGallery,
} from '@/lib/photos/character-gallery-service';
import { findUnstoredLegacyRow, resolveStoredFile } from '@/lib/files/stored-file-ref';

export const GET = createContextParamsHandler<{ id: string }>(
  async (req: NextRequest, { repos }, { id }) => {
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
      const message = error instanceof Error ? error.message : 'Failed to list character gallery';
      if (message.startsWith('Character not found')) {
        return notFound('Character');
      }
      logger.error('[Characters/Photos v1] Error listing character gallery', { characterId: id }, error instanceof Error ? error : undefined);
      return serverError(message);
    }
  }
);

const saveByIdSchema = z
  .object({
    fileId: z.string().min(1).optional(),
    linkId: z.string().min(1).optional(),
    caption: z.string().nullable().optional(),
    tags: z.array(z.string()).optional(),
  })
  .refine(
    v => (v.fileId ? 1 : 0) + (v.linkId ? 1 : 0) === 1,
    { message: 'Provide exactly one of fileId or linkId' }
  );

export const POST = createContextParamsHandler<{ id: string }>(
  async (req: NextRequest, { repos }, { id }) => {
    try {
      if (!id) return badRequest('Missing character id');

      const contentType = req.headers.get('content-type') ?? '';

      if (contentType.includes('application/json')) {
        const body = await req.json();
        const parsed = saveByIdSchema.safeParse(body);
        if (!parsed.success) {
          return badRequest(parsed.error.issues.map(i => i.message).join('; '));
        }

        // Either field may hold a link id or a `files.id`; both resolve to
        // the link that holds the picture, which is what is saved.
        const requestedId = (parsed.data.linkId ?? parsed.data.fileId)!;
        const resolved = await resolveStoredFile(requestedId, repos);
        if (!resolved) {
          // A legacy row no store holds is copied in from the row's bytes, as
          // before 4.17, until Phase 4's boot step files it into a store.
          if (await findUnstoredLegacyRow(requestedId, repos)) {
            logger.debug('[Characters/Photos v1] Saving an unstored legacy row to the album', {
              characterId: id,
              requestedId,
            });
            const fromRow = await saveFileToCharacterGallery({
              characterId: id,
              fileId: requestedId,
              caption: parsed.data.caption ?? null,
              tags: parsed.data.tags,
              repos,
            });
            return created(fromRow);
          }
          return badRequest(`Image not found: ${requestedId}`);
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

        return created(result);
      }

      const formData = await req.formData().catch(() => null);
      if (!formData) {
        return badRequest('Request body must be multipart/form-data or JSON with fileId');
      }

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

      return created(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to save photo';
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
      logger.error('[Characters/Photos v1] Error saving photo', { characterId: id }, error instanceof Error ? error : undefined);
      return serverError(message);
    }
  }
);
