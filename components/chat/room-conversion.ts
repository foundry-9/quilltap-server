/**
 * Taking a character in an autonomous room turns the room into an ordinary
 * chat for good (#671). The three controls that take a seat — take over a
 * character, add one the operator plays, hand one to the operator — ask
 * through {@link confirmRoomConversion} first, send `convertToSalon: true` on
 * a yes, and afterwards re-read the chat (the Salon's hooks through their own
 * `fetchChat`; a dialog through {@link refreshAfterRoomConversion}). The
 * autonomous-rooms list also follows the `autonomousRooms` realtime topic the
 * server publishes.
 *
 * Client-only.
 *
 * @module components/chat/room-conversion
 */

import type { QueryClient } from '@tanstack/react-query'
import { showConfirmation } from '@/lib/alert'
import { queryKeys } from '@/lib/query/keys'

/** Ask before a seat taken in an autonomous room converts it. True on a yes. */
export function confirmRoomConversion(characterName: string): Promise<boolean> {
  return showConfirmation({
    body:
      `Taking ${characterName} makes this room an ordinary chat, permanently. Its schedule and budgets ` +
      'are cleared, and a run in progress stops (a line already being written is let finish). To have a room that runs on its own again, ' +
      'use Continue Elsewhere and start a new autonomous room from this one.',
    confirmLabel: 'Make it an ordinary chat',
    tone: 'danger',
  })
}

/** Re-read what a conversion changed: the chat and the autonomous-rooms list. */
export async function refreshAfterRoomConversion(queryClient: QueryClient, chatId: string): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.chats.detail(chatId) }),
    queryClient.invalidateQueries({ queryKey: queryKeys.system.autonomousRooms }),
  ])
}
