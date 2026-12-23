/**
 * The chat list card, without a framework: what a card shows, the transforms
 * from the two chat shapes the API sends, and the words of what a card asks
 * and says. Shared by React's `ChatCard` (`components/chat/ChatCard.tsx`) and
 * `lib/chat-utils.ts`, and by the Angular card
 * (`web/src/app/surfaces/salon-list/chat-card.ts`).
 *
 * The Salon list and a character's Conversations receive different chat shapes
 * and need different fields in the card: two named transforms, so each call
 * site keeps its static guarantees.
 *
 * Client-safe.
 *
 * @module lib/ui/chat-card
 */

import type { ConciergeProvenance, ConciergeState } from '@/lib/concierge/chat-override'
import type { ConciergeModeReason } from '@/lib/schemas/chat.types'
import type { ScriptoriumStatus } from '@/lib/scriptorium/status'
import type { ConfirmOptions } from '@/lib/ui/confirm'
import { truncateText } from '@/lib/utils/truncate-text'

// ----------------------------------------------------------------------------
// The card
// ----------------------------------------------------------------------------

export interface ChatCardParticipant {
  id: string
  name: string
  avatarUrl?: string | null
  defaultImageId?: string | null
  defaultImage?: {
    id: string
    filepath: string
    url?: string | null
  } | null
  tags?: string[]
}

export interface ChatCardTag {
  tag: {
    id: string
    name: string
  }
}

export interface ChatCardProject {
  id: string
  name: string
  color?: string | null
}

export interface ChatCardUserCharacter {
  id: string
  name: string
  title?: string | null
}

export interface ChatCardData {
  id: string
  title: string | null
  messageCount: number
  /** Number of memories associated with this chat */
  memoryCount?: number
  participants: ChatCardParticipant[]
  tags?: ChatCardTag[]
  createdAt: string
  updatedAt: string
  lastMessageAt?: string
  project?: ChatCardProject | null
  userCharacter?: ChatCardUserCharacter | null
  /** Last message preview text (optional) */
  previewText?: string | null
  /** Story background image URL - displayed instead of avatars when present */
  storyBackgroundUrl?: string | null
  /** The derived Concierge state — never a stored column */
  conciergeState?: ConciergeState
  /** Who put the chat in its state; `null` for Moderated */
  conciergeSetBy?: ConciergeProvenance
  /** Why the chat is in its state; `null` for Moderated */
  conciergeReason?: ConciergeModeReason | null
  /** The classifier's categories, shown on the mark's tooltip */
  dangerCategories?: string[]
  /** Scriptorium status: none = no chunks yet, rendered = chunks awaiting embeddings, embedded = fully indexed */
  scriptoriumStatus?: ScriptoriumStatus
  /** Whether this chat is an autonomous character-to-character room (4.6) */
  isAutonomous?: boolean
}

/** The Scriptorium badge's tooltip for each status. */
export const SCRIPTORIUM_TOOLTIPS: Record<ScriptoriumStatus, string> = {
  embedded: 'Search index: transcribed and indexed, every word findable — click to re-render',
  rendered: 'Search index: transcribed, the indexing still under way — click to re-render',
  none: 'Search index: not yet transcribed — click to render and index',
}

/**
 * Format participant names for display
 */
export function formatParticipantNames(participants: ChatCardParticipant[]): string {
  if (participants.length === 0) return 'Unknown'
  if (participants.length === 1) return participants[0].name
  if (participants.length === 2) return `${participants[0].name} + ${participants[1].name}`
  return participants.map(p => p.name).join(' + ')
}

/** The card's title: the chat's own, else one from the character whose page it is on. */
export function chatCardTitle(chat: Pick<ChatCardData, 'title'>, characterName?: string): string {
  return chat.title || (characterName ? `Chat with ${characterName}` : 'Untitled Chat')
}

// ----------------------------------------------------------------------------
// Salon list — chats with full participant + project metadata
// ----------------------------------------------------------------------------

interface SalonChatParticipantShape {
  id: string
  type: 'CHARACTER'
  characterId?: string | null
  isActive: boolean
  displayOrder: number
  character?: {
    id: string
    name: string
    avatarUrl?: string | null
    defaultImageId?: string | null
    defaultImage?: { id: string; filepath: string; url?: string | null } | null
    tags?: string[]
  } | null
}

/**
 * What the card transform reads from a Salon list row. The rows themselves are
 * `ChatListRow` (`lib/api/contract/responses/chats.ts`), which satisfies this.
 */
export interface SalonChatShape {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  participants: SalonChatParticipantShape[]
  tags: Array<{ tag: { id: string; name: string } }>
  project: { id: string; name: string; color: string | null } | null
  storyBackground: { id: string; filepath: string } | null
  conciergeState?: ConciergeState
  conciergeSetBy?: ConciergeProvenance
  conciergeReason?: ConciergeModeReason | null
  dangerCategories?: string[]
  chatType?: 'salon' | 'help' | 'autonomous' | 'brahma' | 'calliope'
  scriptoriumStatus?: 'none' | 'rendered' | 'embedded'
  _count: { messages: number; memories?: number }
}

export function transformSalonChatToCardData(chat: SalonChatShape): ChatCardData {
  const characters = chat.participants
    .filter(p => p.type === 'CHARACTER' && p.isActive && p.character)
    .sort((a, b) => a.displayOrder - b.displayOrder)
    .map(p => ({
      id: p.character!.id,
      name: p.character!.name,
      avatarUrl: p.character!.avatarUrl,
      defaultImageId: p.character!.defaultImageId,
      defaultImage: p.character!.defaultImage,
      tags: p.character!.tags,
    }))

  return {
    id: chat.id,
    title: chat.title,
    messageCount: chat._count.messages,
    memoryCount: chat._count.memories ?? 0,
    participants: characters,
    tags: chat.tags,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    project: chat.project,
    storyBackgroundUrl: chat.storyBackground?.filepath || null,
    conciergeState: chat.conciergeState,
    conciergeSetBy: chat.conciergeSetBy,
    conciergeReason: chat.conciergeReason,
    dangerCategories: chat.dangerCategories,
    isAutonomous: chat.chatType === 'autonomous',
    scriptoriumStatus: chat.scriptoriumStatus ?? 'none',
  }
}

// ----------------------------------------------------------------------------
// Character Conversations tab — chats scoped to a single character
// ----------------------------------------------------------------------------

interface CharacterChatMessageShape {
  id: string
  role: 'USER' | 'ASSISTANT' | 'SYSTEM'
  content: string
  createdAt: string
}

export interface CharacterChatShape {
  id: string
  title: string | null
  createdAt: string
  updatedAt: string
  lastMessageAt?: string
  userCharacter?: { id: string; name: string; title?: string | null } | null
  project?: { id: string; name: string } | null
  storyBackground?: { id: string; filepath: string } | null
  messages: CharacterChatMessageShape[]
  /** One plain line from the context summary (`summaryExcerpt`), as the home page's resume card shows */
  summaryExcerpt?: string | null
  tags?: Array<{ tag: { id: string; name: string } }>
  conciergeState?: ConciergeState
  conciergeSetBy?: ConciergeProvenance
  conciergeReason?: ConciergeModeReason | null
  dangerCategories?: string[]
  scriptoriumStatus?: 'none' | 'rendered' | 'embedded'
  _count?: { messages: number; memories?: number }
}

function getCharacterChatPreview(messages: CharacterChatMessageShape[]): string | null {
  const lastMessage = messages[messages.length - 1]
  if (!lastMessage) return null
  const content = lastMessage.content.replace(/\n/g, ' ').trim()
  return truncateText(content, 100, { ellipsis: '...' })
}

export function transformCharacterChatToCardData(chat: CharacterChatShape): ChatCardData {
  return {
    id: chat.id,
    title: chat.title,
    messageCount: chat._count?.messages ?? chat.messages.length,
    memoryCount: chat._count?.memories ?? 0,
    // No participants for character view — avatars not shown
    participants: [],
    tags: chat.tags,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    lastMessageAt: chat.lastMessageAt,
    project: chat.project || null,
    userCharacter: chat.userCharacter || null,
    // Where things stand, from the context summary; a chat too young to have
    // one falls back to its latest line.
    previewText: chat.summaryExcerpt || getCharacterChatPreview(chat.messages),
    storyBackgroundUrl: chat.storyBackground?.filepath || null,
    conciergeState: chat.conciergeState,
    conciergeSetBy: chat.conciergeSetBy,
    conciergeReason: chat.conciergeReason,
    dangerCategories: chat.dangerCategories,
    scriptoriumStatus: chat.scriptoriumStatus || 'none',
  }
}

// ----------------------------------------------------------------------------
// What a card asks and says
// ----------------------------------------------------------------------------

/** The question before a chat is deleted. */
export const DELETE_CHAT_CONFIRMATION: ConfirmOptions = {
  body: 'Consign this chat to oblivion? Every message in it goes, and it cannot be undone.',
  confirmLabel: 'Delete chat',
  tone: 'danger',
}

/** What the confirmation says, word for word, wherever the button is (#242). */
export const REEXTRACT_MEMORIES_CONFIRMATION =
  'This will delete the memories extracted from this chat and re-extract them from the conversation. Hand-written entries, archived entries and consolidated digests are kept. Are you sure?'

/** The question before a chat's memories are rebuilt. */
export const REEXTRACT_MEMORIES_ASK: ConfirmOptions = {
  body: REEXTRACT_MEMORIES_CONFIRMATION,
  confirmLabel: 'Rebuild memories',
  tone: 'danger',
}

/** What is said once the rebuild is queued. */
export function reextractQueuedMessage(turnCount: number): string {
  return `Re-extracting memories from ${turnCount} ${turnCount === 1 ? 'turn' : 'turns'}`
}
