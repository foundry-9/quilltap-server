/**
 * Request schemas for the `/api/v1/images` routes. The routes parse with these
 * objects and the registry (`../resources/images.ts`) declares them, so the two
 * never disagree. Data layer: imports only `zod`.
 */
import { z } from 'zod';

/** Describes what `GET /api/v1/images` reads; the handler does not parse with it. */
export const listImagesQuery = z.object({
  tagId: z.string().optional(),
});

// Post-photos-Phase-3: 'CHARACTER' tag is no longer accepted here. Character
// galleries are sourced from each character's vault `photos/` folder via
// /api/v1/characters/[id]/photos — tagging an image-v2 row with a character
// id no longer affects what the Aurora gallery surfaces.
export const addTagSchema = z.object({
  tagType: z.enum(['CHAT', 'THEME']),
  tagId: z.string(),
});

export const removeTagSchema = z.object({
  tagId: z.string(),
});
