/**
 * Calliope's Atelier: the drafts as the app reads and writes them. The port
 * of the hooks in `components/theme-editor/use-theme-drafts.ts`, over the
 * requests in `lib/ui/theme-editor/drafts-client.ts`. The realtime `themes`
 * topic invalidates the `themeDrafts` keys, so a draft written elsewhere
 * refreshes here. Every function is called in an injection context.
 */

import { inject } from '@angular/core';
import { QueryClient, injectMutation, injectQuery } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';
import {
  createThemeDraft,
  deleteThemeDraft,
  fetchThemeDraft,
  fetchThemeDrafts,
  importThemeDraft,
  type DraftDetail,
  type DraftImportResult,
} from '@/lib/ui/theme-editor/drafts-client';

export function injectThemeDraftList() {
  return injectQuery(() => ({
    queryKey: queryKeys.themeDrafts.list,
    queryFn: ({ signal }) => fetchThemeDrafts(signal),
    select: (data) => data.drafts,
  }));
}

/** One draft; `id` is a function that reads signals. */
export function injectThemeDraft(id: () => string) {
  return injectQuery(() => ({
    queryKey: queryKeys.themeDrafts.detail(id()),
    queryFn: ({ signal }) => fetchThemeDraft(id(), signal),
  }));
}

export function injectCreateThemeDraft() {
  const queryClient = inject(QueryClient);
  return injectMutation(() => ({
    mutationFn: (body: { name: string; from?: string }) => createThemeDraft(body),
    onSuccess: (draft: DraftDetail) => {
      queryClient.setQueryData(queryKeys.themeDrafts.detail(draft.id), draft);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.themeDrafts.list }),
  }));
}

export function injectImportThemeDraft() {
  const queryClient = inject(QueryClient);
  return injectMutation(() => ({
    mutationFn: (file: File) => importThemeDraft(file),
    onSuccess: (result: DraftImportResult) => {
      queryClient.setQueryData(queryKeys.themeDrafts.detail(result.draft.id), result.draft);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.themeDrafts.list }),
  }));
}

export function injectDeleteThemeDraft() {
  const queryClient = inject(QueryClient);
  return injectMutation(() => ({
    mutationFn: (id: string) => deleteThemeDraft(id),
    onSuccess: (_data: unknown, id: string) => {
      queryClient.removeQueries({ queryKey: queryKeys.themeDrafts.detail(id) });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.themeDrafts.list }),
  }));
}
