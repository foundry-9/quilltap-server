/**
 * Which conversations may be merged into a chat, and who would come with one.
 * Shared by React's `MergeConversationModal` and the Angular app's.
 *
 * Client-safe.
 *
 * @module lib/ui/salon/merge-conversation
 */

import type { ChatListRow } from '@/lib/api/contract/responses/chats'

/** The characters in a chat now, each once. */
export function presentCharacters(chat: ChatListRow): { id: string; name: string }[] {
  const seen = new Set<string>()
  const out: { id: string; name: string }[] = []
  for (const p of chat.participants) {
    if (p.type !== 'CHARACTER' || !p.character) continue
    if (p.status === 'removed') continue
    if (seen.has(p.character.id)) continue
    seen.add(p.character.id)
    out.push({ id: p.character.id, name: p.character.name })
  }
  return out
}

/** The conversations that may be merged in: not this chat, not an autonomous room, and matching the search. */
export function mergeCandidates(rows: readonly ChatListRow[], targetChatId: string, search: string): ChatListRow[] {
  const filtered = rows.filter((c) => c.id !== targetChatId && c.chatType !== 'autonomous')
  if (!search.trim()) return filtered
  const needle = search.trim().toLowerCase()
  return filtered.filter((c) => {
    if (c.title.toLowerCase().includes(needle)) return true
    return presentCharacters(c).some((ch) => ch.name.toLowerCase().includes(needle))
  })
}
