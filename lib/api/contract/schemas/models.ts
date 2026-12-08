/**
 * Request schemas for the `/api/v1/models` route. The route parses with these
 * objects and the registry (`../resources/models.ts`) declares them, so the
 * two never disagree; the `…Query` object says what the handler reads and
 * parses nothing. Data layer: imports only `zod`.
 */
import { z } from 'zod';

// A provider addressed directly: every POST on this route names one.
export const providerTargetSchema = z
  .object({
    provider: z.string().min(1, 'Provider is required'),
    apiKeyId: z.string().nullable().optional(),
    baseUrl: z.string().nullable().optional(),
  })
  .strict();

export const modelActionSchema = providerTargetSchema
  .extend({ model: z.string().trim().min(1, 'Model is required').max(500) })
  .strict();

/** Describes what `GET /api/v1/models` reads; the handler does not parse with it. */
export const listModelsQuery = z.object({
  provider: z.string().optional(),
});
