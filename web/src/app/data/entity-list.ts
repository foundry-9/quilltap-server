import { injectQuery, type QueryKey } from '@tanstack/angular-query';

import type { EntityListOptions } from '@/lib/query/entity-lists';
import { apiFetch } from '@/lib/query/fetcher';

import { readReactive, type Reactive } from './reactive';

export type { EntityListOptions, EntityRow } from '@/lib/query/entity-lists';

/** A list read's options: the object, or a function that reads signals. */
export type EntityListOptionsInput<P, R> = Reactive<EntityListOptions<P, R> | undefined>;

export interface EnvelopeListSpec<E, P, R> {
  queryKey: QueryKey;
  url: string;
  /** A module-level function, so the query's `select` stays stable. */
  unwrap: (data: E) => P[] | undefined;
  options?: EntityListOptions<P, R>;
  /** The caller's gate already combined with any the binding adds (a missing id). */
  enabled?: boolean;
}

/**
 * The one shape of an entity list read, the port of `useEnvelopeListQuery`
 * (`lib/hooks/use-profiles.ts`): `GET url`, cached under `queryKey`, the
 * envelope unwrapped by `unwrap`, then the caller's `select`. Every list
 * function in `data/` is a binding of this; a new list endpoint is another
 * binding, never another `injectQuery` body.
 *
 * `spec` runs inside the query's options, so a signal it reads re-keys the
 * query. Call it in an injection context.
 */
export function injectEnvelopeListQuery<E, P, R>(spec: () => EnvelopeListSpec<E, P, R>) {
  // The query's `select`, rebuilt only when `unwrap` or the caller's `select`
  // changes, so TanStack memoises its result.
  let memo: { unwrap: unknown; select: unknown; fn: (data: E) => R } | undefined;
  const selectFor = (unwrap: (data: E) => P[] | undefined, select?: (rows: P[]) => R) => {
    if (!memo || memo.unwrap !== unwrap || memo.select !== select) {
      memo = {
        unwrap,
        select,
        fn: (data: E): R => {
          const rows = unwrap(data) ?? [];
          return select ? select(rows) : (rows as unknown as R);
        },
      };
    }
    return memo.fn;
  };

  return injectQuery(() => {
    const { queryKey, url, unwrap, options, enabled } = spec();
    return {
      queryKey,
      queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<E>(url, { signal }),
      select: selectFor(unwrap, options?.select),
      enabled: enabled ?? options?.enabled,
      staleTime: options?.staleTime,
      refetchOnMount: options?.refetchOnMount,
    };
  });
}

/** A binding with a fixed address: its key, URL and envelope never change. */
export function injectFixedListQuery<E, P, R>(
  fixed: Pick<EnvelopeListSpec<E, P, R>, 'queryKey' | 'url' | 'unwrap'>,
  options?: EntityListOptionsInput<P, R>,
) {
  return injectEnvelopeListQuery<E, P, R>(() => ({ ...fixed, options: readReactive(options) }));
}
