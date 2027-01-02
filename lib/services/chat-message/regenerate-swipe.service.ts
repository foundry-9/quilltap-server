/**
 * Regenerate-Swipe Service
 *
 * Generates an alternative ("swipe") for an existing assistant message and
 * stores it as a properly-attributed variant of that message.
 *
 * Unlike the legacy in-route generator this replaced, it runs through the same
 * context engine a normal turn uses (`resolveRespondingParticipant` +
 * `buildMessageContext`), so the regeneration gets the responder's real system
 * prompt, multi-character attribution, and memory recall — and the new swipe is
 * attributed to the *same participant* as the message being regenerated, grouped
 * in place rather than appended as a stray new message.
 *
 * Generation itself is a single provider call with no tools — a swipe is one
 * alternative line — so it stays off the streaming/turn-chain path and the live
 * send path is untouched. It *is* read as a stream: the caller can hand in
 * `onProgress` and watch the re-roll arrive token by token (that is what puts
 * live text under the Salon's "Regenerating..." overlay). With no callback the
 * chunks are simply accumulated, so a non-streaming caller sees the same
 * finished swipe it always did. Every field the swipe persists — usage, raw
 * response, thought signature, reasoning — rides the chunks, so reading the
 * response as a stream costs the record nothing.
 */

import { invalidateContextSummaryIfMessageCovered } from '@/lib/chat/context-summary'
import { createServiceLogger } from '@/lib/logging/create-logger'
import { profileParams } from '@/lib/llm/cheap-llm'
import { settleMemoriesOfLines, type SettledLineMemories } from './message-edit-impact'
import { triggerConversationRender } from './memory-trigger.service'
import {
  resolveRespondingParticipant,
  loadAllParticipantData,
  getRoleplayTemplate,
} from './participant-resolver.service'
import { buildMessageContext } from './context-builder.service'
import { resolveTurnApiKey } from './turn-preparation.service'
import { NoUsableKeyError } from '@/lib/llm/errors'
import { streamMessage } from './streaming.service'
import { buildPlanSection } from '@/lib/storyteller/prompts'
import { resolveUserIdentity } from './user-identity-resolver.service'
import type { getRepositories } from '@/lib/repositories/factory'
import type { ChatMetadataBase, ConnectionProfile, MessageEvent } from '@/lib/schemas/types'
import type { RouteAttempt } from '@/lib/schemas/chat.types'
import { releaseHeldAvatarRefreshes } from '@/lib/background-jobs/queue-service'
import { getInstanceSettings } from '@/lib/instance-settings'
import { getErrorMessage } from '@/lib/error-utils'
import { noteClosedFileText, whileWritingLines } from '@/lib/process/closed-file-text'
import { turnDrewOnClosedFile } from './turn-transcript'
import { cleanReplyAsSeat } from './reply-speaker-cleanup'
import { isCurrentTurnStopped } from '@/lib/chat/turn-control'
import { throwIfRunStopped } from '@/lib/process/stoppable-runs'

const logger = createServiceLogger('RegenerateSwipeService')

/** The operator stopped the regeneration before it had a whole line. Nothing was filed. */
export class SwipeStoppedError extends Error {
  constructor() {
    super('The regeneration was stopped. The original line is kept as it was.')
    this.name = 'SwipeStoppedError'
  }
}

/**
 * A step of a regeneration, reported live so the Salon can narrate it exactly
 * the way it narrates a first-time turn: a status line above the composer, then
 * prose arriving under the dimmed original.
 *
 * `content` is a DELTA (append it); `reasoning` is CUMULATIVE (replace it) —
 * the same contract the send path's SSE events use, so the client-side handling
 * is identical in both places.
 */
export type RegenerateSwipeProgress =
  | { kind: 'status'; stage: string; message: string; characterName?: string; characterId?: string }
  | { kind: 'delta'; content: string }
  | { kind: 'reasoning'; reasoning: string }
  /** The new line is filed, and the memories of the turn were dealt with. Not sent when they were kept. */
  | { kind: 'memories'; outcome: SettledLineMemories }

export interface RegenerateSwipeOptions {
  repos: ReturnType<typeof getRepositories>
  userId: string
  /** The chat the message lives in (already loaded by the caller) */
  chat: ChatMetadataBase
  /** The assistant message being regenerated */
  targetMessage: MessageEvent
  /** All events in the chat (already loaded by the caller) */
  allMessages: MessageEvent[]
  /**
   * What becomes of the turn's memories once the new line is filed. `'keep'`
   * leaves them and draws none from the new line. Else they are retired and the
   * turn is read again; `othersToTake` are those of other lines that may go, as
   * `askAboutLine` named them. There is no default: a caller with nobody to ask
   * says `'keep'`, as a delete that asks nobody does.
   */
  memories: 'keep' | { othersToTake: readonly string[] }
  /** The user-controlled participant the human is "Speaking As" (optional override) */
  activeUserParticipantId?: string | null
  /**
   * Live progress for a caller that is showing the re-roll as it happens.
   * Optional: with no callback the generation is identical, just silent.
   */
  onProgress?: (event: RegenerateSwipeProgress) => void
  /**
   * Generate on this profile instead of the responder's own. "Try uncensored"
   * passes the Concierge's uncensored understudy here — resolved by the caller
   * (`resolveTextRetryUnderstudy`) so a missing one can be refused before any
   * stream opens. The context is formatted for this profile, not the
   * responder's.
   */
  profileOverride?: { profile: ConnectionProfile; apiKey: string }
  /** Route trail to persist on the new swipe (NULL / absent for a plain re-roll). */
  routeTrail?: RouteAttempt[] | null
}

/** Retire what the replaced versions' turn formed, and have it read again. Never throws: the new line is filed. */
async function settleReplacedLine(
  repos: RegenerateSwipeOptions['repos'],
  chat: ChatMetadataBase,
  newSwipe: MessageEvent,
  othersToTake: readonly string[],
): Promise<SettledLineMemories> {
  try {
    // Strict: a transcript that cannot be read is not an empty one.
    const transcript = (await repos.chats.readEveryEvent(chat.id)).rows.filter((m): m is MessageEvent => m.type === 'message')
    const replaced = transcript.filter((m) => m.swipeGroupId === newSwipe.swipeGroupId && m.id !== newSwipe.id).map((m) => m.id)
    return await settleMemoriesOfLines('regenerate', chat, transcript, replaced, { reread: true, othersToTake })
  } catch (error) {
    logger.error('[RegenerateSwipe] The new line is filed, but the transcript could not be read to deal with the old one\'s memories', {
      chatId: chat.id,
      newSwipeId: newSwipe.id,
      error: getErrorMessage(error),
    })
    return { memoriesDeleted: 0, memoryJobId: null, memoryDeleteFailed: true, memoryRegenerateFailed: true }
  }
}

/**
 * Generate a fresh response for an existing assistant message and persist it as
 * a swipe variant. Returns the new swipe message.
 */
export function regenerateMessageAsSwipe(options: RegenerateSwipeOptions): Promise<MessageEvent> {
  // A scope of its own, for the mark of a line that drew on a file closed to embedding.
  return whileWritingLines(() => regenerateLine(options))
}

async function regenerateLine({
  repos,
  userId,
  chat,
  targetMessage,
  allMessages,
  memories,
  activeUserParticipantId,
  onProgress,
  profileOverride,
  routeTrail,
}: RegenerateSwipeOptions): Promise<MessageEvent> {
  if (targetMessage.role !== 'ASSISTANT') {
    throw new Error('Only assistant messages can be regenerated')
  }
  // Staff/system-authored messages (Lantern, Host, Prospero, etc.) are not
  // character turns — they have no responder to regenerate from.
  if (targetMessage.systemSender) {
    throw new Error('Staff and system messages cannot be regenerated')
  }

  // The new version is a line of the turn the old one stands in.
  const turnIsMarked = turnDrewOnClosedFile(allMessages, chat, targetMessage)
  if (turnIsMarked) noteClosedFileText()
  logger.debug('[RegenerateSwipe] Asked whether the turn has read a file closed to embedding', {
    chatId: chat.id, targetMessageId: targetMessage.id, turnIsMarked,
  })

  // A swipe is a character's turn too: held avatar refreshes start now.
  await releaseHeldAvatarRefreshes(chat.id)

  // Resolve the responder from the message's own participant so the regeneration
  // speaks as the same character. A null participant (legacy/single-character
  // message) falls back to weighted first-responder selection.
  const requestedParticipantId = targetMessage.participantId ?? undefined
  const participantResult = await resolveRespondingParticipant(
    repos,
    chat,
    requestedParticipantId,
    !!requestedParticipantId
  )
  const {
    characterParticipant,
    character,
    isMultiCharacter,
  } = participantResult
  const connectionProfile = profileOverride?.profile ?? participantResult.connectionProfile
  // A swipe on another profile does not ask after the responder's own key.
  const { apiKey, failure: keyFailure } = profileOverride
    ? { apiKey: profileOverride.apiKey, failure: null }
    : resolveTurnApiKey(connectionProfile, participantResult.apiKey, participantResult.apiKeyFailure)
  // A swipe asks the one profile and no stand-in, so nothing is built for it.
  if (keyFailure) throw new NoUsableKeyError(keyFailure)
  if (profileOverride) {
    logger.info('[RegenerateSwipe] Regenerating on an override profile', {
      chatId: chat.id,
      targetMessageId: targetMessage.id,
      responderProfileId: participantResult.connectionProfile.id,
      overrideProfileId: profileOverride.profile.id,
      overrideProfileName: profileOverride.profile.name,
    })
  }

  // User identity (honors "Speaking As") + per-character map + template + settings.
  const speakingAsId = activeUserParticipantId ?? chat.activeTypingParticipantId ?? null
  const resolvedIdentity = await resolveUserIdentity(repos, userId, chat, speakingAsId)
  const userCharacter = { name: resolvedIdentity.name, description: resolvedIdentity.description }
  const { participantCharacters } = await loadAllParticipantData(repos, chat, character)
  const chatSettings = await getInstanceSettings()
  const roleplayTemplate = await getRoleplayTemplate(repos, chat)

  // Context = everything strictly before the message being regenerated. Sibling
  // swipes share the original's timestamp, so a strict `<` also drops them.
  const targetTime = new Date(targetMessage.createdAt).getTime()
  const previousMessages = allMessages.filter(
    (m): m is MessageEvent =>
      m.type === 'message' && new Date(m.createdAt).getTime() < targetTime
  )

  // Informs re-apply on a swipe. A swipe re-rolls a line that has already been
  // spoken, so it must see exactly the passages THAT generation saw — the
  // target message and every sibling in its swipe group, since any of them may
  // have been the generation that consumed a row. Pending informs are
  // deliberately excluded: it would be surprising for a brand-new passage to
  // land in a re-roll of an old line and be spent there. Nothing here consumes
  // — `buildInformBlock` returns no row ids for a regeneration, and the swipe
  // path never calls `markConsumed`.
  const existingSwipeGroupId = targetMessage.swipeGroupId || null
  const regenerationOfMessageIds = [
    ...new Set([
      targetMessage.id,
      ...(existingSwipeGroupId
        ? allMessages
            .filter(m => m.type === 'message' && m.swipeGroupId === existingSwipeGroupId)
            .map(m => m.id)
        : []),
    ]),
  ]

  onProgress?.({
    kind: 'status',
    stage: 'gathering',
    message: `Regenerating — gathering ${character.name}'s memories and context...`,
    characterName: character.name,
    characterId: character.id,
  })

  // Build the full provider-ready context (system prompt, multi-char attribution,
  // memory recall) — continue mode, no new user message.
  const { formattedMessages, builtContext } = await buildMessageContext(
    {
      repos,
      userId,
      chat,
      character,
      characterParticipant,
      connectionProfile,
      userCharacter,
      isMultiCharacter,
      participantCharacters,
      roleplayTemplate,
      chatSettings,
      newUserMessage: undefined,
      activeUserParticipantId: speakingAsId,
      isContinueMode: true,
      contextCompressionSettings: null,
      regenerationOfMessageIds,
      // A storyteller line re-rolls under the plan it carried out.
      storytellerSection: targetMessage.storytellerBid
        ? buildPlanSection({
            plan: targetMessage.storytellerBid.plan,
            tier: targetMessage.storytellerBid.tier,
            toolsNamed: targetMessage.storytellerBid.toolsNamed,
            spokenSince: [],
            allowedTools: [],
            reroll: true,
          })
        : undefined,
    },
    previousMessages,
    []
  )

  // Single generation, no tools. Read as a stream so `onProgress` can hand the
  // re-roll to the Salon token by token; a caller that passes no callback just
  // gets the accumulated result. The stall watchdog is not optional on any
  // `streamMessage` consumer (bug 141): an SDK timeout stops at the response
  // headers, so a provider that answers and then goes quiet would hang this
  // call — and with it the operator's disabled composer — indefinitely.
  onProgress?.({
    kind: 'status',
    stage: 'sending',
    message: `Regenerating — sending to ${character.name}...`,
    characterName: character.name,
    characterId: character.id,
  })

  const params = profileParams(connectionProfile) ?? {}
  // Minted before the call so its LLM log row points at the swipe it produces —
  // the Inspector's per-message button finds a reply's calls by this id.
  const newSwipeId = crypto.randomUUID()

  let streamed = ''
  let usage: { promptTokens: number; completionTokens: number; totalTokens: number } | undefined
  let rawResponse: unknown = null
  let reasoningContent: string | undefined
  let thoughtSignature: string | undefined
  let announcedStreaming = false

  // The shared stream: the stall watchdog, the character's prompt-cache key and
  // the LLM log row (asked, answered, tokens and cache) all come with it, the
  // same as an ordinary turn — a re-roll used to be the one Salon reply the
  // Inspector could not see.
  for await (const chunk of streamMessage({
    messages: formattedMessages.map(m => ({
      role: m.role.toLowerCase(),
      content: m.content,
      name: m.name,
      attachments: m.attachments as unknown[] | undefined,
      toolCallId: m.toolCallId,
      toolCalls: m.toolCalls,
    })),
    connectionProfile,
    apiKey,
    modelParams: params,
    tools: [],
    useNativeWebSearch: false,
    userId,
    messageId: newSwipeId,
    chatId: chat.id,
    characterId: character.id,
  })) {
    if (chunk.content) {
      if (!announcedStreaming) {
        announcedStreaming = true
        onProgress?.({
          kind: 'status',
          stage: 'regenerating',
          message: `Regenerating ${character.name}'s reply...`,
          characterName: character.name,
          characterId: character.id,
        })
      }
      streamed += chunk.content
      onProgress?.({ kind: 'delta', content: chunk.content })
    }
    // Reasoning arrives cumulatively — keep the latest, never concatenate.
    if (chunk.reasoningContent) {
      reasoningContent = chunk.reasoningContent
      onProgress?.({ kind: 'reasoning', reasoning: chunk.reasoningContent })
    }
    if (chunk.usage) {
      usage = {
        promptTokens: chunk.usage.promptTokens ?? 0,
        completionTokens: chunk.usage.completionTokens ?? 0,
        totalTokens: chunk.usage.totalTokens ?? 0,
      }
    }
    if (chunk.rawResponse) rawResponse = chunk.rawResponse
    if (chunk.thoughtSignature) thoughtSignature = chunk.thoughtSignature
  }

  // The newest version is the one that counts, so a line cut short by the lock
  // or by the operator's Stop is not filed over a whole one.
  throwIfRunStopped()
  if (isCurrentTurnStopped()) {
    logger.info('[RegenerateSwipe] Stopped by the operator; nothing filed', {
      chatId: chat.id,
      targetMessageId: targetMessage.id,
      streamedLength: streamed.length,
    })
    throw new SwipeStoppedError()
  }

  // The same clean-up a turn's reply gets before it is filed: the seat's own
  // leading name tag stripped, and the line cut where the model began another
  // participant's turn. What is filed — and what its memories are drawn from —
  // is this seat's words only.
  const { cleaned: content } = cleanReplyAsSeat({
    response: streamed,
    seatNames: builtContext.seatNames,
    character,
    isMultiCharacter,
    participantCharacters,
    chatId: chat.id,
  })

  // An empty reply (a content filter, a reasoning-only stream, an empty
  // understudy) is no alternative: refuse it before any write, so no blank
  // swipe is filed and the original line keeps its memories (#183).
  if (!content.trim()) {
    logger.warn('[RegenerateSwipe] Provider returned no content; nothing filed', {
      chatId: chat.id,
      targetMessageId: targetMessage.id,
      provider: connectionProfile.provider,
      modelName: connectionProfile.modelName,
      hadReasoning: !!reasoningContent,
    })
    throw new Error('The provider returned an empty reply. The original line is kept as it was.')
  }

  onProgress?.({
    kind: 'status',
    stage: 'saving',
    message: 'Regenerating — filing the new line...',
    characterName: character.name,
    characterId: character.id,
  })

  // Persist the grouping. The original anchors the group at index 0; on the first
  // regeneration its swipeGroupId must be written back (the legacy path only
  // mutated an in-memory copy, so the variant ended up orphaned and rendered as a
  // separate, mis-attributed message).
  const swipeGroupId = targetMessage.swipeGroupId || `swipe-${targetMessage.id}`
  if (!targetMessage.swipeGroupId) {
    await repos.chats.updateMessage(chat.id, targetMessage.id, { swipeGroupId, swipeIndex: 0 })
  }

  const groupMembers = allMessages.filter(
    (m): m is MessageEvent =>
      m.type === 'message' && (m.swipeGroupId === swipeGroupId || m.id === targetMessage.id)
  )
  const newSwipeIndex = groupMembers.reduce((max, m) => Math.max(max, m.swipeIndex || 0), 0) + 1

  const newSwipe: MessageEvent = {
    type: 'message',
    id: newSwipeId,
    role: 'ASSISTANT',
    content,
    // Attribute to the same participant that authored the original — this is the
    // fix for the regenerated-message-shows-the-wrong-character bug.
    participantId: characterParticipant.id,
    swipeGroupId,
    swipeIndex: newSwipeIndex,
    tokenCount: usage?.totalTokens ?? null,
    promptTokens: usage?.promptTokens ?? null,
    completionTokens: usage?.completionTokens ?? null,
    rawResponse: (rawResponse as Record<string, unknown>) ?? null,
    reasoningContent: reasoningContent ?? null,
    thoughtSignature: thoughtSignature ?? null,
    provider: connectionProfile.provider,
    modelName: connectionProfile.modelName,
    attachments: [],
    // Keep the original's timestamp so the group stays in place in the transcript.
    createdAt: targetMessage.createdAt,
    ...(routeTrail && routeTrail.length > 0 ? { routeTrail } : {}),
    // The variant carries out the same bid as the line it re-rolls.
    ...(targetMessage.storytellerBid ? { storytellerBid: targetMessage.storytellerBid } : {}),
  } as MessageEvent

  await repos.chats.addMessage(chat.id, newSwipe)
  // What memory extraction read through the replaced version, it has read
  // through this one (#1122). Never throws: the swipe is filed either way.
  await repos.memoryExtractionCursors.updateForSwipeGroup(chat.id, swipeGroupId)
  await repos.chats.update(chat.id, {})

  // A running summary that covers the replaced line still tells it: clear it,
  // as an edit does, so the next fold reads the new version.
  await invalidateContextSummaryIfMessageCovered(chat.id, groupMembers.map((m) => m.id))

  // The search chunks still hold the replaced line until the chat is rendered
  // again. Never throws: the swipe is filed whether or not the job is queued.
  await triggerConversationRender(repos, { chatId: chat.id, userId })

  // Memory cascade: the versions replaced may have seeded memories, and the new
  // one has seeded none, as no live turn ran for it. Retire the turn's and read
  // it again with the new version in its place (#236), by the same door as a
  // deleted line.
  if (memories !== 'keep') {
    onProgress?.({
      kind: 'memories',
      outcome: await settleReplacedLine(repos, chat, newSwipe, memories.othersToTake),
    })
  }

  logger.info('[RegenerateSwipe] Generated swipe', {
    chatId: chat.id,
    targetMessageId: targetMessage.id,
    participantId: characterParticipant.id,
    characterName: character.name,
    swipeGroupId,
    newSwipeIndex,
  })

  return newSwipe
}
