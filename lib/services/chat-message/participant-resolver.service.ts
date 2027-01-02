/**
 * Participant Resolver Service
 *
 * Handles resolution of responding participants in chat messages,
 * including character lookup and connection profile resolution.
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { resolveConnectionProfile } from '@/lib/chat/connection-resolver'
import {
  findActiveUserParticipant,
  isMultiCharacterChat,
  getActiveCharacterParticipants,
  selectNextSpeaker,
  calculateTurnStateFromHistory,
  resolveCycleOrder,
  isUserDrivenSeat,
  getPresentCharacterSeats,
  loadRoomCharacters,
} from '@/lib/chat/turn-manager'
import type { getRepositories } from '@/lib/repositories/factory'
import type {
  ChatMetadataBase,
  ChatParticipantBase,
  Character,
  ConnectionProfile,
  MessageEvent,
} from '@/lib/schemas/types'
import { isParticipantPresent } from '@/lib/schemas/chat.types'
import { CharacterArchivedError } from '@/lib/database/repositories/characters.repository'
import { readOr } from '@/lib/database/repositories/read-or'
import { resolveTurnProfileKey } from '@/lib/services/api-key.service'

const logger = createServiceLogger('ParticipantResolverService')

/**
 * Result of participant resolution
 */
export interface ParticipantResolutionResult {
  /** The character participant who will respond */
  characterParticipant: ChatParticipantBase
  /** The character data */
  character: Character
  /** The connection profile to use */
  connectionProfile: ConnectionProfile
  /** Decrypted API key; empty for a keyless provider, and when {@link apiKeyFailure} says why there is none */
  apiKey: string
  /**
   * Why the profile has no key to send, for the person, or null. Told and not
   * thrown: a held post is recorded, a stand-in may answer, and a swipe on
   * another profile is written, whatever became of this one's key
   * (`resolveTurnApiKey`).
   */
  apiKeyFailure: string | null
  /** Image profile ID if configured */
  imageProfileId: string | null
  /** The user participant (user-controlled character) */
  userParticipant: ChatParticipantBase | null
  /** User participant ID */
  userParticipantId: string | null
  /** Whether this is a multi-character chat */
  isMultiCharacter: boolean
}

/**
 * All participant data for multi-character chats
 */
export interface AllParticipantsData {
  /** Map of character IDs to Character data */
  participantCharacters: Map<string, Character>
}

/** Why a send or a summons draws no model reply: the floor is the operator's. */
export interface OperatorFloor {
  /**
   * `no-model-seat`: every present character is one the operator plays.
   * `operator-seat`: the seat named to answer is one the operator plays.
   */
  reason: 'no-model-seat' | 'operator-seat'
  /** The operator's seat that was named to answer, when one was. */
  seatId: string | null
}

/**
 * Decide whether the model has anybody to answer as (pure).
 *
 * A seat the operator plays — their own, or one they have taken over
 * (`isUserDrivenSeat`, which reads the impersonation overlay) — is never
 * voiced by the model on a send or a summons. When the seat named to answer is
 * such a seat, or nobody is named and no present seat is the model's, the
 * answer is an `OperatorFloor` and the turn path records the post (if there is
 * one) and stops: `resolveRespondingParticipant` is not called (#672).
 *
 * A room with no present character at all is not this case; the resolver
 * reports it as the error it is.
 */
export function resolveOperatorFloor(
  chat: Pick<ChatMetadataBase, 'participants' | 'impersonatingParticipantIds'>,
  requestedRespondingParticipantId?: string
): OperatorFloor | null {
  const presentSeats = getPresentCharacterSeats(chat.participants)
  if (presentSeats.length === 0) return null

  const requested = requestedRespondingParticipantId
    ? presentSeats.find(p => p.id === requestedRespondingParticipantId)
    : undefined
  if (requested) {
    return isUserDrivenSeat(requested, chat.impersonatingParticipantIds)
      ? { reason: 'operator-seat', seatId: requested.id }
      : null
  }

  const hasModelSeat = presentSeats.some(
    p => !isUserDrivenSeat(p, chat.impersonatingParticipantIds)
  )
  return hasModelSeat ? null : { reason: 'no-model-seat', seatId: null }
}

/**
 * Resolve the responding participant for a chat message
 */
export async function resolveRespondingParticipant(
  repos: ReturnType<typeof getRepositories>,
  chat: ChatMetadataBase,
  requestedRespondingParticipantId?: string,
  isContinueMode: boolean = false,
  activeUserParticipantId?: string | null
): Promise<ParticipantResolutionResult> {

  // Get user participant (user-controlled character) for turn management.
  // Honor the human's "Speaking As" selection so typed messages are attributed
  // to the chosen character, not merely the first user-controlled participant.
  const userParticipant = findActiveUserParticipant(
    chat.participants,
    activeUserParticipantId,
    chat.impersonatingParticipantIds,
  )
  const userParticipantId = userParticipant?.id ?? null

  // Get character participant - use specified participant for continue mode, otherwise first active character
  const presentSeats = getPresentCharacterSeats(chat.participants)
  let characterParticipant: ChatParticipantBase | undefined

  if (requestedRespondingParticipantId) {
    // Continue mode with specific participant requested - find them
    characterParticipant = presentSeats.find(p => p.id === requestedRespondingParticipantId)
    if (!characterParticipant) {
      if (isContinueMode) {
        // During continue mode (including chained turns), a mismatched participant
        // is worse than an error — it would save content under the wrong character.
        // Throw so the chain loop can handle it gracefully.
        logger.error('Requested responding participant not found or inactive during continue mode', {
          chatId: chat.id,
          requestedParticipantId: requestedRespondingParticipantId,
          activeParticipants: chat.participants
            .filter(p => p.type === 'CHARACTER' && isParticipantPresent(p.status))
            .map(p => ({ id: p.id, characterId: p.characterId })),
        })
        throw new Error(
          `Requested participant ${requestedRespondingParticipantId} not found or inactive in chat ${chat.id}`
        )
      }

      logger.warn('Requested responding participant not found or inactive, falling back', {
        chatId: chat.id,
        requestedParticipantId: requestedRespondingParticipantId,
      })
      // Fall back to the first present character the model voices (only for
      // non-continue mode); a seat the operator plays is the last resort.
      characterParticipant = presentSeats.find(
        p => !isUserDrivenSeat(p, chat.impersonatingParticipantIds)
      ) ?? presentSeats[0]
    }
  } else {
    // Normal mode or continue mode without specific participant — pick the
    // next LLM responder by weighted talkativeness. Excludes user-driven seats
    // from the candidate set (those wait for the human to type) — both genuine
    // owner seats and seats the human is impersonating this session (Bug 44:
    // impersonation is an overlay, `controlledBy` stays `'llm'`, so an
    // impersonated seat must be excluded via the overlay, not the column) — and
    // respects the persisted `spokenThisCycleParticipantIds` so the cycle is
    // preserved across turns.
    const llmCandidates = presentSeats.filter(
      p => !isUserDrivenSeat(p, chat.impersonatingParticipantIds)
    )

    if (llmCandidates.length === 0) {
      // Every present character is one the operator plays. A send or a
      // summons never gets here — `resolveOperatorFloor` stops it first
      // (#672). What does is regenerating an old line that recorded no seat:
      // the operator asked for that line again, so the first present character
      // writes it.
      logger.debug('No model-voiced seat present; using the first present character', {
        chatId: chat.id,
        participantId: presentSeats[0]?.id,
      })
      characterParticipant = presentSeats[0]
    } else if (llmCandidates.length === 1) {
      characterParticipant = llmCandidates[0]
    } else {
      // Build characters map (talkativeness lives on the character record).
      // Built over the WHOLE room, not just `llmCandidates`: the draw below is a
      // rotation of every seat, so a user-driven seat's talkativeness has to be
      // visible to it. The pick itself stays LLM-only via the argument to
      // `selectNextSpeaker`.
      const charactersMap = await loadRoomCharacters(repos, chat.participants)

      const messages = await repos.chats.getMessages(chat.id)
      const messageEvents = messages.filter(
        (m): m is typeof m & { type: 'message' } => m.type === 'message'
      ) as unknown as MessageEvent[]

      const turnState = calculateTurnStateFromHistory({
        messages: messageEvents,
        participants: chat.participants,
        userParticipantId,
        spokenThisCycleParticipantIds: chat.spokenThisCycleParticipantIds,
        cycleOrderParticipantIds: chat.cycleOrderParticipantIds,
      })

      // Draw over the WHOLE room (user seats hold places in a rotation), then
      // pick the earliest LLM seat in it below — the human's own seats are
      // simply passed over when the question is "who answers this post".
      turnState.cycleOrder = await resolveCycleOrder(
        repos,
        { id: chat.id, participants: chat.participants },
        charactersMap,
        turnState,
      )

      const selection = selectNextSpeaker(
        llmCandidates,
        charactersMap,
        turnState,
        userParticipantId,
        chat.impersonatingParticipantIds,
      )

      if (selection.nextSpeakerId) {
        characterParticipant = chat.participants.find(p => p.id === selection.nextSpeakerId)
      }

      // Defensive fallback if selection somehow yielded nothing.
      if (!characterParticipant) {
        characterParticipant = llmCandidates[0]
      }

      logger.info('Picked first responder via weighted selection', {
        chatId: chat.id,
        participantId: characterParticipant.id,
        reason: selection.reason,
        cycleComplete: selection.cycleComplete,
      })
    }
  }

  if (!characterParticipant?.characterId) {
    throw new Error('No active character in chat')
  }

  // Get character
  const character = await repos.characters.findById(characterParticipant.characterId)
  if (!character) {
    throw new Error('Character not found')
  }
  if (character.archivedAt) {
    throw new CharacterArchivedError(character.id)
  }

  logger.info('Selected responding character', {
    chatId: chat.id,
    participantId: characterParticipant.id,
    characterId: characterParticipant.characterId,
    characterName: character.name,
    isContinueMode,
    requestedParticipantId: requestedRespondingParticipantId,
  })

  // Resolve connection profile using fallback chain
  let resolvedConnectionProfileId: string
  try {
    resolvedConnectionProfileId = resolveConnectionProfile(characterParticipant, character)
  } catch {
    logger.error('Failed to resolve connection profile', {
      participantId: characterParticipant.id,
      characterId: character.id,
      characterName: character.name,
    })
    throw new Error('No connection profile configured for character')
  }

  // Get connection profile with API key
  const connectionProfile = await repos.connections.findById(resolvedConnectionProfileId)
  if (!connectionProfile) {
    throw new Error('Connection profile not found')
  }

  const key = await resolveTurnProfileKey(repos, connectionProfile)
  const apiKey = key.ok ? key.apiKey : ''
  const apiKeyFailure = key.ok ? null : key.message

  // Get image profile from the chat level (shared by all participants)
  const imageProfileId = chat.imageProfileId || null

  // Detect if this is a multi-character chat
  const isMultiCharacter = isMultiCharacterChat(chat.participants)

  return {
    characterParticipant,
    character,
    connectionProfile,
    apiKey,
    apiKeyFailure,
    imageProfileId,
    userParticipant,
    userParticipantId,
    isMultiCharacter,
  }
}

/**
 * Load all participant data for multi-character chats
 */
export async function loadAllParticipantData(
  repos: ReturnType<typeof getRepositories>,
  chat: ChatMetadataBase,
  primaryCharacter: Character
): Promise<AllParticipantsData> {

  // The same room map the turn paths build, for the same reason it is batched:
  // one vault overlay for the whole cast instead of one per seat. The responding
  // character is seeded from the copy already loaded rather than re-read.
  //
  // A character whose vault is unreadable is absent from the map rather than
  // throwing the turn, which is the policy the rest of the per-turn context path
  // already follows (see `findNamesByIds`): a shelved vault costs the prompt that
  // character's contribution, not the whole reply. Every consumer of this map
  // looks its entries up defensively.
  const participantCharacters = await loadRoomCharacters(repos, chat.participants, {
    preloaded: [primaryCharacter],
  })

  return { participantCharacters }
}


/**
 * Get the roleplay template a chat runs on.
 *
 * The chat's own `roleplayTemplateId` is the whole answer: a null means "No
 * Template", whether the operator chose it or the chat never had one. The
 * project and global defaults are applied once, when a chat is created
 * (`lib/chat/opening/defaults.ts`) or imported, never on a reply — inheriting
 * on null here overwrote an explicit "No Template" on the next turn (#368).
 */
export async function getRoleplayTemplate(
  repos: ReturnType<typeof getRepositories>,
  chat: ChatMetadataBase,
): Promise<{ systemPrompt: string } | null> {
  if (!chat.roleplayTemplateId) {
    return null
  }

  const { roleplayTemplateId } = chat
  const roleplayTemplate = await readOr(
    null, () => repos.roleplayTemplates.findById(roleplayTemplateId), 'the turn goes on without its roleplay template',
  )
  if (!roleplayTemplate) {
    logger.debug('Chat points at a roleplay template that is not there, or cannot be read', {
      chatId: chat.id,
      roleplayTemplateId,
    })
    return null
  }

  return { systemPrompt: roleplayTemplate.systemPrompt }
}

export { getActiveCharacterParticipants }
