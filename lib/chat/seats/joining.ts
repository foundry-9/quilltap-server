/**
 * What is settled about a character before it takes a seat in a chat, whether
 * the seat is new, comes back, or comes in by a merge: that the character can
 * be seated at all, and which connection profile the seat gets.
 *
 * Both answer before anything is written, so a caller asks them before it does
 * something that cannot be undone, such as converting an autonomous room (#688).
 *
 * Server-only.
 *
 * @module chat/seats/joining
 */

import { logger } from '@/lib/logger'
import type { RepositoryContainer } from '@/lib/repositories/factory'
import type { Character } from '@/lib/schemas/types'

/** Why a character gets no seat, as the route answers it. */
export type SeatRefusal = { error: string; status: 400 | 404 | 409; code?: 'CHARACTER_ARCHIVED' }

/**
 * The character about to take a seat, or why it cannot: it is not there, or it
 * is archived. The turn order passes over an archived character, so its seat
 * would be welcomed, dressed and drawn, and never speak.
 */
export async function loadJoiningCharacter(
  characterId: string,
  repos: RepositoryContainer,
): Promise<{ character: Character } | SeatRefusal> {
  const character = await repos.characters.findById(characterId)
  if (!character) {
    logger.debug('[Seats] No seat for an unknown character', { characterId })
    return { error: 'Character not found', status: 404 }
  }
  if (character.archivedAt) {
    logger.debug('[Seats] No seat for an archived character', { characterId, archivedAt: character.archivedAt })
    return {
      error: `${character.name} is archived. Restore the character before adding them to a chat.`,
      status: 409,
      code: 'CHARACTER_ARCHIVED',
    }
  }
  return { character }
}

/**
 * `requestedId` when that profile is still there; otherwise the default
 * profile, else the first. Null when there is none at all.
 */
export async function liveProfileOrDefault(
  requestedId: string | null | undefined,
  repos: RepositoryContainer,
): Promise<string | null> {
  if (requestedId && (await repos.connections.findById(requestedId))) return requestedId
  const fallback = (await repos.connections.findDefault()) ?? (await repos.connections.findAll())[0] ?? null
  const seen = { requestedProfileId: requestedId ?? null, fallbackProfileId: fallback?.id ?? null, fallbackProfileName: fallback?.name }
  if (requestedId) logger.warn('[Seats] The connection profile is gone; using the fallback', seen)
  else logger.info('[Seats] No connection profile named; using the fallback', seen)
  return fallback?.id ?? null
}

/**
 * The connection profile a seat gets. One the model plays needs a profile that
 * is there ({@link liveProfileOrDefault}), and is refused when there is none.
 * One the operator plays needs none, and does not keep a deleted one.
 */
export async function resolveSeatProfile(
  controlledBy: 'user' | 'llm',
  requestedId: string | null | undefined,
  repos: RepositoryContainer,
): Promise<{ connectionProfileId: string | null } | SeatRefusal> {
  if (controlledBy === 'user') {
    const kept = requestedId && (await repos.connections.findById(requestedId)) ? requestedId : null
    logger.debug('[Seats] Profile of a seat the operator plays', { requestedProfileId: requestedId ?? null, kept: kept !== null })
    return { connectionProfileId: kept }
  }
  const connectionProfileId = await liveProfileOrDefault(requestedId, repos)
  if (connectionProfileId) return { connectionProfileId }
  return requestedId
    ? { error: 'Connection profile not found and no fallback profile available', status: 404 }
    : { error: 'connectionProfileId is required for LLM-controlled CHARACTER participants', status: 400 }
}
