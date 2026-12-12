/**
 * Query descriptions for the `/api/v1/ui` routes, declared by the registry
 * (`../resources/ui.ts`). Data layer: imports only `zod`.
 */
import { z } from 'zod';

/** Describes what `GET /api/v1/ui/search` reads; the handler does not parse with it. */
export const globalSearchQuery = z.object({
  q: z.string().optional(),
  types: z.string().optional(),
  perType: z.string().optional(),
  offset: z.string().optional(),
});
