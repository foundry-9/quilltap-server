/**
 * Request schemas for the `/api/v1/chat-files` routes. The routes parse with
 * these objects and the registry (`../resources/chat-files.ts`) declares them,
 * so the two never disagree. Data layer: imports only `zod`.
 */
import { z } from 'zod';

export const tagSchema = z.object({
  tagType: z.literal('CHARACTER'),
  tagId: z.string(),
});
