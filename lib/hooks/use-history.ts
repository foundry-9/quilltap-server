'use client'

/**
 * The running history of a project or a group: the one read
 * (`GET …?action=history`) and its writes (start, sweep settings, Sweep now,
 * review). The `histories` realtime topic keeps the read current: a sweep's
 * job completion and every write publish it.
 *
 * @module lib/hooks/use-history
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import type { HistoryView } from '@/lib/history/view-types'
import { ownerHistoryUrl, type HistoryFilingOp, type HistoryOwnerKind, type HistoryPatch } from '@/lib/ui/history/owner-history'

export type { HistoryFilingOp, HistoryOwnerKind, HistoryPatch } from '@/lib/ui/history/owner-history'

function jsonInit(method: string, body: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

export function useOwnerHistory(ownerKind: HistoryOwnerKind, ownerId: string) {
  const queryClient = useQueryClient()
  const key = queryKeys.histories.byOwner(ownerKind, ownerId)

  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => apiFetch<HistoryView>(ownerHistoryUrl(ownerKind, ownerId, 'history'), { signal }),
    enabled: !!ownerId,
  })

  const invalidate = () => queryClient.invalidateQueries({ queryKey: queryKeys.histories.all })

  const update = useMutation({
    mutationFn: (patch: HistoryPatch) =>
      apiFetch<HistoryView>(ownerHistoryUrl(ownerKind, ownerId, 'history'), jsonInit('PUT', patch)),
    onSuccess: (data) => {
      queryClient.setQueryData(key, data)
      void invalidate()
    },
  })

  const sweepNow = useMutation({
    mutationFn: () =>
      apiFetch<{ queued: boolean; reason?: string }>(ownerHistoryUrl(ownerKind, ownerId, 'history-sweep'), jsonInit('POST', {})),
    onSettled: () => void invalidate(),
  })

  const filing = useMutation({
    mutationFn: (input: { filingId: string; op: HistoryFilingOp; text?: string }) =>
      apiFetch<{ ok: boolean; outcome?: string }>(ownerHistoryUrl(ownerKind, ownerId, 'history-filing'), jsonInit('POST', input)),
    onSettled: () => void invalidate(),
  })

  return { data: query.data, isLoading: query.isLoading, error: query.error, update, sweepNow, filing }
}
