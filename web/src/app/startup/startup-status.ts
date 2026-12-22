import { computed, signal, effect, type Signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';
import type { Query } from '@tanstack/query-core';

import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import {
  STARTUP_STATUS_URL,
  gateInterval,
  startupIsSettling,
  type StartupStatus,
} from '@/lib/ui/startup/startup-status';

/**
 * The one read of the start-up status (`GET /api/v1/system/startup-status`,
 * `queryKeys.system.startupStatus`): the gate and the screen are two observers
 * of it, so they share each poll. Each says how often it wants one; a failed
 * poll is not retried early, because the next tick is the retry. The port of
 * `useStartupStatusQuery` (`components/loading/StartupProgress.tsx`).
 */
export function injectStartupStatus(
  refetchInterval: number | false | ((query: Query<StartupStatus>) => number | false),
) {
  return injectQuery(() => ({
    queryKey: queryKeys.system.startupStatus,
    queryFn: ({ signal: abort }: { signal: AbortSignal }) =>
      apiFetch<StartupStatus>(STARTUP_STATUS_URL, { signal: abort, cache: 'no-store' }),
    refetchInterval,
    // Start-up goes on whether or not the window is in front.
    refetchIntervalInBackground: true,
    retry: false,
  }));
}

/** What the gate knows of the server's start-up. */
export interface StartupGateState {
  /** The server's coarse start-up phase, or null before the first poll answers. */
  phase: Signal<string | null>;
  /**
   * Whether the background work that follows start-up (the vault backfill, the
   * mount scan) has settled. The server reaches `complete` and starts serving
   * before it has, and a page drawn in that window reads empty data.
   */
  settled: Signal<boolean>;
  /** True once any poll saw the gate hold: unsettled and not failed. Sticky. */
  everSettling: Signal<boolean>;
}

/**
 * The gate's reading of the start-up status: the port of `useStartupPhase`.
 * It polls through the `complete` phase and stops only once the background
 * work has settled, or start-up has failed.
 */
export function injectStartupPhase(): StartupGateState {
  const status = injectStartupStatus(gateInterval);
  const seenSettling = signal(false);
  const settling = computed(() => startupIsSettling(status.data()));
  effect(() => {
    if (settling()) seenSettling.set(true);
  });

  return {
    phase: computed(() => status.data()?.phase ?? null),
    settled: computed(() => status.data()?.backgroundSettled === true),
    everSettling: computed(() => seenSettling() || settling()),
  };
}
