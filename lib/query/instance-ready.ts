/**
 * Is the instance ready for API calls? The rule, shared by React's
 * `useInstanceReady` (`lib/hooks/use-instance-ready.ts`) and the Angular app's
 * `injectInstanceReady` (`web/src/app/data/instance-ready.ts`).
 *
 * Every `/api/v1/` route with a request context passes the readiness gate,
 * which answers 503 while first-run setup is needed and 423 while the database
 * key waits for its passphrase. `GET /api/v1/system/unlock` is context-free,
 * so it answers in every state; a query mounted at the app root waits on it
 * (#649).
 *
 * Pure and client-safe.
 *
 * @module lib/query/instance-ready
 */

import type { Query } from '@tanstack/query-core'
import type { queryKeys } from '@/lib/query/keys'
import type { UnlockStateResponse } from '@/lib/api/contract/responses/system'

/** The one address of the readiness read. */
export const UNLOCK_STATE_URL = '/api/v1/system/unlock'

/** How often the readiness read asks again while the instance is not ready. */
export const INSTANCE_READY_POLL_MS = 2000

/** Whether a database key state lets `/api/v1/` routes with a context answer. */
export function isInstanceReadyState(state: UnlockStateResponse['state'] | null | undefined): boolean {
  return state === 'resolved' || state === 'needs-vault-storage'
}

export type UnlockQuery = Query<UnlockStateResponse, Error, UnlockStateResponse, typeof queryKeys.system.unlock>

export interface UnlockStateQueryOptions {
  enabled?: boolean
  refetchInterval?: number | false | ((query: UnlockQuery) => number | false)
}

/** Polls until ready, then stops: setup or unlock can finish without a reload. */
export function pollUntilInstanceReady(query: UnlockQuery): number | false {
  return isInstanceReadyState(query.state.data?.state) ? false : INSTANCE_READY_POLL_MS
}
