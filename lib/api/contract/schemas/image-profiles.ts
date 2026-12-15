/**
 * Query descriptions for the `/api/v1/image-profiles` routes. The routes read
 * their parameters one by one and do not parse with these; the registry
 * (`../resources/image-profiles.ts`) declares them so clients can learn the
 * names. Data layer: imports only `zod`.
 */
import { z } from 'zod';

/** Describes what `GET /api/v1/image-profiles` reads; the handler does not parse with it. */
export const listImageProfilesQuery = z.object({
  sortByCharacter: z.string().optional(),
});

/** Describes what `GET /api/v1/image-profiles?action=list-models` reads; the handler does not parse with it. */
export const listImageModelsQuery = z.object({
  provider: z.string().optional(),
  apiKeyId: z.string().optional(),
});

/** Describes what `GET /api/v1/image-profiles?action=options-schema` reads; the handler does not parse with it. */
export const imageOptionsSchemaQuery = z.object({
  provider: z.string().optional(),
  model: z.string().optional(),
});

/** Describes what `GET /api/v1/image-profiles?action=generate-progress` reads; the handler does not parse with it. */
export const imageGenerateProgressQuery = z.object({
  id: z.string().optional(),
});
