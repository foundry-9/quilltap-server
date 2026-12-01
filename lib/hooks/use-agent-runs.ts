'use client'

/**
 * `useAgentRuns` — the one read of the agent-run log
 * (`GET /api/v1/system/agent-runs?scope=…`): the tool loops with no stream of
 * their own that are under way in a scope (a chat, or the Workbench).
 *
 * Pushed, not polled: the `agentRuns` realtime topic invalidates the scope's
 * key each time a run opens, moves or ends, and the query re-reads. The
 * interval is only the fallback while the socket is down — brisk while a run
 * is showing, slow while there is nothing to show, since the Salon keeps this
 * read mounted for as long as a chat is open.
 *
 * @module lib/hooks/use-agent-runs
 */

import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { useRealtimeConnected } from '@/hooks/useRealtime'
import type { AgentRunsResponse, AgentRunView } from '@/lib/agent-runs/types'

/** The cadence while the realtime socket is down and a run is showing. */
const OFFLINE_ACTIVE_POLL_MS = 1_500

/** The cadence while the socket is down and nothing is running: only a watch for the next run. */
const OFFLINE_IDLE_POLL_MS = 5_000

const NO_RUNS: AgentRunView[] = []

/**
 * The runs under way in `scope`, oldest first; empty while there are none,
 * while `scope` is null, or while `enabled` is false.
 */
export function useAgentRuns(scope: string | null, enabled = true): AgentRunView[] {
  const active = enabled && !!scope
  const connected = useRealtimeConnected()
  const { data } = useQuery({
    queryKey: queryKeys.agentRuns.scope(scope ?? ''),
    queryFn: ({ signal }) =>
      apiFetch<AgentRunsResponse>(`/api/v1/system/agent-runs?scope=${encodeURIComponent(scope ?? '')}`, {
        signal,
        cache: 'no-store',
      }),
    enabled: active,
    // A log is only ever read fresh.
    staleTime: 0,
    refetchInterval: (query) => {
      if (connected) return false
      return (query.state.data?.runs.length ?? 0) > 0 ? OFFLINE_ACTIVE_POLL_MS : OFFLINE_IDLE_POLL_MS
    },
  })
  return active ? (data?.runs ?? NO_RUNS) : NO_RUNS
}
