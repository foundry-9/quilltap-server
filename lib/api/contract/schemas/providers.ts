/**
 * Request schemas for the `/api/v1/providers` route. The route parses its
 * query with this object and the registry (`../resources/providers.ts`)
 * declares it, so the two never disagree. Data layer.
 */
import { z } from 'zod';
import { ProviderKindSchema } from '@/lib/schemas/provider-kind';

/** What `GET /api/v1/providers` reads: an optional capability filter. */
export const listProvidersQuery = z.object({
  capability: ProviderKindSchema.optional(),
});
