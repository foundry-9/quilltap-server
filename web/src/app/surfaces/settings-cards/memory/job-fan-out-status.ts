import { inject } from '@angular/core';
import { injectQuery, type QueryKey } from '@tanstack/angular-query';

import { apiFetch } from '@/lib/query/fetcher';

import { RealtimeService } from '../../../data/realtime.service';

/**
 * The status of a fan-out of background jobs: a regeneration, an embedding
 * backfill, a re-mirroring. Every enqueue, claim and completion moves the
 * `jobs` realtime topic, so it is read again the moment something changes; the
 * timer stands in only while the socket is down. The port of
 * `useJobFanOutStatus` (`components/tools/hooks/`). Call it in an injection
 * context.
 *
 * With `inFlightOf`, both happen only while it is above zero: an idle card has
 * no reason to read again for every unrelated job.
 */
export function injectJobFanOutStatus<T>(options: {
  queryKey: QueryKey;
  url: string;
  pollMs: number;
  inFlightOf?: (status: T) => number;
}) {
  const { queryKey, url, pollMs, inFlightOf } = options;
  const realtime = inject(RealtimeService);
  const busy = (status: T | undefined) => !inFlightOf || (status !== undefined && inFlightOf(status) > 0);

  const query = injectQuery(() => {
    const fallback = realtime.refetchInterval(pollMs);
    // eslint-disable-next-line @tanstack/query/exhaustive-deps -- url is left out of the key: the caller's key names the status, and url is its one fixed address
    return {
      queryKey,
      queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<T>(url, { signal }),
      refetchInterval: (current: { state: { data: unknown } }) =>
        busy(current.state.data as T | undefined) ? fallback : (false as const),
    };
  });
  realtime.onTopic('jobs', () => {
    if (busy(query.data() as T | undefined)) void query.refetch();
  });
  return query;
}
