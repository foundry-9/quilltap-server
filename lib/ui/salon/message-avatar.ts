/**
 * The name, title and face each Salon bubble wears, from the chat's avatar
 * timeline (`lib/chat/salon-avatar.ts`) and, for a seat in disguise, the name
 * in force when the line was written. Pure; both UIs call it.
 *
 * @module lib/ui/salon/message-avatar
 */

import { BRAHMA_CARINA_ANSWERER_ID } from '@/lib/services/carina/brahma-answerer'
import { staffAvatar } from '@/lib/chat/staff-display-names'
import { avatarAt, type indexAvatarTimeline } from '@/lib/chat/salon-avatar'
import type { MessageAvatarInfo } from './message-row'
import type { Chat, CharacterData, Message, Participant } from './types'

/** What a bubble's face is worked out from. */
export interface MessageAvatarContext {
  participants: Participant[] | undefined
  offSceneCharacters: Chat['offSceneCharacters']
  user: Chat['user'] | undefined
  timeline: ReturnType<typeof indexAvatarTimeline>
  /** The disguise name a seat went by at a time, or null (the chat's disguise ledger). */
  nameAt: (participantId: string | null | undefined, at: string) => string | null | undefined
}

/**
 * A character's face at the moment of one message. When the timeline
 * answers, its URL stands alone (the enriched `defaultImage` would win in
 * `<Avatar>` and carries the chat's current look). Otherwise the
 * character's current avatar, exactly as before the timeline existed.
 */
function faceAt(
  ctx: MessageAvatarContext,
  character: { id: string; avatarUrl?: string | null; defaultImage?: CharacterData['defaultImage'] | null },
  message: Message,
): { avatarUrl: string | null; defaultImage: CharacterData['defaultImage'] | null; placeholder?: boolean } {
  const answer = avatarAt(ctx.timeline, character.id, message.createdAt, character.avatarUrl ?? null)
  if (answer.from === 'character-current') {
    return { avatarUrl: character.avatarUrl ?? null, defaultImage: character.defaultImage ?? null }
  }
  // A disguise with no portrait yet: the mask, never the character's face.
  if (answer.placeholder) return { avatarUrl: null, defaultImage: null, placeholder: true }
  return { avatarUrl: answer.url, defaultImage: null }
}

/**
 * A seat's line under the name in force when it was written. A disguised
 * line takes the disguise's name (no title) and carries `disguise` for the
 * mask glyph; any other line is left as it was.
 */
function asSpoken<T extends { name: string; title: string | null | undefined }>(
  ctx: MessageAvatarContext,
  participantId: string | null | undefined,
  message: Message,
  avatar: T,
): T & { disguise?: { name: string; wearerName: string } } {
  const disguiseName = ctx.nameAt(participantId, message.createdAt)
  if (!disguiseName) return avatar
  return { ...avatar, name: disguiseName, title: null, disguise: { name: disguiseName, wearerName: avatar.name } }
}

/**
 * A character named by id — a seated participant (wearing the face of the
 * moment) else an off-scene card — or undefined when neither knows them.
 */
function castMemberAvatar(ctx: MessageAvatarContext, characterId: string, message: Message) {
  const participant = ctx.participants?.find(p => p.character?.id === characterId)
  if (participant?.character) {
    return asSpoken(ctx, participant.id, message, {
      name: participant.character.name,
      characterId: participant.character.id,
      title: participant.character.title ?? null,
      ...faceAt(ctx, participant.character, message),
    })
  }
  const offScene = ctx.offSceneCharacters?.find(c => c.id === characterId)
  if (offScene) {
    return { name: offScene.name, title: offScene.title, avatarUrl: offScene.avatarUrl, defaultImage: null }
  }
  return undefined
}

/** Who a bubble is drawn as, or null when nobody can be named. */
export function resolveMessageAvatar(ctx: MessageAvatarContext, message: Message): MessageAvatarInfo | null {
  // Ad-hoc announcement bubble (Insert Announcement composer button), or a
  // Pascal outcome its tool has the rolling character announce
  // (`announceAsCharacter`). customAnnouncer takes precedence over
  // systemSender: when both are set, the named speaker wears the bubble.
  if (message.customAnnouncer) {
    if (message.customAnnouncer.kind === 'character' && message.customAnnouncer.characterId) {
      const known = castMemberAvatar(ctx, message.customAnnouncer.characterId, message)
      if (known) return known
      // Character no longer exists; render with a placeholder name so the
      // bubble is still legible.
      return { name: 'Off-scene character', title: null, avatarUrl: null, defaultImage: null }
    }
    if (message.customAnnouncer.kind === 'custom') {
      return {
        name: message.customAnnouncer.displayName || 'Announcement',
        title: null,
        avatarUrl: null,
        defaultImage: null,
      }
    }
  }
  // Staff-authored messages render with the member's own name and face,
  // from the one table in lib/chat/staff-display-names.ts. Carina (null
  // there) and an unrecognised sender fall through.
  const staff = staffAvatar(message.systemSender)
  if (staff) {
    return { ...staff, defaultImage: null }
  }
  // Carina (inline LLM queries): a reference answer renders with the ANSWERER
  // character's own avatar — there is no dedicated Carina staff avatar. Resolve
  // them via carinaMeta.answererId among participants, then off-scene cards,
  // then a legible placeholder.
  if (message.systemSender === 'carina') {
    const answererId = message.carinaMeta?.answererId
    // The Brahma Console pseudocharacter has no character record; render its
    // reference card with the dedicated Brahma name + avatar.
    if (answererId === BRAHMA_CARINA_ANSWERER_ID) {
      return { name: 'Brahma', title: null, avatarUrl: '/images/avatars/brahma-avatar.webp', defaultImage: null }
    }
    if (answererId) {
      const known = castMemberAvatar(ctx, answererId, message)
      if (known) return known
    }
    return { name: 'Carina', title: null, avatarUrl: null, defaultImage: null }
  }
  if (message.participantId) {
    const participant = ctx.participants?.find(p => p.id === message.participantId) ?? null
    if (participant) {
      if (participant.type === 'CHARACTER' && participant.character) {
        return asSpoken(ctx, participant.id, message, { name: participant.character.name, characterId: participant.character.id, title: participant.character.title, ...faceAt(ctx, participant.character, message) })
      }
    }
  }
  if (message.role === 'USER') {
    const userChar = ctx.participants?.find(p => p.controlledBy === 'user' && p.isActive)?.character
    if (userChar) {
      const seatId = ctx.participants?.find(p => p.character?.id === userChar.id)?.id
      return asSpoken(ctx, seatId, message, { name: userChar.name, characterId: userChar.id, title: userChar.title, ...faceAt(ctx, userChar, message) })
    } else if (ctx.user) {
      return { name: ctx.user.name || 'User', title: null, avatarUrl: ctx.user.image ?? null, defaultImage: null }
    }
  } else if (message.role === 'ASSISTANT') {
    const character = ctx.participants?.find(p => p.type === 'CHARACTER' && p.isActive)?.character
    if (character) {
      const seatId = ctx.participants?.find(p => p.character?.id === character.id)?.id
      return asSpoken(ctx, seatId, message, { name: character.name, characterId: character.id, title: character.title, ...faceAt(ctx, character, message) })
    }
  }
  return null
}
