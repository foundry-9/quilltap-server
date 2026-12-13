/**
 * Which connection profile a help character runs on.
 *
 * The one answer for the Help chat's eligibility list, its creation, and the
 * orchestrator at send time, so "eligible" and "what runs" cannot disagree.
 * The order: the character's own default profile when it exists and allows
 * tools; else the profile marked default when it allows tools; else the first
 * profile that allows tools; else none. A help chat always runs in agent mode,
 * so a profile that disallows tools is never picked.
 *
 * The answer is never written back onto the character: a help character with
 * no default profile (the seeded ones have none) follows the instance's
 * profiles as they change.
 *
 * @module services/help-chat/help-profile
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { pickProfile } from '@/lib/profiles/pick'
import { profileAllowsTools } from '@/lib/llm/profile-tools'
import type { ConnectionProfile } from '@/lib/schemas/types'
import type { RepositoryContainer } from '@/lib/repositories/factory'

const logger = createServiceLogger('HelpChatProfile')

/** What the user is told when no profile can run a help character. */
export const NO_HELP_PROFILE_MESSAGE =
  'No connection profile can run the help character. Add a chat connection profile in Settings, or tick "Allow tool use" on one you have, then ask again.'

/** The character fields the pick reads. */
export interface HelpProfileCharacter {
  id: string
  defaultConnectionProfileId?: string | null
}

type HelpProfileCandidate = Pick<ConnectionProfile, 'id' | 'isDefault' | 'allowToolUse'>

/**
 * The profile a help character runs on, from a list already loaded; or null
 * when no profile in the list allows tools.
 */
export function pickHelpCharacterProfile<P extends HelpProfileCandidate>(
  character: HelpProfileCharacter,
  profiles: readonly P[],
): P | null {
  const picked = pickProfile(profiles, {
    preferredId: character.defaultConnectionProfileId ?? null,
    usable: profileAllowsTools,
    lastResort: 'first',
  })
  logger.debug('Help character profile picked', {
    characterId: character.id,
    ownDefaultProfileId: character.defaultConnectionProfileId ?? null,
    pickedProfileId: picked?.id ?? null,
    usedOwnDefault: !!picked && picked.id === character.defaultConnectionProfileId,
    candidates: profiles.length,
  })
  return picked
}

/** Loads the profiles and answers {@link pickHelpCharacterProfile}. */
export async function resolveHelpCharacterProfile(
  repos: Pick<RepositoryContainer, 'connections'>,
  character: HelpProfileCharacter,
): Promise<ConnectionProfile | null> {
  const profiles = await repos.connections.findAll()
  return pickHelpCharacterProfile(character, profiles)
}

/** What {@link resolveHelpParticipantProfile} answers. */
export type HelpParticipantProfile =
  | { ok: true; profile: ConnectionProfile; resolvedAtSend: boolean }
  | { ok: false; reason: 'stored-profile-missing' | 'no-tool-capable-profile' }

/**
 * The profile a help chat participant runs on at send time: the one stored on
 * it, else — for a participant stored with none (chats created before the
 * resolver, or while no profile allowed tools) — the character's pick now.
 * The pick is not written back onto the participant or the character.
 */
export async function resolveHelpParticipantProfile(
  repos: Pick<RepositoryContainer, 'connections'>,
  participant: { id: string; connectionProfileId?: string | null },
  character: HelpProfileCharacter,
): Promise<HelpParticipantProfile> {
  if (participant.connectionProfileId) {
    const stored = await repos.connections.findById(participant.connectionProfileId)
    if (!stored) {
      logger.debug('Help participant stored profile is missing', {
        participantId: participant.id,
        connectionProfileId: participant.connectionProfileId,
      })
      return { ok: false, reason: 'stored-profile-missing' }
    }
    return { ok: true, profile: stored, resolvedAtSend: false }
  }
  const resolved = await resolveHelpCharacterProfile(repos, character)
  logger.debug('Help participant has no stored profile; resolved at send time', {
    participantId: participant.id,
    characterId: character.id,
    resolvedProfileId: resolved?.id ?? null,
  })
  if (!resolved) return { ok: false, reason: 'no-tool-capable-profile' }
  return { ok: true, profile: resolved, resolvedAtSend: true }
}
