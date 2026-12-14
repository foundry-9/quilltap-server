/**
 * The stretch a close covers: everything after the previous close's last
 * message (or the start of the chat) through the message the operator chose.
 * The start is never stored: it is derived from the ledger, so stretches stay
 * contiguous.
 *
 * When the previous close's message has since been deleted, its timestamp is
 * the fallback address.
 *
 * @module scene-close/stretch
 */

import { getRepositories } from '@/lib/repositories/factory'
import { loadChatMessageEvents } from '@/lib/services/chat-message/turn-transcript'
import { heardByEachMessage, type PresenceSeat } from '@/lib/memory/extraction/window'
import type { ChatMetadata, MessageEvent } from '@/lib/schemas/types'
import type { ChatSceneClose } from '@/lib/schemas/history.types'

/** A refusal the operator can act on. */
export class SceneCloseError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 = 400) {
    super(message)
    this.name = 'SceneCloseError'
  }
}

/** One chat's transcript and ledger, read once. */
export interface ChatLedgerView {
  chat: ChatMetadata
  messages: MessageEvent[]
  closes: ChatSceneClose[]
  seats: PresenceSeat[]
  heard: Map<string, Set<string>>
}

/** Read a chat, its transcript, its closes and who heard each message. */
export async function loadChatLedgerView(chatId: string): Promise<ChatLedgerView> {
  const repos = getRepositories()
  const chat = await repos.chats.findById(chatId)
  if (!chat) throw new SceneCloseError('No such chat.', 404)
  const [messages, closes] = await Promise.all([
    loadChatMessageEvents(chatId),
    repos.chatSceneCloses.findByChatId(chatId),
  ])
  const seats: PresenceSeat[] = chat.participants
    .filter(p => p.type === 'CHARACTER')
    .map(p => ({ id: p.id, characterId: p.characterId, createdAt: p.createdAt }))
  return { chat, messages, closes, seats, heard: heardByEachMessage(messages, seats) }
}

/** The index of the last message a close covered in `messages`, or -1 for none. */
export function closeEndIndex(messages: readonly MessageEvent[], close: ChatSceneClose | null | undefined): number {
  if (!close) return -1
  const idx = messages.findIndex(m => m.id === close.throughMessageId)
  if (idx !== -1) return idx
  // The close's message was deleted: the last message at or before its time.
  const at = Date.parse(close.throughAt)
  let found = -1
  messages.forEach((m, i) => {
    const ms = m.createdAt ? Date.parse(m.createdAt) : NaN
    if (Number.isFinite(ms) && ms <= at) found = i
  })
  return found
}

/** The stretch ending at `throughMessageId`: its messages, in order. Refuses a message at or before the latest close. */
export function stretchThrough(view: ChatLedgerView, throughMessageId: string): { startIndex: number; endIndex: number; messages: MessageEvent[] } {
  const endIndex = view.messages.findIndex(m => m.id === throughMessageId)
  if (endIndex === -1) throw new SceneCloseError('That message is not in this chat.', 404)
  const latest = view.closes[view.closes.length - 1] ?? null
  const startIndex = closeEndIndex(view.messages, latest) + 1
  if (endIndex < startIndex) throw new SceneCloseError('That message lies inside a stretch already closed.', 409)
  return { startIndex, endIndex, messages: view.messages.slice(startIndex, endIndex + 1) }
}

/** Whether a message may be closed through (it lies after the latest close). */
export function isAfterLatestClose(view: ChatLedgerView, messageId: string): boolean {
  const idx = view.messages.findIndex(m => m.id === messageId)
  if (idx === -1) return false
  return idx > closeEndIndex(view.messages, view.closes[view.closes.length - 1])
}
