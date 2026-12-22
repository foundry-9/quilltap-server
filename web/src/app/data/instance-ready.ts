/**
 * Is the instance ready for API calls? The app's one answer, the port of
 * `lib/hooks/use-instance-ready.ts`.
 *
 * Every `/api/v1/` route with a request context answers 503 while first-run
 * setup is needed and 423 while the database key waits for its passphrase. A
 * query mounted at the app root passes `enabled: ready()` so the set-up and
 * unlock screens log no refusals (#649).
 *
 * The answer comes from `GET /api/v1/system/unlock`, read only through
 * `injectUnlockState` (`queryKeys.system.unlock`); "ready" is only
 * `isInstanceReadyState` (`lib/query/instance-ready.ts`).
 */

import { computed, inject, type Signal } from '@angular/core';
import { injectQuery, QueryClient } from '@tanstack/angular-query';

import type { UnlockStateResponse } from '@/lib/api/contract/responses/system';
import { apiFetch } from '@/lib/query/fetcher';
import {
  UNLOCK_STATE_URL,
  isInstanceReadyState,
  pollUntilInstanceReady,
  type UnlockStateQueryOptions,
} from '@/lib/query/instance-ready';
import { queryKeys } from '@/lib/query/keys';

import { readReactive, type Reactive } from './reactive';

export { INSTANCE_READY_POLL_MS, isInstanceReadyState } from '@/lib/query/instance-ready';
export type { UnlockStateQueryOptions } from '@/lib/query/instance-ready';

/** The one read of `GET /api/v1/system/unlock`. */
export function injectUnlockState(options?: Reactive<UnlockStateQueryOptions | undefined>) {
  return injectQuery(() => {
    const current = readReactive(options);
    return {
      queryKey: queryKeys.system.unlock,
      queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<UnlockStateResponse>(UNLOCK_STATE_URL, { signal }),
      enabled: current?.enabled,
      refetchInterval: current?.refetchInterval,
    };
  });
}

const POLL_UNTIL_READY: UnlockStateQueryOptions = { refetchInterval: pollUntilInstanceReady };

/**
 * True once `GET /api/v1/system/unlock` reports the instance ready. Read it as
 * `enabled` in a query that would otherwise be answered 503 or 423. Polls
 * until ready, then stops: set-up or unlock can finish without a reload.
 */
export function injectInstanceReady(): Signal<boolean> {
  const unlock = injectUnlockState(POLL_UNTIL_READY);
  return computed(() => isInstanceReadyState(unlock.data()?.state));
}

/**
 * One fresh read of `GET /api/v1/system/unlock`, for a screen that asks once
 * and decides where to go (the set-up page, the unlock page, the key gate):
 * the port of the bare `fetch` each of React's makes. It is never answered
 * from the cache and never retried by the cache (the caller owns the retry),
 * and what it learns is written to `queryKeys.system.unlock`, so
 * `injectInstanceReady` hears it too. A refusal throws `ApiFetchError`.
 *
 * Call it in an injection context; the function it returns may be called
 * anywhere.
 */
export function injectUnlockStateReader(): () => Promise<UnlockStateResponse> {
  const queryClient = inject(QueryClient);
  return () =>
    queryClient.fetchQuery({
      queryKey: queryKeys.system.unlock,
      queryFn: ({ signal }) => apiFetch<UnlockStateResponse>(UNLOCK_STATE_URL, { signal, cache: 'no-store' }),
      staleTime: 0,
      retry: false,
    });
}
