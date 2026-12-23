/**
 * The chat list's card shapes (re-exported from `lib/ui/chat-card.ts`, which
 * both UIs share) and the two confirmed writes a card offers in the React UI.
 */

import { showConfirmation } from '@/lib/alert'
import { showErrorToast, showSuccessToast } from '@/lib/toast'
import { apiFetch, apiErrorMessage } from '@/lib/query/fetcher'
import { notifyQueueChange } from '@/components/layout/queue-status-badges'
import { getErrorMessage } from '@/lib/error-utils'
import {
  DELETE_CHAT_CONFIRMATION,
  REEXTRACT_MEMORIES_CONFIRMATION,
  reextractQueuedMessage,
} from '@/lib/ui/chat-card'

export {
  transformCharacterChatToCardData,
  transformSalonChatToCardData,
  type CharacterChatShape,
  type SalonChatShape,
} from '@/lib/ui/chat-card'
export { REEXTRACT_MEMORIES_CONFIRMATION }

// ----------------------------------------------------------------------------
// Delete confirmation + DELETE request
// ----------------------------------------------------------------------------

/**
 * Confirm deletion with the user, DELETE the chat, and return whether the
 * delete succeeded. Surfaces failures via toast. Callers own their list
 * refresh (query invalidation, local state update, etc.).
 */
export async function confirmAndDeleteChat(chatId: string): Promise<boolean> {
  const confirmed = await showConfirmation({
    body: DELETE_CHAT_CONFIRMATION,
    confirmLabel: 'Delete chat',
    tone: 'danger',
  })
  if (!confirmed) return false
  try {
    const res = await fetch(`/api/v1/chats/${chatId}`, { method: 'DELETE' })
    if (!res.ok) throw new Error('Failed to delete chat')
    return true
  } catch (err) {
    showErrorToast(getErrorMessage(err, 'Failed to delete chat'))
    return false
  }
}

// ----------------------------------------------------------------------------
// Re-extract memories confirmation + request
// ----------------------------------------------------------------------------

/**
 * Confirm, then ask the server to wipe and rebuild the chat's extracted
 * memories (`?action=reextract-memories`). The server refuses before touching
 * anything when the chat has no extraction profile or no turns, so a refusal
 * here leaves every memory where it was (#242). The Salon list, a character's
 * Conversations tab and the Salon sidebar all call this; none deletes on its
 * own. Returns whether the rebuild was queued.
 */
export async function confirmAndReextractChatMemories(chatId: string): Promise<boolean> {
  const confirmed = await showConfirmation({
    body: REEXTRACT_MEMORIES_CONFIRMATION,
    confirmLabel: 'Rebuild memories',
    tone: 'danger',
  })
  if (!confirmed) return false
  try {
    const data = await apiFetch<{ turnCount: number }>(
      `/api/v1/chats/${chatId}?action=reextract-memories`,
      { method: 'POST' },
    )
    showSuccessToast(reextractQueuedMessage(data.turnCount))
    notifyQueueChange()
    return true
  } catch (err) {
    showErrorToast(apiErrorMessage(err, 'Failed to re-extract memories'))
    return false
  }
}
