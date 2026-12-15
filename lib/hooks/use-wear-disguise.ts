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
import { apiErrorMessage, apiFetch, ApiFetchError } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { showErrorToast, showInfoToast, showSuccessToast, showWarningToast } from '@/lib/toast'

/** How the room hears of a change. */
export type DisguiseAnnounce = 'swap' | 'reveal' | 'none'

/** The operations a change of face may be. */
export type DisguiseOp = 'put-on' | 'take-off' | 'change' | 'refresh' | 'set-audience'

/** `?action=disguise`'s request body. */
export interface DisguiseRequestBody {
  participantId: string
  op: DisguiseOp
  disguise?: { mountPointId: string; path: string }
  announce?: DisguiseAnnounce
  knownTo?: 'everyone' | string[]
  dress?: boolean
  changeBack?: boolean
}

/** `?action=disguise`'s response body. */
export interface DisguiseActionResult {
  data: {
    hostMessageId: string | null
    impostorOf: string[]
    outfitSkipped: string[]
    mailReleased: number | boolean
  }
}

/** Why no face may change while an autonomous room runs, in the house voice. */
export const DISGUISE_RUN_IN_PROGRESS_MESSAGE = 'The autonomous room is running. Pause it before anyone changes their face.'

const DONE: Record<DisguiseOp, string> = {
  'put-on': 'The disguise is on.',
  change: 'A new face, and nobody the wiser.',
  'take-off': 'The disguise is off.',
  refresh: 'The disguise has been refreshed from its file.',
  'set-audience': 'They are in on it now.',
}

/** How a refusal reads to the operator. */
export function wearRefusalMessage(err: unknown): string {
  if (err instanceof ApiFetchError && err.info && typeof err.info === 'object') {
    const info = err.info as { code?: string; details?: { name?: unknown } }
    if (info.code === 'NAME_IN_ROOM') {
      const name = typeof info.details?.name === 'string' ? info.details.name : 'That name'
      return `${name} already answers to someone in the room. The Host cannot have two of them about.`
    }
    if (info.code === 'RUN_IN_PROGRESS') return DISGUISE_RUN_IN_PROGRESS_MESSAGE
  }
  return apiErrorMessage(err, 'The change of face could not be made.')
}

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
      showSuccessToast(DONE[body.op])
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
