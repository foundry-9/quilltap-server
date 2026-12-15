/**
 * Which model drafts for a history: the sweep, a close and a standing-facts
 * proposal.
 *
 * The instance setting `history.profileId` names a connection profile. Unset,
 * each chat is drafted by its own main profile (an LLM seat's profile, the one
 * the chat's own extraction runs on). A chat the Concierge has marked
 * Unmoderated is routed as the Concierge's rules require, through the same
 * uncensored selection and fallback the memory passes use.
 *
 * @module history/route
 */

import { getRepositories } from '@/lib/repositories/factory'
import { getInstanceSettings, getHistorySettings } from '@/lib/instance-settings'
import { selectionFromProfile, resolveUncensoredCheapLLMSelection, type CheapLLMSelection } from '@/lib/llm/cheap-llm'
import { resolveMaxTokens } from '@/lib/llm/model-context-data'
import { shouldUseUncensoredRoute } from '@/lib/concierge/chat-override'
import { resolveConciergeSettings } from '@/lib/concierge/resolver'
import { pickExtractionConnectionProfileId } from '@/lib/memory/extraction/context'
import type { UncensoredFallbackOptions } from '@/lib/memory/cheap-llm-tasks/types'
import type { ChatMetadata, ConnectionProfile } from '@/lib/schemas/types'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'

export interface HistoryRoute {
  selection: CheapLLMSelection
  uncensoredFallback: UncensoredFallbackOptions | null
  maxTokens: number
  profile: ConnectionProfile
}

/** The connection profile that drafts for a chat, or null when none can. */
export async function resolveHistoryProfile(chat: ChatMetadata | null): Promise<ConnectionProfile | null> {
  const repos = getRepositories()
  const settings = await getHistorySettings()
  if (settings.profileId) {
    const chosen = await repos.connections.findById(settings.profileId)
    if (chosen) return chosen
    logger.warn('[History] The drafting profile is gone; falling back to the chat\'s own', {
      profileId: settings.profileId,
      chatId: chat?.id ?? null,
    })
  }
  const ownId = chat ? pickExtractionConnectionProfileId(chat) : null
  if (ownId) {
    const own = await repos.connections.findById(ownId)
    if (own) return own
  }
  return (await repos.connections.findDefault()) ?? null
}

/** The route a history draft for `chat` takes. Null when there is no profile to draft with. */
export async function resolveHistoryRoute(chat: ChatMetadata | null): Promise<HistoryRoute | null> {
  const profile = await resolveHistoryProfile(chat)
  if (!profile) return null
  const base = selectionFromProfile(profile, { localBaseUrlFallback: true })
  let selection = base
  let uncensoredFallback: UncensoredFallbackOptions | null = null
  if (chat) {
    try {
      const [chatSettings, availableProfiles] = await Promise.all([
        getInstanceSettings(),
        getRepositories().connections.findAll(),
      ])
      const uncensoredRoute = shouldUseUncensoredRoute(chat)
      const conciergePolicy = resolveConciergeSettings(chatSettings, chat)
      selection = resolveUncensoredCheapLLMSelection(base, uncensoredRoute, conciergePolicy, availableProfiles)
      uncensoredFallback = { conciergePolicy, availableProfiles, isDangerousChat: uncensoredRoute }
    } catch (error) {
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
