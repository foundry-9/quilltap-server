/**
 * Which model drafts for a history: the sweep, a close and a standing-facts
 * proposal.
 *
 * The instance setting `history.profileId` names a connection profile. Unset,
 * each chat is drafted by the profile of its first present model seat that
 * still has one, else by the default profile. A chat the Concierge has marked
 * Unmoderated is routed as the Concierge's rules require, through the same
 * uncensored selection and fallback the memory passes use.
 *
 * @module history/route
 */

import { getRepositories } from '@/lib/repositories/factory'
import { InvalidSettingError, getInstanceSettings, getHistorySettings } from '@/lib/instance-settings'
import { selectionFromProfile, resolveUncensoredCheapLLMSelection, type CheapLLMSelection } from '@/lib/llm/cheap-llm'
import { resolveMaxTokens } from '@/lib/llm/model-context-data'
import { shouldUseUncensoredRoute } from '@/lib/concierge/chat-override'
import { resolveConciergeSettings } from '@/lib/concierge/resolver'
import { liveSeatProfileOf } from '@/lib/llm/chat-background-model'
import { pickProfile } from '@/lib/profiles/pick'
import type { UncensoredFallbackOptions } from '@/lib/memory/cheap-llm-tasks/types'
import type { HistorySettings } from '@/lib/schemas/settings.types'
import type { ChatMetadata, ConnectionProfile } from '@/lib/schemas/types'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { isReadFailure } from '@/lib/database/repository-errors'

export interface HistoryRoute {
  selection: CheapLLMSelection
  uncensoredFallback: UncensoredFallbackOptions | null
  maxTokens: number
  profile: ConnectionProfile
}

/** The saved Running Histories setting is damaged, so nobody can say which model drafts. Nothing was drafted. */
export class HistorySettingsDamagedError extends Error {
  constructor() {
    super(
      'The saved Running Histories settings are damaged, so Quilltap cannot tell which model should draft. '
      + 'Open the Running Histories card under Context & Memory in Settings, enter one of its numbers again to save it, and check the drafting profile.',
    )
    this.name = 'HistorySettingsDamagedError'
  }
}

/**
 * The running-history settings for a draft. No default stands in for them:
 * `profileId` may name a model on the operator's own machine, and the default
 * would send the chat to another.
 *
 * @throws HistorySettingsDamagedError when the stored value is damaged
 * @throws RepositoryReadError when it cannot be read
 */
export async function readDraftingSettings(): Promise<HistorySettings> {
  try {
    return await getHistorySettings()
  } catch (error) {
    if (!(error instanceof InvalidSettingError)) throw error
    logger.warn('[History] The running-history settings are damaged; nothing is drafted', { badFields: error.issues })
    throw new HistorySettingsDamagedError()
  }
}

/**
 * Every connection profile, and the one that drafts for a chat, or null when none can: the
 * drafting profile, else the first present model seat's that still exists,
 * else the default.
 */
async function resolveHistoryProfile(
  chat: ChatMetadata | null,
): Promise<{ profile: ConnectionProfile | null; profiles: ConnectionProfile[] }> {
  const settings = await readDraftingSettings()
  const profiles = await getRepositories().connections.findAllOrThrow()
  if (settings.profileId) {
    const chosen = profiles.find(p => p.id === settings.profileId)
    if (chosen) return { profile: chosen, profiles }
    logger.warn('[History] The drafting profile is gone; falling back to the chat\'s own', {
      profileId: settings.profileId,
      chatId: chat?.id ?? null,
    })
  }
  const own = chat ? liveSeatProfileOf(chat, profiles) : null
  return { profile: own ?? pickProfile(profiles, { lastResort: 'none' }), profiles }
}

/** The route a history draft for `chat` takes. Null when there is no profile to draft with. */
export async function resolveHistoryRoute(chat: ChatMetadata | null): Promise<HistoryRoute | null> {
  const { profile, profiles: availableProfiles } = await resolveHistoryProfile(chat)
  if (!profile) return null
  const base = selectionFromProfile(profile, { localBaseUrlFallback: true })
  let selection = base
  let uncensoredFallback: UncensoredFallbackOptions | null = null
  if (chat) {
    try {
      const chatSettings = await getInstanceSettings({ require: ['conciergeSettings'] })
      const uncensoredRoute = shouldUseUncensoredRoute(chat)
      const conciergePolicy = resolveConciergeSettings(chatSettings, chat)
      selection = resolveUncensoredCheapLLMSelection(base, uncensoredRoute, conciergePolicy, availableProfiles)
      uncensoredFallback = { conciergePolicy, availableProfiles, isDangerousChat: uncensoredRoute }
    } catch (error) {
      // Without the settings the chat would go to a model its state does not choose.
      if (isReadFailure(error) || error instanceof InvalidSettingError) throw error
      logger.warn('[History] Could not resolve the Concierge policy; drafting without the uncensored fallback', {
        chatId: chat.id,
        error: getErrorMessage(error),
      })
    }
  }
  logger.debug('[History] Draft route resolved', {
    chatId: chat?.id ?? null,
    profileId: profile.id,
    provider: selection.provider,
    model: selection.modelName,
  })
  return { selection, uncensoredFallback, maxTokens: resolveMaxTokens(profile), profile }
}
