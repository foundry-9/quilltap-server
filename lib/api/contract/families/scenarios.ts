/**
 * Route shape for one scenario file (`…/scenarios/[scenarioPath]` at the
 * project, group and General tiers), built by
 * `lib/mount-index/scenario-item-route-factory.ts`. The writes answer the
 * refreshed scenario list, which `?includeArchived=true` widens.
 */
import { destructive, read, write } from '../define';
import { includeArchivedQuery } from '../schemas/item-families';

export type ScenarioItemRoute = ReturnType<typeof scenarioItemRoute>;

export function scenarioItemRoute() {
  return {
    GET: { default: read('Read one scenario file') },
    PUT: { default: write('Update a scenario\'s content and frontmatter', { query: includeArchivedQuery }) },
    POST: { actions: { rename: write('Rename a scenario file', { query: includeArchivedQuery }) } },
    DELETE: { default: destructive('Delete a scenario file', { query: includeArchivedQuery }) },
  } as const;
}
