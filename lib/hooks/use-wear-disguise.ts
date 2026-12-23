'use client'

/**
 * The one client door to a change of face: `POST /api/v1/chats/[id]?action=disguise`
 * (`lib/disguises/wear.ts`), with the toasts that tell the operator how it
 * went and the reads it refreshes (the chat's disguise ledger, avatar
 * timeline and detail). The server waits for a running turn chain, so the
 * mutation can be pending for a while; it is refused while an autonomous run
 * is running.
 *
 * Design of record: docs/developer/features/complete/disguises.md ("The Salon").
 *
 * @module lib/hooks/use-wear-disguise
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { DISGUISE_DONE, wearRefusalMessage, type DisguiseActionResult, type DisguiseRequestBody } from '@/lib/ui/disguises/wear'
import { showErrorToast, showInfoToast, showSuccessToast, showWarningToast } from '@/lib/toast'

export * from '@/lib/ui/disguises/wear'

export interface WearDisguiseCallbacks {
  /** The change was made (after its toasts). */
  onDone?: () => void
  /** The change was refused, in words (already toasted). */
  onRefused?: (message: string) => void
}

/** Make a change of face in `chatId`. */
export function useWearDisguise(chatId: string, { onDone, onRefused }: WearDisguiseCallbacks = {}) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: DisguiseRequestBody) =>
      apiFetch<DisguiseActionResult>(`/api/v1/chats/${chatId}?action=disguise`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    onSuccess: (result, body) => {
      const { impostorOf = [], outfitSkipped = [], mailReleased } = result?.data ?? {}
      showSuccessToast(DISGUISE_DONE[body.op])
      if (impostorOf.length > 0) {
        showWarningToast(`An impostor walks among us: the room will take them for ${impostorOf.join(', ')}.`)
      }
      if (outfitSkipped.length > 0) {
        showInfoToast(`Not to be found in the wardrobe: ${outfitSkipped.join(', ')}.`)
      }
      const released = typeof mailReleased === 'number' ? mailReleased : mailReleased ? 1 : 0
      if (released > 0) {
        showInfoToast(released === 1 ? 'A letter that was waiting has been delivered.' : `${released} letters that were waiting have been delivered.`)
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats.disguiseLedger(chatId) })
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats.avatarTimeline(chatId) })
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats.detail(chatId) })
      onDone?.()
    },
    onError: (err) => {
      const message = wearRefusalMessage(err)
      showErrorToast(message)
      onRefused?.(message)
    },
  })
}
