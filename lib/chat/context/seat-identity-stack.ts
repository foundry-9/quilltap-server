/**
 * A seat's identity stack, built from what is stored now: the character, the
 * seat's chosen prompt and subprompts, the scene, and the operator's character
 * as the room is told of it. Nothing keeps a copy, so an edit of any of them is
 * in the seat's next prompt.
 *
 * `{{user}}` and `{{persona}}` are the chat's first operator seat
 * (`loadUserBinding`), not whoever the operator speaks as this turn: every seat
 * gets the same binding, and a switch does not move the cacheable prefix.
 *
 * @module chat/context/seat-identity-stack
 */

import { loadUserBinding } from '@/lib/characters/outward'
import { nameOfSeatNow } from '@/lib/chat/speaker-names'
import { logger } from '@/lib/logger'
import { isParticipantPresent } from '@/lib/schemas/participant-seats'
import type { Character, ChatMetadataBase, ChatParticipantBase } from '@/lib/schemas/types'
import { resolveSelectedSubprompts } from '@/lib/subprompts/subprompts'
import { buildIdentityStack } from './system-prompt-builder'

/**
 * The operator's character as the room is told of it, or null when they play
 * nobody. One whose vault cannot be read is not in the cast: the row still has
 * the name, and only the description is lost, as in `resolveUserIdentity`.
 */
async function operatorCharacter(
  chat: ChatMetadataBase,
  characters: ReadonlyMap<string, Character>,
): Promise<{ name: string; description: string } | null> {
  const binding = await loadUserBinding(chat, { characters })
  if (binding) return { name: binding.name, description: binding.description }
  const played = chat.participants.filter((p) => p.type === 'CHARACTER' && p.controlledBy === 'user' && p.characterId)
  const seat = played.find((p) => isParticipantPresent(p.status)) ?? played[0]
  if (!seat) return null
  const name = await nameOfSeatNow(chat, seat.id)
  logger.debug('[SeatIdentityStack] The operator is told of by the name of their seat alone', {
    chatId: chat.id,
    operatorSeatId: seat.id,
    named: name !== undefined,
  })
  return name ? { name, description: '' } : null
}

/**
 * @param given the seat's character, and any others the caller holds (by id);
 *   the rest of the room is read
 * @throws RepositoryReadError when the room cannot be read: a prompt without the
 *   binding would call the operator's character by the wrong name
 */
export async function seatIdentityStack(
  chat: ChatMetadataBase,
  seat: ChatParticipantBase,
  given: { character: Character; characters?: ReadonlyMap<string, Character> },
): Promise<string> {
  const { character } = given
  const characters = new Map(given.characters).set(character.id, character)
  const [userCharacter, subprompts] = await Promise.all([
    operatorCharacter(chat, characters),
    resolveSelectedSubprompts(character.id, seat.selectedSubpromptIds ?? []),
  ])
  const stack = buildIdentityStack({
    character,
    userCharacter,
    selectedSystemPromptId: seat.selectedSystemPromptId ?? null,
    scenarioText: chat.scenarioText ?? null,
    subprompts,
  })
  logger.debug('[SeatIdentityStack] Built', {
    chatId: chat.id,
    participantId: seat.id,
    characterId: character.id,
    operatorNamed: userCharacter !== null,
    subprompts: subprompts.length,
    length: stack.length,
  })
  return stack
}
