/**
 * Query schemas for the `/api/v1/help-docs` routes, declared by the registry
 * (`../resources/help-docs.ts`). Data layer: imports only `zod`.
 */
import { z } from 'zod';

/** Describes what `GET /api/v1/help-docs?action=search` reads; the handler does not parse with it. */
export const searchHelpDocsQuery = z.object({
  q: z.string().optional(),
});
