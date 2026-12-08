/**
 * Query descriptions for the `/api/v1/search-replace` route, declared by the
 * registry (`../resources/search-replace.ts`). Its body schemas stay in the
 * route: they are built from `lib/search-replace/` constants, a layer above
 * this one. Data layer: imports only `zod`.
 */
import { z } from 'zod';

/** Describes what `GET /api/v1/search-replace?action=global-progress` reads; the handler does not parse with it. */
export const globalProgressQuery = z.object({
  id: z.string().optional(),
});
