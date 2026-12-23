'use client'

/**
 * Calliope's Atelier — server state for theme drafts.
 *
 * The draft list and one draft's detail, and the writes on them (create,
 * save, delete, install, export), over `/api/v1/theme-drafts` and the
 * `queryKeys.themeDrafts` namespace. The realtime `themes` topic invalidates
 * the namespace, so a draft written elsewhere refreshes here.
 *
 * @module components/theme-editor/use-theme-drafts
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query/keys'
import { createThemeDraft, deleteThemeDraft, fetchThemeDraft, fetchThemeDrafts, importThemeDraft } from '@/lib/ui/theme-editor/drafts-client'

// The requests and their shapes are shared with the Angular app.
export * from '@/lib/ui/theme-editor/drafts-client'

export function useThemeDraftList() {
  return useQuery({
    queryKey: queryKeys.themeDrafts.list,
    queryFn: ({ signal }) => fetchThemeDrafts(signal),
    select: (data) => data.drafts,
  })
}

export function useThemeDraft(id: string | null) {
  return useQuery({
    queryKey: queryKeys.themeDrafts.detail(id ?? ''),
    queryFn: ({ signal }) => fetchThemeDraft(id!, signal),
    enabled: !!id,
  })
}

export function useCreateThemeDraft() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: createThemeDraft,
    onSuccess: (draft) => {
      queryClient.setQueryData(queryKeys.themeDrafts.detail(draft.id), draft)
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.themeDrafts.list }),
  })
}

/**
 * Open a `.qtap-theme` file as a new draft (`?action=import`). Throws
 * `ApiFetchError`: 422 with `details.errors` when the archive would not
 * install (a version 1 bundle among them), 413 when it is too large.
 */
export function useImportThemeDraft() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: importThemeDraft,
    onSuccess: (result) => {
      queryClient.setQueryData(queryKeys.themeDrafts.detail(result.draft.id), result.draft)
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.themeDrafts.list }),
  })
}

export function useDeleteThemeDraft() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: deleteThemeDraft,
    onSuccess: (_data, id) => {
      queryClient.removeQueries({ queryKey: queryKeys.themeDrafts.detail(id) })
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.themeDrafts.list }),
  })
}
