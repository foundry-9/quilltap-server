/**
 * `injectTags`: the one read of the tag list (`GET /api/v1/tags`). The port of
 * `lib/hooks/use-tags.ts`.
 *
 * The tag badges' styles, the quick-hide menu, the tag editor's suggestions
 * and the Tags settings card all read this one cache entry, so a write that
 * patches or invalidates `queryKeys.tags.list()` reaches every one of them.
 * The cache holds the envelope (`{ tags }`), which the settings card patches
 * in place, and callers narrow with `select`.
 */

import type { EntityRow, TagsResponse } from '@/lib/query/entity-lists';
import { queryKeys } from '@/lib/query/keys';

import { injectFixedListQuery, type EntityListOptionsInput } from './entity-list';

export type { TagsResponse } from '@/lib/query/entity-lists';

const unwrapTags = <T>(data: TagsResponse<T>) => data.tags;

export function injectTags<T = EntityRow, R = T[]>(options?: EntityListOptionsInput<T, R>) {
  return injectFixedListQuery<TagsResponse<T>, T, R>(
    { queryKey: queryKeys.tags.list(), url: '/api/v1/tags', unwrap: unwrapTags },
    options,
  );
}
