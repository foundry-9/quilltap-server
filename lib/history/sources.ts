/**
 * Which chats a history's sweep reads, and what in each is new.
 *
 * - A **project's** history reads the chats in that project.
 * - A **group's** history reads the chats in which at least one member takes
 *   part, a character the operator plays included. When `sourceProjectIds` is
 *   not empty, only chats in those projects are read.
 * - Help, Brahma and Calliope chats are never read. Salon chats and
 *   autonomous rooms are.
 * - General's history is never swept.
 *
 * What is new in a chat: the spoken lines after the history's cursor for that
 * chat (by message id, else by the cursor's timestamp when that message was
 * deleted), never before `sweepFrom`. A chat whose latest message is less than
 * two hours old is left for the next run unless the operator asked to sweep
 * now, so a scene in progress is not summarized in halves.
 *
 * @module history/sources
 */

import { getRepositories } from '@/lib/repositories/factory'
import type { ChatMetadata, MessageEvent } from '@/lib/schemas/types'
import type { History, HistorySweepCursor } from '@/lib/schemas/history.types'
import { isFoldEligibleMessage } from '@/lib/memory/extraction/window'
import { logger } from '@/lib/logger'

/** A chat is left alone until it has been quiet this long. */
export const HISTORY_SWEEP_IDLE_MS = 2 * 60 * 60 * 1000

/** Chat types a sweep reads. */
export function isSweepableChatType(chatType: string | null | undefined): boolean {
  return (chatType ?? 'salon') === 'salon' || chatType === 'autonomous'
}

/**
 * The chats a history draws on, from `chats` (every chat, read once by the
 * caller). Pure apart from the group's membership read.
 */
export async function resolveHistorySourceChats(
  history: History,
  chats: readonly ChatMetadata[],
): Promise<ChatMetadata[]> {
  if (history.ownerKind === 'general' || !history.ownerId) return []
  const sweepable = chats.filter(c => isSweepableChatType(c.chatType))

  if (history.ownerKind === 'project') {
    return sweepable.filter(c => c.projectId === history.ownerId)
  }

  const members = await getRepositories().groupCharacterMembers.findByGroupId(history.ownerId)
  const memberIds = new Set(members.map(m => m.characterId))
  if (memberIds.size === 0) return []
  const narrowing = new Set(history.sourceProjectIds ?? [])
  const sources = sweepable.filter(c => {
    if (narrowing.size > 0 && !(c.projectId && narrowing.has(c.projectId))) return false
    return c.participants.some(p => p.type === 'CHARACTER' && p.characterId && memberIds.has(p.characterId))
  })
  logger.debug('[History] Group sources resolved', {
    historyId: history.id,
    members: memberIds.size,
    narrowedTo: narrowing.size,
    sources: sources.length,
  })
  return sources
}

/** Whether a chat is still within the quiet wait. */
export function isChatTooRecent(chat: Pick<ChatMetadata, 'lastMessageAt'>, nowMs: number): boolean {
  const last = chat.lastMessageAt ? Date.parse(chat.lastMessageAt) : NaN
  return Number.isFinite(last) && nowMs - last < HISTORY_SWEEP_IDLE_MS
}

/**
 * Whether a chat may hold something unread, judged from its row alone: its
 * latest message is newer than the cursor (or, with no cursor, than
 * `sweepFrom`). The tick uses this to avoid reading every transcript.
 */
export function chatMayHaveUnread(
  chat: Pick<ChatMetadata, 'lastMessageAt'>,
  history: Pick<History, 'sweepFrom'>,
  cursor: HistorySweepCursor | undefined,
): boolean {
  const last = chat.lastMessageAt ? Date.parse(chat.lastMessageAt) : NaN
  if (!Number.isFinite(last)) return false
  const since = Date.parse(cursor?.lastMessageAt ?? history.sweepFrom)
  return !Number.isFinite(since) || last > since
}

/**
 * The messages of `all` (the chat's messages, chronological) that the sweep
 * has not read: past the cursor, at or after `sweepFrom`. Every message is
 * returned, spoken or not, so the cursor can be moved past what was covered;
 * {@link isFoldEligibleMessage} picks the lines a draft reads.
 */
export function unreadMessages(
  all: readonly MessageEvent[],
  history: Pick<History, 'sweepFrom'>,
  cursor: Pick<HistorySweepCursor, 'lastMessageId' | 'lastMessageAt'> | undefined,
): MessageEvent[] {
  const sweepFromMs = Date.parse(history.sweepFrom)
  let start = 0
  if (cursor) {
    const idx = all.findIndex(m => m.id === cursor.lastMessageId)
    if (idx !== -1) {
      start = idx + 1
    } else {
      // The cursor's message was deleted: fall back to its timestamp.
      const atMs = Date.parse(cursor.lastMessageAt)
      start = all.findIndex(m => {
        const ms = m.createdAt ? Date.parse(m.createdAt) : NaN
        return Number.isFinite(ms) && ms > atMs
      })
      if (start === -1) start = all.length
    }
  }
  return all.slice(start).filter(m => {
    if (!Number.isFinite(sweepFromMs)) return true
    const ms = m.createdAt ? Date.parse(m.createdAt) : NaN
    return !Number.isFinite(ms) || ms >= sweepFromMs
  })
}

/** Whether any of `messages` is a line a draft would read. */
export function hasReadableLines(messages: readonly MessageEvent[]): boolean {
  return messages.some(isFoldEligibleMessage)
}
