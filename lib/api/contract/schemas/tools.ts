/**
 * Query descriptions for the `/api/v1/tools` route, declared by the registry
 * (`../resources/tools.ts`). Data layer: imports only `zod`.
 */
import { z } from 'zod';

/** Describes what `GET /api/v1/tools` reads; the handler does not parse with it. */
export const listToolsQuery = z.object({
  chatId: z.string().optional(),
  includeSchemas: z.string().optional(),
});
