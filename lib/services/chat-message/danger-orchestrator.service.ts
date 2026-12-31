/**
 * Chat Message Danger Orchestrator Service
 *
 * Resolves the Concierge policy for the chat, optionally pre-screens the current
 * user message (flagging it when the pre-screen finds it dangerous), and routes to
 * the uncensored desk when the policy says so (an Unmoderated chat routes
 * direct; a Moderated chat's pre-screen flag reroutes when failover is allowed).
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import type { getRepositories } from '@/lib/repositories/factory'
import type { ChatMetadataBase, ConnectionProfile, Character } from '@/lib/schemas/types'
import type { DangerFlag } from '@/lib/schemas/chat.types'
import type { CheapLLMSelection } from '@/lib/llm/cheap-llm'

import { encodeStatusEvent, safeEnqueue } from './streaming.service'
import { resolveConciergeSettings } from '@/lib/concierge/resolver'
import { classifyContent as classifyDangerousContent } from '@/lib/services/dangerous-content/gatekeeper.service'
import { resolveProviderForDangerousContent } from '@/lib/services/dangerous-content/provider-routing.service'
import type { DangerResolutionResult } from './types'
import type { InstanceSettings } from '@/lib/instance-settings'
import { getErrorMessage } from '@/lib/error-utils'

const logger = createServiceLogger('ChatDangerOrchestrator')

export interface ResolveMessageDangerStateOptions {
  repos: ReturnType<typeof getRepositories>
  chatId: string
  userId: string
  chat: ChatMetadataBase
  chatSettings: InstanceSettings | null
  character: Character
  isContinueMode: boolean
  content?: string
  cheapLLMSelection: CheapLLMSelection | null
  connectionProfile: ConnectionProfile
  apiKey: string
  controller: ReadableStreamDefaultController<Uint8Array>
  encoder: TextEncoder
}

/**
 * Resolve dangerous-content flags and provider routing for a message send.
 */
export async function resolveMessageDangerState({
  repos,
  chatId,
  userId,
  chat,
  chatSettings,
  character,
  isContinueMode,
  content,
  cheapLLMSelection,
  connectionProfile,
  apiKey,
  controller,
  encoder,
}: ResolveMessageDangerStateOptions): Promise<DangerResolutionResult> {
  let dangerFlags: DangerFlag[] | undefined
  let effectiveProfile = connectionProfile
  let effectiveApiKey = apiKey

  const conciergePolicy = resolveConciergeSettings(chatSettings, chat)

  logger.debug('[DangerousContent] Resolved Concierge policy for message send', {
    chatId,
    conciergeSource: conciergePolicy.source,
    conciergeState: conciergePolicy.state,
    routeDirect: conciergePolicy.routeDirect,
    preScreen: conciergePolicy.preScreen.enabled,
    scanTextChat: conciergePolicy.preScreen.scanTextChat,
  })

  // Unmoderated chat: straight to the uncensored desk, no pre-screen needed.
  //
  // No per-message flags are written here. The chat's route is already decided
  // by its state, so a badge on every user message would say nothing the
  // header pill and the assistant row's route trail do not already say (the
  // orchestrator tags the turn `routeVia: 'concierge'` when the profile was
  // swapped). `routedDirect` carries the one thing the flags used to carry for
  // the failover service: this turn's content is headed for the uncensored
  // desk, so an empty body reads as a refusal and a stand-in must be cleared
  // for it.
  if (conciergePolicy.routeDirect && !isContinueMode && content) {
    if (!effectiveProfile.isDangerousCompatible) {
      const routeResult = await resolveProviderForDangerousContent(
        effectiveProfile,
        effectiveApiKey,
        conciergePolicy,
        userId
      )

      if (routeResult.rerouted) {
        effectiveProfile = routeResult.connectionProfile
        effectiveApiKey = routeResult.apiKey

        logger.info('[DangerousContent] Rerouted to uncensored provider (Unmoderated chat)', {
          chatId,
          originalProfile: connectionProfile.name,
          uncensoredProfile: routeResult.connectionProfile.name,
        })
      } else {
        logger.debug('[DangerousContent] Unmoderated chat not rerouted', {
          chatId,
          reason: routeResult.reason,
        })
      }
    } else {
      logger.debug('[DangerousContent] Unmoderated chat already on an uncensored-compatible profile', {
        chatId,
        profile: effectiveProfile.name,
      })
    }

    return {
      conciergePolicy,
      dangerFlags: undefined,
      routedDirect: true,
      effectiveProfile,
      effectiveApiKey,
    }
  }

  if (conciergePolicy.preScreen.enabled && conciergePolicy.preScreen.scanTextChat && !isContinueMode && content && cheapLLMSelection) {
    try {
      safeEnqueue(controller, encodeStatusEvent(encoder, {
        stage: 'classifying',
        message: 'Checking content...',
        characterName: character.name,
        characterId: character.id,
      }))

      const classificationResult = await classifyDangerousContent(
        content,
        cheapLLMSelection,
        userId,
        conciergePolicy,
        chatId
      )

      if (classificationResult.verdict === 'unknown') {
        logger.warn('[DangerousContent] The message could not be classified; it goes on as unflagged', {
          chatId,
          why: classificationResult.why,
        })
      } else if (classificationResult.verdict === 'flagged') {
        dangerFlags = classificationResult.categories.map(cat => ({
          category: cat.category,
          score: cat.score,
          userOverridden: false,
          wasRerouted: false,
        }))

        logger.info('[DangerousContent] User message classified as dangerous', {
          chatId,
          score: classificationResult.score,
          categories: classificationResult.categories.map(c => c.category),
          conciergeSource: conciergePolicy.source,
        })

        if (conciergePolicy.failoverAllowed) {
          if (!effectiveProfile.isDangerousCompatible) {
            safeEnqueue(controller, encodeStatusEvent(encoder, {
              stage: 'rerouting',
              message: 'Routing to uncensored provider...',
              characterName: character.name,
              characterId: character.id,
            }))

            const routeResult = await resolveProviderForDangerousContent(
              effectiveProfile,
              effectiveApiKey,
              conciergePolicy,
              userId
            )

            if (routeResult.rerouted) {
              effectiveProfile = routeResult.connectionProfile
              effectiveApiKey = routeResult.apiKey
              dangerFlags = markFlagsAsRerouted(dangerFlags, routeResult.connectionProfile.provider, routeResult.connectionProfile.modelName)

              logger.info('[DangerousContent] Rerouted to uncensored provider', {
                chatId,
                originalProfile: connectionProfile.name,
                uncensoredProfile: routeResult.connectionProfile.name,
                reason: routeResult.reason,
              })
            } else {
              logger.warn('[DangerousContent] No uncensored provider available, using original', {
                chatId,
                reason: routeResult.reason,
              })
            }
          }
        }

        if (classificationResult.usage) {
          const classificationEvent = {
            id: crypto.randomUUID(),
            type: 'system' as const,
            systemEventType: 'DANGER_CLASSIFICATION' as const,
            description: `Content classified: score ${classificationResult.score.toFixed(2)}, categories: ${classificationResult.categories.map(c => c.category).join(', ')}`,
            promptTokens: classificationResult.usage.promptTokens,
            completionTokens: classificationResult.usage.completionTokens,
            totalTokens: classificationResult.usage.totalTokens,
            provider: cheapLLMSelection.provider,
            modelName: cheapLLMSelection.modelName,
            createdAt: new Date().toISOString(),
          }
          await repos.chats.addMessage(chatId, classificationEvent)
        }
      }
    } catch (error) {
      logger.error('[DangerousContent] Classification failed, continuing with original provider', {
        chatId,
        error: getErrorMessage(error),
      })
    }
  }

  return {
    conciergePolicy,
    dangerFlags,
    routedDirect: false,
    effectiveProfile,
    effectiveApiKey,
  }
}

function markFlagsAsRerouted(
  flags: DangerFlag[],
  reroutedProvider: string,
  reroutedModel: string
): DangerFlag[] {
  return flags.map(flag => ({
    ...flag,
    wasRerouted: true,
    reroutedProvider,
    reroutedModel,
  }))
}
