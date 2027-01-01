/**
 * Shared helpers for a message row.
 *
 * @module lib/ui/salon/message-row
 */

import type { Message } from './types'
import type { ParticipantData } from '@/lib/chat/turn-manager/types'
import { diagramStyleOrDefault, type DiagramStyle } from '@/lib/markdown/diagrams'
import type { MessageEditImpact } from '@/lib/schemas/message-edit-impact.types'
import type { SalonRowRole } from '@/lib/themes/hooks/salon'
import type { StreamingToolBatch } from './stream-helpers'

export interface MessageAvatarInfo {
  name: string
  /** The character behind the avatar, when there is one — keys what they carry. */
  characterId?: string | null
  title: string | null | undefined
  avatarUrl?: string | null
  defaultImage?: { id: string; filepath: string; url?: string } | null | undefined
  /** The face in force is a disguise's mask placeholder: draw the mask, not the character. */
  placeholder?: boolean
  /** The line was spoken in disguise: the operator sees a mask glyph, "W, as P". */
  disguise?: { name: string; wearerName: string } | null
}

/** The message's image attachments (filtered by image/* MIME type). */
export function getImageAttachments(message: Message) {
  return (message.attachments || []).filter(a => a.mimeType.startsWith('image/'))
}

/**
 * Whose hand a message's diagrams are drawn in. A character's line — an
 * ASSISTANT turn, or a USER line spoken through a user-controlled character —
 * takes that character's `diagramStyle` (absent reads as hand-drawn). The
 * operator speaking as no one, and every Staff sender, draw `clean`.
 */
export function resolveMessageDiagramStyle(
  message: Pick<Message, 'participantId' | 'systemSender'>,
  participants: ReadonlyArray<Pick<ParticipantData, 'id' | 'character'>>,
): DiagramStyle {
  if (message.systemSender) return 'clean'
  if (!message.participantId) return 'clean'
  const character = participants.find((p) => p.id === message.participantId)?.character
  return character ? diagramStyleOrDefault(character.diagramStyle) : 'clean'
}

const TERMINAL_SESSION_ID_RE = /<!--\s*terminalSessionId:([0-9a-f-]+)\s*-->/i

/** The terminal session an Ariel announcement carries, if it carries one. */
export function extractTerminalSessionId(content: string | null | undefined): string | null {
  if (!content) return null
  const m = content.match(TERMINAL_SESSION_ID_RE)
  return m ? m[1] : null
}

/**
 * The `data-role` a message row carries: who, in kind, wrote it. Staff
 * announcements are `staff` whatever their stored role; never an id.
 */
export function messageRowRole(message: Pick<Message, 'role' | 'systemSender'>): SalonRowRole {
  if (message.systemSender) return 'staff'
  if (message.role === 'USER') return 'user'
  if (message.role === 'TOOL') return 'tool'
  return 'assistant'
}

export type StreamingPart =
  | { kind: 'text'; text: string }
  | { kind: 'tools'; batch: StreamingToolBatch }

/**
 * Split the live prose at each batch's offset so tool calls render where the
 * model paused to invoke them. Offsets are clamped to the content streamed so
 * far (it can lag a batch by < 1 frame) and kept monotonic, so a batch whose
 * preceding text hasn't arrived yet renders at the current tail and slides into
 * place as more text streams in.
 */
export function buildStreamingParts(content: string, batches: StreamingToolBatch[]): StreamingPart[] {
  if (batches.length === 0) return [{ kind: 'text', text: content }]

  const sorted = [...batches].sort((a, b) => a.offset - b.offset)
  const parts: StreamingPart[] = []
  let cursor = 0
  for (const batch of sorted) {
    const off = Math.max(cursor, Math.min(batch.offset, content.length))
    parts.push({ kind: 'text', text: content.slice(cursor, off) })
    parts.push({ kind: 'tools', batch })
    cursor = off
  }
  parts.push({ kind: 'text', text: content.slice(cursor) })
  return parts
}

/** "a model has read it since" — the sentence, with what we know of how often. */
export function seenSentence(impact: MessageEditImpact): string {
  const calls = impact.laterLlmCalls
  const lines = impact.laterCharacterLines
  const evidence = calls > 0
    ? `${calls} later model ${calls === 1 ? 'call has' : 'calls have'} read it`
    : `${lines} character ${lines === 1 ? 'line has' : 'lines have'} been written after it`
  return `This line has already been put before a model since it landed — ${evidence}. ` +
    'Your edit changes what every future call sees, but what was said in answer to the old words stays said.'
}

/** What the memories were drawn from, as the notice names it. */
export function memorySubject(impact: Pick<MessageEditImpact, 'memorySource'>): string {
  switch (impact.memorySource) {
    case 'turn': return 'the turn this line belongs to'
    case 'carina': return 'this answer'
    case 'established-fact': return 'this established fact'
    default: return 'this line'
  }
}
