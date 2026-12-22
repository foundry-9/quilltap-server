'use client'

/**
 * Is the instance ready for API calls? — the client's one answer.
 *
 * Every `/api/v1/` route with a request context passes the readiness gate,
 * which answers **503** while first-run setup is needed and **423** while the
 * database key waits for its passphrase. Queries mounted at the app root (the
 * session, the instance settings) used to fire anyway on `/setup` and
 * `/unlock`, and retried, filling the console with errors on every first boot
 * (#649). They now wait on `useInstanceReady()`.
 *
 * The answer comes from `GET /api/v1/system/unlock` (context-free, so it
 * answers in every state), read through `useUnlockStateQuery` — the one read
 * of that endpoint, shared with the auto-lock provider and the Auto-Lock
 * settings card (`queryKeys.system.unlock`). `isInstanceReadyState` is the
 * rule: `resolved`, or `needs-vault-storage` (the key came from the
 * environment and the database is open; only the key file is missing).
 *
 * @module lib/hooks/use-instance-ready
 */

import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import type { UnlockStateResponse } from '@/lib/api/contract/responses/system'
import {
  INSTANCE_READY_POLL_MS,
  UNLOCK_STATE_URL,
  isInstanceReadyState,
  pollUntilInstanceReady,
  type UnlockStateQueryOptions,
} from '@/lib/query/instance-ready'

// The rule and the poll live in `lib/query/instance-ready.ts`, which the
// Angular app's `injectInstanceReady` shares (5.0 port, spec 2 §5.4).
export { INSTANCE_READY_POLL_MS, isInstanceReadyState }
export type { UnlockStateQueryOptions }

/** The one read of `GET /api/v1/system/unlock`. */
export function useUnlockStateQuery(options?: UnlockStateQueryOptions) {
  return useQuery({
    queryKey: queryKeys.system.unlock,
    queryFn: ({ signal }) => apiFetch<UnlockStateResponse>(UNLOCK_STATE_URL, { signal }),
    enabled: options?.enabled,
    refetchInterval: options?.refetchInterval,
  })
}

/**
 * True once `GET /api/v1/system/unlock` reports the instance ready. Pass it as
 * `enabled` to a query that would otherwise be answered 503 or 423.
 */
export function useInstanceReady(): boolean {
  const { data } = useUnlockStateQuery({ refetchInterval: pollUntilInstanceReady })
  return isInstanceReadyState(data?.state)
}
