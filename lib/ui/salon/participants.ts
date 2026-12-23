/**
 * The projections of a chat's participants the Salon reads: the turn
 * manager's base rows, the sidebar's rows, and who the operator can speak as.
 * Pure; React memoises them in `useParticipants`, Angular in a computed.
 *
 * @module lib/ui/salon/participants
 */

import type { ParticipantData } from '@/lib/chat/turn-manager/types'
import type { ChatParticipantBase, Character } from '@/lib/schemas/types'
import { isAllLLMChat } from '@/lib/chat/turn-manager/client'
import type { Message, Participant } from './types'
import { compareTitles } from '@/lib/utils/title-sort'

/** A character the operator can speak as. */
export interface ControlledCharacter {
  participantId: string
  characterId: string
  name: string
  character: {
    defaultImage?: { id: string; filepath: string; url?: string } | null
    avatarUrl?: string | null
  } | null
}

/** The participants in the base type the turn manager uses. */
export function toParticipantsAsBase(chatParticipants: Participant[] | null): ChatParticipantBase[] {
  if (!chatParticipants) return []
  return chatParticipants
    .filter(p => p.type === 'CHARACTER' && (p.characterId || p.character?.id))
    .map(p => {
      const characterId = p.characterId || p.character?.id
      return {
        id: p.id,
        type: 'CHARACTER' as const,
        characterId: characterId!,
        controlledBy: p.controlledBy ?? 'llm',
        connectionProfileId: p.connectionProfile?.id ?? null,
        imageProfileId: p.imageProfile?.id ?? null,
        displayOrder: p.displayOrder,
        isActive: p.isActive,
        status: (p.status as 'active' | 'silent' | 'absent' | 'removed') || (p.isActive ? 'active' : (p.removedAt ? 'removed' : 'absent')),
        hasHistoryAccess: p.hasHistoryAccess ?? false,
        joinScenario: p.joinScenario ?? null,
        talkativeness: p.talkativeness ?? null,
        createdAt: p.createdAt ?? new Date().toISOString(),
        updatedAt: p.updatedAt ?? new Date().toISOString(),
      }
    })
}

/** The non-user-controlled characters, by name, for the header. */
export function toLlmCharacters(chatParticipants: Participant[] | null) {
  if (!chatParticipants) return []
  return chatParticipants
    .filter(p => p.type === 'CHARACTER' && p.controlledBy === 'llm' && p.character)
    .map(p => p.character!)
    .sort((a, b) => compareTitles(a.name, b.name))
}

/** Character id to the little of a character that speaker selection reads. */
export function toCharactersMap(chatParticipants: Participant[] | null): Map<string, Character> {
  const map = new Map<string, Character>()
  if (!chatParticipants) return map
  chatParticipants.forEach(p => {
    if (p.type === 'CHARACTER' && p.character) {
      map.set(p.character.id, {
        id: p.character.id,
        name: p.character.name,
        talkativeness: p.character.talkativeness ?? 0.5,
        isFavorite: false,
        createdAt: '',
        updatedAt: '',
      } as Character)
    }
  })
  return map
}

/** The rows the sidebar, the message rows and the composer read. */
export function toParticipantData(chatParticipants: Participant[] | null): ParticipantData[] {
  if (!chatParticipants) return []
  return chatParticipants.map(p => {
    // The per-chat override wins; fall back to the character's value, then 0.5.
    // We surface the resolved value as `character.talkativeness` so existing
    // consumers (sidebar ordering, slider initial value) Just Work without
    // having to know about the override field.
    const resolvedTalkativeness = p.talkativeness ?? p.character?.talkativeness ?? 0.5
    return {
      id: p.id,
      type: p.type,
      controlledBy: p.controlledBy ?? 'llm',
      displayOrder: p.displayOrder,
      isActive: p.isActive,
      status: (p.status as 'active' | 'silent' | 'absent' | 'removed') || (p.isActive ? 'active' : 'absent'),
      character: p.character ? {
        id: p.character.id,
        name: p.character.name,
        title: p.character.title,
        avatarUrl: p.character.avatarUrl,
        talkativeness: resolvedTalkativeness,
        defaultImage: p.character.defaultImage,
        systemPrompts: p.character.systemPrompts,
        // Bug 66: this projection is rebuilt field by field, so the archive
        // tombstone has to be carried explicitly or the sidebar's Archived
        // badge can never light, however well the payload carries it.
        archivedAt: p.character.archivedAt ?? null,
        // Same field-by-field trap: without this every diagram in the
        // chat is drawn in the default hand, whatever its author's style.
        diagramStyle: p.character.diagramStyle,
      } : null,
      // User-controlled characters use the same .character field as LLM characters
      connectionProfile: p.connectionProfile,
      selectedSystemPromptId: p.selectedSystemPromptId ?? null,
      selectedSubpromptIds: p.selectedSubpromptIds ?? [],
    }
  })
}

/** Characters the operator can speak as (the speaker selector's list). */
export function toControlledCharacters(
  participantData: ParticipantData[],
  impersonatingParticipantIds: readonly string[],
): ControlledCharacter[] {
  const result: Array<ControlledCharacter> = []

  for (const p of participantData) {
    const isUserControlled = p.controlledBy === 'user'
    const isImpersonating = impersonatingParticipantIds.includes(p.id)
    if ((isUserControlled || isImpersonating) && p.isActive) {
      const entity = p.character
      if (entity) {
        result.push({
          participantId: p.id,
          characterId: entity.id,
          name: entity.name,
          character: {
            defaultImage: entity.defaultImage,
            avatarUrl: entity.avatarUrl,
          },
        })
      }
    }
  }

  return result
}

/** The seats a model plays now. */
export function toLlmParticipants(participantData: ParticipantData[], impersonatingParticipantIds: readonly string[]) {
  return participantData
    .filter(p => p.type === 'CHARACTER' && p.isActive && p.controlledBy !== 'user' && !impersonatingParticipantIds.includes(p.id))
    .map(p => ({
      id: p.id,
      characterId: p.character?.id || '',
      characterName: p.character?.name || 'Unknown',
      character: p.character ? {
        defaultImage: p.character.defaultImage,
        avatarUrl: p.character.avatarUrl,
      } : null,
    }))
}

/**
 * Whether models play every seat and no person has spoken: a chat with USER
 * messages has a human present even without a seat they play.
 */
export function isAllLLMRoom(participantsAsBase: ChatParticipantBase[], messages: Message[]): boolean {
  if (!isAllLLMChat(participantsAsBase)) return false
  return !messages.some(m => m.role === 'USER')
}
