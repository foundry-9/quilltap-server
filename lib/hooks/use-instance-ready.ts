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

import { useQuery, type Query } from '@tanstack/react-query'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import type { UnlockStateResponse } from '@/lib/api/contract/responses/system'

/** How often the readiness read asks again while the instance is not ready. */
export const INSTANCE_READY_POLL_MS = 2000

/** Whether a database key state lets `/api/v1/` routes with a context answer. */
export function isInstanceReadyState(state: UnlockStateResponse['state'] | null | undefined): boolean {
  return state === 'resolved' || state === 'needs-vault-storage'
}

type UnlockQuery = Query<UnlockStateResponse, Error, UnlockStateResponse, typeof queryKeys.system.unlock>

export interface UnlockStateQueryOptions {
  enabled?: boolean
  refetchInterval?: number | false | ((query: UnlockQuery) => number | false)
}

/** The one read of `GET /api/v1/system/unlock`. */
export function useUnlockStateQuery(options?: UnlockStateQueryOptions) {
  return useQuery({
    queryKey: queryKeys.system.unlock,
    queryFn: ({ signal }) => apiFetch<UnlockStateResponse>('/api/v1/system/unlock', { signal }),
    enabled: options?.enabled,
    refetchInterval: options?.refetchInterval,
  })
}

/** Polls until ready, then stops: setup or unlock can finish without a reload. */
function pollUntilReady(query: UnlockQuery): number | false {
  return isInstanceReadyState(query.state.data?.state) ? false : INSTANCE_READY_POLL_MS
}

/**
 * True once `GET /api/v1/system/unlock` reports the instance ready. Pass it as
 * `enabled` to a query that would otherwise be answered 503 or 423.
 */
export function useInstanceReady(): boolean {
  const { data } = useUnlockStateQuery({ refetchInterval: pollUntilReady })
  return isInstanceReadyState(data?.state)
}
