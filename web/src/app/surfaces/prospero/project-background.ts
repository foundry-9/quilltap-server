import { computed, inject, type Signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { RealtimeService } from '../../data/realtime.service';

/** How often a project's background is asked for while the realtime socket is down. */
const PASSIVE_POLL_INTERVAL_MS = 30_000;

/**
 * The picture a project's own display mode gives it, or null: a project's half
 * of `useStoryBackground` (`hooks/useStoryBackground.ts`), which the page uses
 * without its watch for a new picture. A finished background publishes
 * `projects`, which reads this again; `watching` keeps a slow poll for when
 * the socket is down.
 */
export function injectProjectBackground(projectId: () => string, watching: () => boolean): Signal<string | null> {
  const realtime = inject(RealtimeService);
  const query = injectQuery(() => {
    const id = projectId();
    return {
      queryKey: queryKeys.projects.background(id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<{ backgroundUrl?: string | null }>(`/api/v1/projects/${id}?action=get-background`, { signal }),
      refetchInterval: realtime.refetchInterval(watching() ? PASSIVE_POLL_INTERVAL_MS : false),
      refetchOnReconnect: false,
    };
  });
  return computed(() => query.data()?.backgroundUrl || null);
}
