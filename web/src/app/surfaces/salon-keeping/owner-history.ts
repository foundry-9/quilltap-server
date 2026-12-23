import { inject } from '@angular/core';
import { QueryClient, injectMutation, injectQuery } from '@tanstack/angular-query';

import type { HistoryView } from '@/lib/history/view-types';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import {
  ownerHistoryUrl,
  type HistoryFilingOp,
  type HistoryOwnerKind,
  type HistoryPatch,
} from '@/lib/ui/history/owner-history';

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/**
 * The running history of a project or a group, read and written: the port of
 * `useOwnerHistory` (`lib/hooks/use-history.ts`). The `histories` topic keeps
 * the read current: a sweep's end and every write publish it. Called in an
 * injection context; it follows the signals `owner` reads.
 */
export function injectOwnerHistory(owner: () => { kind: HistoryOwnerKind; id: string }) {
  const queryClient = inject(QueryClient);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: queryKeys.histories.all });

  const query = injectQuery(() => {
    const { kind, id } = owner();
    return {
      queryKey: queryKeys.histories.byOwner(kind, id),
      queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<HistoryView>(ownerHistoryUrl(kind, id, 'history'), { signal }),
      enabled: id !== '',
    };
  });

  const update = injectMutation(() => {
    const { kind, id } = owner();
    return {
      mutationFn: (patch: HistoryPatch) => apiFetch<HistoryView>(ownerHistoryUrl(kind, id, 'history'), json('PUT', patch)),
      onSuccess: (view: HistoryView) => {
        queryClient.setQueryData(queryKeys.histories.byOwner(kind, id), view);
        refresh();
      },
    };
  });

  const sweepNow = injectMutation(() => {
    const { kind, id } = owner();
    return {
      mutationFn: () =>
        apiFetch<{ queued: boolean; reason?: string }>(ownerHistoryUrl(kind, id, 'history-sweep'), json('POST', {})),
      onSettled: refresh,
    };
  });

  const filing = injectMutation(() => {
    const { kind, id } = owner();
    return {
      mutationFn: (input: { filingId: string; op: HistoryFilingOp; text?: string }) =>
        apiFetch<{ ok: boolean; outcome?: string }>(ownerHistoryUrl(kind, id, 'history-filing'), json('POST', input)),
      onSettled: refresh,
    };
  });

  return { query, update, sweepNow, filing };
}
