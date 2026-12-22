/**
 * `injectGroups`: the one read of the group list (`GET /api/v1/groups`). The
 * port of `lib/hooks/use-groups.ts`.
 *
 * Keyed `groups.list()`, under the `groups` prefix every group write
 * invalidates, so the Aurora list, the container catalogue and the Save
 * Scenario dialog share one entry. Callers type the row and narrow with
 * `select`.
 */

import type { EntityRow } from '@/lib/query/entity-lists';
import { queryKeys } from '@/lib/query/keys';

import { injectFixedListQuery, type EntityListOptionsInput } from './entity-list';

const unwrapGroups = <G>(data: { groups?: G[] }) => data.groups;

export function injectGroups<G = EntityRow, R = G[]>(options?: EntityListOptionsInput<G, R>) {
  return injectFixedListQuery<{ groups?: G[] }, G, R>(
    { queryKey: queryKeys.groups.list(), url: '/api/v1/groups', unwrap: unwrapGroups },
    options,
  );
}
