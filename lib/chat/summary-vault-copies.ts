/**
 * The copies of a chat's running summary in its characters' vaults
 * (`Conversation Summaries/`), and who gets one (#1024).
 *
 * A character without access to the history is not given a summary that covers
 * what was said before it arrived (`summaryReaders`), and an older copy of it
 * is taken away. The fold, the in-place rewrite and the regenerate job all
 * write through `mirrorSummaryToVaults`; the vault bridge only moves files.
 */

import { getErrorMessage } from '@/lib/error-utils'
import { summaryReaders, type ReachChat } from '@/lib/chat/context/seat-reach'
import {
  computeConversationStats,
  removeConversationSummariesFromVaults,
  writeConversationSummaryToVaults,
} from '@/lib/file-storage/conversation-summary-vault-bridge'
import { logger } from '@/lib/logger'
import { getRepositories } from '@/lib/repositories/factory'
import type { ChatEvent, ChatMetadata } from '@/lib/schemas/types'

/** Take the copies away from characters that may not read them. Never throws. */
async function removeCopies(chatId: string, characterIds: string[]): Promise<void> {
  if (characterIds.length === 0) return
  try {
    await removeConversationSummariesFromVaults({ chatId, participantCharacterIds: characterIds })
    logger.debug('[SummaryVaultCopies] Withheld the summary from characters without the history', {
      chatId,
      characterIds,
    })
  } catch (error) {
    logger.warn('[SummaryVaultCopies] Could not take the summary out of the vaults of characters without the history', {
      chatId,
      characterIds,
      error: getErrorMessage(error),
    })
  }
}

/**
 * Write the summary into the vault of every character that may read it, and
 * remove it from the rest. Throws when the write fails as a whole.
 *
 * `events` is the chat's whole transcript, oldest first. `chat` carries the
 * anchors of the summary given.
 */
export async function mirrorSummaryToVaults(input: {
  chat: ReachChat & Pick<ChatMetadata, 'title'>
  summary: string
  summaryGeneration: number
  events: ChatEvent[]
}): Promise<{ written: number; withheld: number }> {
  const { chat, summary, summaryGeneration, events } = input
  const { readers, withheld } = summaryReaders(chat, events)
  await removeCopies(chat.id, withheld)
  if (readers.length > 0) {
    const stats = computeConversationStats(events)
    await writeConversationSummaryToVaults({
      chatId: chat.id,
      chatTitle: chat.title,
      summary,
      summaryGeneration,
      participantCharacterIds: readers,
      // The file names everybody who took part, whoever is given one.
      castCharacterIds: [...readers, ...withheld],
      messageCount: stats.messageCount,
      firstMessageAt: stats.firstMessageAt,
      lastMessageAt: stats.lastMessageAt,
      updatedAt: new Date().toISOString(),
    })
  }
  return { written: readers.length, withheld: withheld.length }
}

/**
 * Remove the copies from characters that may no longer read them, without
 * waiting for the next summary: a character that comes back without the history
 * may still hold a copy written while it was away. Never throws.
 */
export async function withdrawUnreadableSummaryCopies(chat: ChatMetadata): Promise<void> {
  if (!chat.contextSummary) return
  try {
    const events = await getRepositories().chats.getMessages(chat.id)
    await removeCopies(chat.id, summaryReaders(chat, events).withheld)
  } catch (error) {
    logger.warn('[SummaryVaultCopies] Could not check who may keep a copy of the summary', {
      chatId: chat.id,
      error: getErrorMessage(error),
    })
  }
}

/**
 * Must this chat's summary be kept from the character? Asked by the recap of a
 * later chat before it prints any of the summary. When the chat cannot be read,
 * the answer is yes.
 */
export async function isSummaryWithheldFrom(chat: ChatMetadata, characterId: string): Promise<boolean> {
  const seats = chat.participants.filter(p => p.characterId === characterId)
  if (seats.some(p => p.hasHistoryAccess)) return false
  try {
    const events = await getRepositories().chats.getMessages(chat.id)
    return summaryReaders(chat, events).withheld.includes(characterId)
  } catch (error) {
    logger.warn('[SummaryVaultCopies] Could not check whether the character may read the summary; withheld', {
      chatId: chat.id,
      characterId,
      error: getErrorMessage(error),
    })
    return true
  }
}
