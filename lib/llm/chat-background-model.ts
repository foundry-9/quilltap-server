/**
 * The model that background work on one chat runs on: naming it, rebuilding its
 * summary, reading its memories again, replaying its recall, classifying it.
 *
 * Two questions, each with one answer:
 *
 * - **Which connection profile is the work anchored on?** The first present
 *   model seat, in seat order, whose profile still exists; then the default
 *   profile; then the first ({@link anchorProfileFor}). A profile a seat names
 *   may have been deleted: deleting one clears no seats.
 * - **Which model does it call?** What the Cheap LLM settings choose for that
 *   anchor, and the uncensored desk for an Unmoderated chat, where the purpose
 *   takes it ({@link TAKES_UNCENSORED_ROUTE}).
 *
 * A profile that could not be read is never taken for one that is gone, and a
 * damaged setting is never replaced by its default: both throw. So a caller
 * asks before it clears or withdraws anything.
 *
 * @module llm/chat-background-model
 */

import { shouldUseUncensoredRoute } from '@/lib/concierge/chat-override'
import { resolveConciergeSettings } from '@/lib/concierge/resolver'
import { MODEL_ROUTE_PREFERENCES, getInstanceSettings, type InstanceSettings } from '@/lib/instance-settings'
import {
  buildCheapLLMConfig,
  getCheapLLMProvider,
  resolveUncensoredCheapLLMSelection,
  type CheapLLMSelection,
} from '@/lib/llm/cheap-llm'
import { logger } from '@/lib/logger'
import { pickProfile } from '@/lib/profiles/pick'
import { getRepositories } from '@/lib/repositories/factory'
import { presentCharacterSeats } from '@/lib/schemas/participant-seats'
import type { ChatMetadata, ConnectionProfile } from '@/lib/schemas/types'

/** What the model is wanted for. */
export type ChatJobPurpose = 'title' | 'summary' | 'extraction' | 'recall-replay' | 'danger-classification'

/**
 * Whether work of this kind goes to the uncensored desk in an Unmoderated chat.
 * The danger classifier never does: it asks whether the chat should go there.
 */
const TAKES_UNCENSORED_ROUTE: Readonly<Record<ChatJobPurpose, boolean>> = {
  title: true,
  summary: true,
  extraction: true,
  'recall-replay': true,
  'danger-classification': false,
}

/** What the resolver reads of a chat. */
type ChatForBackgroundModel =
  Pick<ChatMetadata, 'participants'> & Partial<Pick<ChatMetadata, 'id' | 'chatType' | 'conciergeMode'>>

export type ChatBackgroundModel =
  | {
      ok: true
      /** The profile the work is anchored on: what a job's `connectionProfileId` names. */
      anchor: ConnectionProfile
      selection: CheapLLMSelection
      /** The chat's route is the uncensored desk. With nobody at the desk, `selection` is the ordinary one. */
      uncensored: boolean
      /** The settings the choice was made by, the two that choose the model known to be sound. */
      settings: InstanceSettings
    }
  | { ok: false; code: 'NO_PROFILE'; message: string }

/** The live profile of the first present model seat that has one, or null. */
export function liveSeatProfileOf(
  chat: Pick<ChatMetadata, 'participants'>,
  profiles: readonly ConnectionProfile[],
): ConnectionProfile | null {
  for (const seat of presentCharacterSeats(chat)) {
    if (seat.controlledBy === 'user' || !seat.connectionProfileId) continue
    const profile = profiles.find((p) => p.id === seat.connectionProfileId)
    if (profile) return profile
  }
  return null
}

/**
 * The profile work on a chat is anchored on, out of every profile there is.
 * Null only when there are none. For a caller that goes through many chats and
 * reads the profiles once; the read must be a strict one.
 */
export function anchorProfileFor(
  chat: Pick<ChatMetadata, 'participants'>,
  profiles: readonly ConnectionProfile[],
): ConnectionProfile | null {
  return liveSeatProfileOf(chat, profiles) ?? pickProfile(profiles, { lastResort: 'first' })
}

/**
 * The anchor and the model for one piece of background work on a chat.
 * `preferredProfileId` is the profile a queued job was given; it is the anchor
 * while it exists.
 *
 * @throws RepositoryReadError when the settings or the profiles cannot be read
 * @throws InvalidSettingError when the Cheap LLM or the Concierge settings are damaged
 */
export async function resolveChatBackgroundModel(
  chat: ChatForBackgroundModel,
  purpose: ChatJobPurpose,
  { preferredProfileId = null }: { preferredProfileId?: string | null } = {},
): Promise<ChatBackgroundModel> {
  const settings = await getInstanceSettings({ require: MODEL_ROUTE_PREFERENCES })
  const profiles = await getRepositories().connections.findAllOrThrow()

  const preferred = preferredProfileId ? profiles.find((p) => p.id === preferredProfileId) : undefined
  const anchor = preferred ?? anchorProfileFor(chat, profiles)
  if (!anchor) {
    logger.debug('[ChatBackgroundModel] There is no connection profile', { chatId: chat.id ?? null, purpose })
    return { ok: false, code: 'NO_PROFILE', message: 'No connection profiles available' }
  }

  let selection = getCheapLLMProvider(anchor, buildCheapLLMConfig(settings), profiles)
  const policy = resolveConciergeSettings(settings, chat)
  const uncensored = TAKES_UNCENSORED_ROUTE[purpose] && shouldUseUncensoredRoute(chat) && policy.routeDirect
  if (uncensored) selection = resolveUncensoredCheapLLMSelection(selection, true, policy, profiles)

  logger.debug('[ChatBackgroundModel] Resolved', {
    chatId: chat.id ?? null,
    purpose,
    anchorProfileId: anchor.id,
    preferredProfileGone: preferredProfileId !== null && !preferred,
    connectionProfileId: selection.connectionProfileId ?? null,
    provider: selection.provider,
    model: selection.modelName,
    uncensored,
  })
  return { ok: true, anchor, selection, uncensored, settings }
}
