/**
 * Request schemas for the `/api/v1/tags` routes. The routes parse with these
 * objects and the registry (`../resources/tags.ts`) declares them, so the two
 * never disagree. Data layer: imports only `zod` and `lib/schemas/**`.
 */
import { z } from 'zod';
import { TagVisualStyleSchema } from '@/lib/schemas/common.types';

export const createTagSchema = z.object({
  name: z.string().min(1, 'Tag name is required').max(50),
});

export const updateTagSchema = z.object({
  name: z.string().min(1).max(50).optional(),
  quickHide: z.boolean().optional(),
  visualStyle: TagVisualStyleSchema.nullable().optional(),
});

/** Describes what `GET /api/v1/tags` reads; the handler does not parse with it. */
export const listTagsQuery = z.object({
  search: z.string().optional(),
});
