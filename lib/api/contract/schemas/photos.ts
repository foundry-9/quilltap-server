/**
 * Request schemas for the `/api/v1/photos` routes. The routes parse with these
 * objects and the registry (`../resources/photos.ts`) declares them, so the two
 * never disagree. Data layer: imports only `zod`.
 */
import { z } from 'zod';
import { linkIdField, refusedFileIdField } from '@/lib/schemas/stored-file-fields';

/** A stored file is named by its link id (#260); `fileId` is refused (refactor 4.17 Phase 5). */
export const saveSchema = z.object({
  linkId: linkIdField(),
  ...refusedFileIdField,
  caption: z.string().nullable().optional(),
  tags: z.array(z.string()).optional(),
  chatId: z.string().nullable().optional(),
});

/**
 * Describes what `GET /api/v1/photos` reads (`tag` may repeat); the handler
 * does not parse with it. It parses a reshaped object with the route's own
 * `listQuerySchema` (numbers, and `tag` gathered as `tags`).
 */
export const listGalleryQuery = z.object({
  album: z.string().optional(),
  q: z.string().optional(),
  tag: z.string().optional(),
  limit: z.string().optional(),
  offset: z.string().optional(),
});
