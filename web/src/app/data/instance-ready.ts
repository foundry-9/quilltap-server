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

import { computed, type Signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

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
