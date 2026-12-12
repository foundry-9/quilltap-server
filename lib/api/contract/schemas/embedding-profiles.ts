/**
 * Query descriptions for the `/api/v1/embedding-profiles` routes. The routes
 * read their parameters one by one and do not parse with these; the registry
 * (`../resources/embedding-profiles.ts`) declares them so clients can learn
 * the names. Data layer: imports only `zod`.
 */
import { z } from 'zod';

/** Describes what `GET /api/v1/embedding-profiles?action=list-models` reads; the handler does not parse with it. */
export const listEmbeddingModelsQuery = z.object({
  provider: z.string().optional(),
});

/** Describes what `GET /api/v1/embedding-profiles?action=fetch-models` reads; the handler does not parse with it. */
export const fetchEmbeddingModelsQuery = z.object({
  provider: z.string().optional(),
  baseUrl: z.string().optional(),
  apiKeyId: z.string().optional(),
});
