/**
 * Request schemas for the `/api/v1/photos` routes. The routes parse with these
 * objects and the registry (`../resources/photos.ts`) declares them, so the two
 * never disagree. Data layer: imports only `zod`.
 */
import { z } from 'zod';

export const saveSchema = z
  .object({
    fileId: z.string().min(1).optional(),
    // An album picture (doc_mount_file_links.id) has no FileEntry (#260).
    linkId: z.string().min(1).optional(),
    caption: z.string().nullable().optional(),
    tags: z.array(z.string()).optional(),
    chatId: z.string().nullable().optional(),
  })
  .refine(
    v => (v.fileId ? 1 : 0) + (v.linkId ? 1 : 0) === 1,
    { message: 'Provide exactly one of fileId or linkId' }
  );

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
