/**
 * Query schemas for the `/api/v1/scenarios` routes, declared by the registry
 * (`../resources/scenarios.ts`). Data layer: imports only `zod`.
 */
import { z } from 'zod';

/** Describes what `GET /api/v1/scenarios` and `?action=everywhere` read; the handlers do not parse with it. */
export const listScenariosQuery = z.object({
  includeArchived: z.string().optional(),
});

/** Describes what `GET /api/v1/scenarios?action=read` reads; the handler does not parse with it. */
export const readScenarioQuery = z.object({
  mountPointId: z.string().optional(),
  path: z.string().optional(),
});
