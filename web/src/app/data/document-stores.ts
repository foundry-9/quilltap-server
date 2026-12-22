/**
 * `injectDocumentStores`: the one read of the document-store list
 * (`GET /api/v1/mount-points`). The port of `lib/hooks/use-document-stores.ts`.
 *
 * Keyed by `queryKeys.mountPoints.list()`, under the `mountPoints.lists`
 * prefix the `mountPoints` realtime topic invalidates, so a scan, embedding
 * pass or conversion finishing in the background refreshes the Scriptorium
 * and every store picker. Callers type the row and narrow with `select`.
 */

import type { DocumentStoresResponse, EntityRow } from '@/lib/query/entity-lists';
import { queryKeys } from '@/lib/query/keys';

import { injectFixedListQuery, type EntityListOptionsInput } from './entity-list';

export type { DocumentStoresResponse } from '@/lib/query/entity-lists';

const unwrapStores = <S>(data: DocumentStoresResponse<S>) => data.mountPoints;

export function injectDocumentStores<S = EntityRow, R = S[]>(options?: EntityListOptionsInput<S, R>) {
  return injectFixedListQuery<DocumentStoresResponse<S>, S, R>(
    { queryKey: queryKeys.mountPoints.list(), url: '/api/v1/mount-points', unwrap: unwrapStores },
    options,
  );
}
