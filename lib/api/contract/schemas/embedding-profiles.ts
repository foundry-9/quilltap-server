/**
 * Request schemas for the `/api/v1/embedding-profiles` routes, declared by the
 * registry (`../resources/embedding-profiles.ts`). The routes parse bodies with
 * these; the queries only describe parameters that are read one by one, so
 * clients can learn the names. Data layer: imports only `zod`.
 */
import { z } from 'zod';

/** `?action=reindex`. Strict: a misspelled `scope` must not re-embed everything. */
export const reindexBodySchema = z.strictObject({
  /** Everything, or only the rows whose stored vector size differs. Omitted: everything. */
  scope: z.enum(['all', 'mismatched-dim']).optional(),
});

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
