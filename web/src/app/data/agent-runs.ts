/**
 * The agent-run log's one read (`GET /api/v1/system/agent-runs?scope=…`): the
 * tool loops with no stream of their own that are under way in a scope (a
 * chat, or Pascal's Workbench). The port of `useAgentRuns`
 * (`lib/hooks/use-agent-runs.ts`).
 *
 * Pushed, not polled: the `agentRuns` realtime topic marks the scope's key
 * stale each time a run opens, moves or ends. The interval is only for while
 * the socket is down.
 */

import { computed, inject, type Signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import type { AgentRunsResponse, AgentRunView } from '@/lib/agent-runs/types';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { RealtimeService } from './realtime.service';

/** The cadence while the socket is down and a run is showing. */
const OFFLINE_ACTIVE_POLL_MS = 1_500;

/** The cadence while the socket is down and nothing is running: only a watch for the next run. */
const OFFLINE_IDLE_POLL_MS = 5_000;

const NO_RUNS: AgentRunView[] = [];

/** The runs under way in a scope, oldest first; none while the scope is null. Called in an injection context. */
export function injectAgentRuns(scope: () => string | null): Signal<AgentRunView[]> {
  const realtime = inject(RealtimeService);
  const query = injectQuery(() => {
    const asked = scope();
    const connected = realtime.connected();
    return {
      queryKey: queryKeys.agentRuns.scope(asked ?? ''),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<AgentRunsResponse>(`/api/v1/system/agent-runs?scope=${encodeURIComponent(asked ?? '')}`, {
          signal,
          cache: 'no-store',
        }),
      enabled: !!asked,
      // A log is only ever read fresh.
      staleTime: 0,
      refetchInterval: (read: { state: { data?: AgentRunsResponse } }) => {
        if (connected) return false;
        return (read.state.data?.runs.length ?? 0) > 0 ? OFFLINE_ACTIVE_POLL_MS : OFFLINE_IDLE_POLL_MS;
      },
    };
  });
  return computed(() => (scope() ? (query.data()?.runs ?? NO_RUNS) : NO_RUNS));
}
