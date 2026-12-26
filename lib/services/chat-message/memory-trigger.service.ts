/**
 * Memory Trigger Service
 *
 * Per-turn extraction trigger plus the post-finalizer fan-out
 * (context-summary check, danger classification, scene-state tracking,
 * conversation render) that has always been keyed off chat turns.
 *
 * Memory extraction runs once per closed turn — the finalizer calls
 * `triggerTurnMemoryExtraction` when `turnInfo.isUsersTurn === true` on the
 * line it saved, and `executeTurnChain` calls it when a chain ends with a
 * saved line the finalizer did not cover (a pass, a stop, a yield, a cap or an
 * error came after it). The trigger
 * resolves the turn opener (the most recent non-system USER message),
 * enqueues a single MEMORY_EXTRACTION job keyed on
 * (chatId, turnOpenerMessageId), and lets the queue dedupe handle re-fires
 * within the same turn: a waiting job covers them, and a line spoken while the
 * job runs gets a follow-up that reads only the new lines.
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { checkAndGenerateSummaryIfNeeded } from '@/lib/chat/context-summary'
import { resolveConciergeSettings } from '@/lib/concierge/resolver'
import { isClassifierOnDuty } from '@/lib/concierge/chat-override'
import {
  enqueueChatDangerClassification,
  enqueueSceneStateTracking,
  enqueueConversationRender,
  enqueueMemoryExtraction,
} from '@/lib/background-jobs/queue-service'
import { findAutonomousTurnAnchorMessageId, findTurnOpenerMessageId } from './turn-transcript'
import type { getRepositories } from '@/lib/repositories/factory'
import type { ConnectionProfile, MessageEvent, CheapLLMSettings } from '@/lib/schemas/types'
import { getInstanceSettings } from '@/lib/instance-settings'
import { runDetached } from '@/lib/process/stoppable-runs'

const logger = createServiceLogger('MemoryTriggerService')

/**
 * What the post-turn triggers need from the user's settings. Each job that
 * runs resolves the chat's Concierge state for itself (the extraction context
 * does it once per unit of work), so nothing Concierge-shaped rides here.
 */
export interface MemoryChatSettings {
  cheapLLMSettings?: CheapLLMSettings
}

/**
 * Enqueue a per-turn memory extraction job for the closed turn.
 *
 * Caller must verify that nobody else will speak in this stream before the
 * user does. A turn that goes on later (a stopped room resumed) is asked for
 * again: the chat's `turn` cursor keeps lines already read from being read twice.
 *
 * The trigger pulls current chat history to find the turn opener (the
 * most recent non-system USER message). When no qualifying user message
 * exists (greeting-only chats, fresh chats), the trigger still enqueues
 * a job with `turnOpenerMessageId: null` so self-pass extraction still
 * runs against the assistant tail. For autonomous chats — which never
 * have a USER opener — the latest non-system ASSISTANT message ID is
 * passed as the dedupe anchor so successive triggers enqueue distinct
 * jobs instead of collapsing into a single (chatId, null) row.
 */
export async function triggerTurnMemoryExtraction(
  repos: ReturnType<typeof getRepositories>,
  options: {
    chatId: string
    userId: string
    connectionProfile: ConnectionProfile
    chatSettings: MemoryChatSettings
  },
): Promise<void> {
  try {
    if (!options.chatSettings.cheapLLMSettings) {
      return
    }

    const messages = await repos.chats.getMessages(options.chatId)
    const messageEvents = messages.filter(
      (m): m is MessageEvent => m.type === 'message',
    ) as unknown as MessageEvent[]

    const turnOpenerMessageId = findTurnOpenerMessageId(messageEvents)

    const extractionAnchorMessageId =
      turnOpenerMessageId === null ? findAutonomousTurnAnchorMessageId(messageEvents) : null

    await enqueueMemoryExtraction({
      chatId: options.chatId,
      turnOpenerMessageId,
      extractionAnchorMessageId,
      connectionProfileId: options.connectionProfile.id,
    })
  } catch (error) {
    logger.error('Failed to enqueue per-turn memory extraction', {}, error as Error)
  }
}

/**
 * Trigger context summary check and generation if needed
 */
export async function triggerContextSummaryCheck(
  repos: ReturnType<typeof getRepositories>,
  options: {
    chatId: string
    provider: string
    modelName: string
    userId: string
    connectionProfile: ConnectionProfile
    chatSettings: MemoryChatSettings
  }
): Promise<void> {
  try {
    if (!options.chatSettings.cheapLLMSettings) {

      return
    }

    const availableProfiles = await repos.connections.findAll()

    runDetached('summary-check', () => checkAndGenerateSummaryIfNeeded(
      options.chatId,
      options.provider,
      options.modelName,
      options.userId,
      options.connectionProfile,
      options.chatSettings.cheapLLMSettings!,
      availableProfiles
    ))
  } catch (error) {
    logger.error('Failed to trigger context summary check', {}, error as Error)
  }
}

/**
 * Trigger chat-level danger classification if needed
 *
 * Uses the compressed context summary to classify the entire chat.
 * Key behaviors:
 * - Bails if dangerous content mode is OFF
 * - Once classified as dangerous, stays dangerous (sticky) — never re-checks
 * - Once classified as safe, stays safe (sticky) unless new messages are added
 * - Skips if neither a context summary nor a scenario is available yet
 */
export async function triggerChatDangerClassification(
  repos: ReturnType<typeof getRepositories>,
  options: {
    chatId: string
    userId: string
    connectionProfile: ConnectionProfile
    chatSettings: MemoryChatSettings
  }
): Promise<void> {
  try {
    // Get the chat first so an operator override short-circuits before we do
    // any setting lookups.
    const chat = await repos.chats.findById(options.chatId)
    if (!chat) {
      return
    }

    // Once the operator has spoken — Vouched Safe or Uncensored — the
    // classifier is off the case, and the handler would discard the job at its
    // own guard. Bail here so an Uncensored chat stops enqueueing a doomed job
    // on every turn.
    if (!isClassifierOnDuty(chat)) {
      return
    }

    // Resolve the Concierge policy — bail unless the summary classifier is
    // on duty for this chat (Concierge enabled, chat Moderated, operator opted
    // in). Passing `chat` rules out a moderation-exempt chat type (Help Chat,
    // Brahma Console), so those surfaces are never enqueued either.
    const chatSettings = await getInstanceSettings()
    const conciergePolicy = resolveConciergeSettings(chatSettings, chat)
    if (!conciergePolicy.summaryClassification) {
      logger.debug('[DangerClassification] Summary classifier not on duty; skipping enqueue', {
        chatId: options.chatId,
        conciergeSource: conciergePolicy.source,
        conciergeState: conciergePolicy.state,
      })
      return
    }

    // Sticky: if already classified as dangerous, never re-check
    if (chat.isDangerousChat === true) {
      return
    }

    // If already classified at this message count, skip (no new messages)
    if (
      chat.dangerClassifiedAt &&
      chat.dangerClassifiedAtMessageCount === chat.messageCount
    ) {
      return
    }

    // Nothing to classify yet. The handler takes a summary, then the chosen
    // scenario, then raw messages; this gate asks the first two, because a chat
    // with neither has nothing the classifier can act on early. The scenario
    // arm keeps the pre-fold behaviour the seed used to give us for free —
    // before bug 158 a new chat's `contextSummary` *was* its scenario, so this
    // gate passed from the first turn.
    if (!chat.contextSummary && !chat.scenarioText) {
      return
    }

    // Enqueue the classification job
    await enqueueChatDangerClassification({
      chatId: options.chatId,
      connectionProfileId: options.connectionProfile.id,
    })

  } catch (error) {
    logger.error('Failed to trigger chat danger classification', {}, error as Error)
  }
}

/**
 * Trigger scene state tracking after a chat turn
 *
 * Enqueues a background job to derive the current scene state
 * (location, character actions, appearance, clothing) using the cheap LLM.
 */
export async function triggerSceneStateTracking(
  repos: ReturnType<typeof getRepositories>,
  options: {
    chatId: string
    userId: string
    connectionProfile: ConnectionProfile
    chatSettings: MemoryChatSettings
    characterIds: string[]
  }
): Promise<void> {
  try {
    if (!options.chatSettings.cheapLLMSettings) {
      return
    }

    await enqueueSceneStateTracking({
      chatId: options.chatId,
      characterIds: options.characterIds,
      connectionProfileId: options.connectionProfile.id,
    })
  } catch (error) {
    logger.error('Failed to trigger scene state tracking', {}, error as Error)
  }
}

/**
 * Trigger conversation rendering (Scriptorium)
 *
 * Enqueues a background job to deterministically render the conversation
 * to Markdown and update interchange chunks for embedding.
 *
 * Runs after a send's turns, after a Courier turn is settled (its reply pasted
 * in, or the turn cancelled; the send that parked it queues none), and after
 * the operator changes lines already stored (an edit, a regenerate, a delete, a
 * re-attribution): without it the chunks keep the old wording until the chat's
 * next turn. Never throws, so the change it follows stands even when the job
 * cannot be queued. Search & Replace queues its own, in the backfill lane.
 */
export async function triggerConversationRender(
  repos: ReturnType<typeof getRepositories>,
  options: {
    chatId: string
    userId: string
  }
): Promise<void> {
  try {
    const queued = await enqueueConversationRender({
      chatId: options.chatId,
    })
    logger.debug('Conversation render queued', {
      chatId: options.chatId,
      jobId: queued?.jobId,
      isNew: queued?.isNew,
    })
  } catch (error) {
    logger.error('Failed to trigger conversation render', { chatId: options.chatId }, error as Error)
  }
}

/**
 * What runs once after a Salon stream has finished every turn it carries (the
 * first turn and its chain, or a storyteller round): scene-state tracking,
 * when a turn left a tracking context, and the Scriptorium render. Both
 * triggers enqueue and never throw.
 */
export async function triggerAfterTurnsHousekeeping(
  repos: ReturnType<typeof getRepositories>,
  options: {
    chatId: string
    userId: string
    sceneTracking?: {
      connectionProfile: ConnectionProfile
      memoryChatSettings: MemoryChatSettings
      characterIds: string[]
    }
  }
): Promise<void> {
  const { chatId, userId, sceneTracking } = options
  logger.debug('After-turns housekeeping', { chatId, sceneTracking: !!sceneTracking })
  if (sceneTracking) {
    await triggerSceneStateTracking(repos, {
      chatId,
      userId,
      connectionProfile: sceneTracking.connectionProfile,
      chatSettings: sceneTracking.memoryChatSettings,
      characterIds: sceneTracking.characterIds,
    })
  }
  await triggerConversationRender(repos, { chatId, userId })
}
