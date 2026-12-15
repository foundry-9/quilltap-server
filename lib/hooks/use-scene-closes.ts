'use client'

/**
 * A chat's scene closes: the one read (`GET …?action=scene-closes`), and the
 * removal of the latest. The `histories` realtime topic refreshes it (a close,
 * a dismissal or a removal publishes it).
 *
 * @module lib/hooks/use-scene-closes
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import type { ChatSceneClose, HistoryFiling } from '@/lib/schemas/history.types'

/** A close as the divider shows it. */
export interface SceneCloseView extends ChatSceneClose {
  filings: Array<{ historyId: string; path: string | null; kind: HistoryFiling['kind']; itemCount: number }>
  removable: boolean
}

export function useSceneCloses(chatId: string | null | undefined) {
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: queryKeys.chats.sceneCloses(chatId ?? ''),
    queryFn: ({ signal }) =>
      apiFetch<{ closes: SceneCloseView[] }>(`/api/v1/chats/${chatId}?action=scene-closes`, { signal }),
    enabled: !!chatId,
    select: (d) => d.closes,
  })

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.chats.sceneClosesAll })
    void queryClient.invalidateQueries({ queryKey: queryKeys.histories.all })
  }

  const remove = useMutation({
    mutationFn: (sceneCloseId: string) =>
      apiFetch<{ removed: string }>(
        `/api/v1/chats/${chatId}?action=scene-close&sceneCloseId=${encodeURIComponent(sceneCloseId)}`,
        { method: 'DELETE' },
      ),
    onSettled: invalidate,
  })

  const dismissBefore = useMutation({
    mutationFn: (beforeMessageId: string) =>
      apiFetch<{ close: ChatSceneClose }>(`/api/v1/chats/${chatId}?action=scene-close-dismiss-before`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ beforeMessageId }),
      }),
    onSettled: invalidate,
  })

  return { closes: query.data ?? [], isLoading: query.isLoading, remove, dismissBefore, invalidate }
}
