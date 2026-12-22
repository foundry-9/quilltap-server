/**
 * `injectPlugins`: the one read of the plugin registry (`GET /api/v1/plugins`).
 * The port of `lib/hooks/use-plugins.ts`.
 *
 * The response carries the plugin rows, the registry's stats and its load
 * errors, so the function keeps the envelope and callers narrow with `select`.
 * Keyed by `queryKeys.plugins.list()`, under `queryKeys.plugins.all`, which a
 * plugin write sweeps.
 */

import { injectQuery } from '@tanstack/angular-query';

import type { PluginsResponse } from '@/lib/query/entity-lists';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { readReactive, type Reactive } from './reactive';

export { pluginLoadErrors, pluginProblemCount } from '@/lib/query/entity-lists';
export type { PluginStats, PluginsResponse } from '@/lib/query/entity-lists';

export interface PluginsQueryOptions<P, R> {
  select?: (data: PluginsResponse<P>) => R;
  enabled?: boolean;
}

export function injectPlugins<P = { name: string }, R = PluginsResponse<P>>(
  options?: Reactive<PluginsQueryOptions<P, R> | undefined>,
) {
  return injectQuery(() => {
    const current = readReactive(options);
    return {
      queryKey: queryKeys.plugins.list(),
      queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<PluginsResponse<P>>('/api/v1/plugins', { signal }),
      select: current?.select,
      enabled: current?.enabled,
    };
  });
}
