/**
 * Pre-Compute Service
 *
 * Runs the two pre-context-build tasks the orchestrator needs in parallel:
 *
 *   1. Compression cache check — see if the cheap LLM already produced a
 *      compressed history for this chat at the current message count.
 *   2. Proactive memory recall — extract keywords from messages since the
 *      character last spoke, then semantic-search this character's memories.
 *
 * Both feed into `buildMessageContext`. The service also sets up a 15-second
 * keep-alive ping interval so proxies/load balancers don't drop the SSE
 * connection during long compression. The interval is only armed when
 * compression is enabled AND the cache miss path is taken; the caller is
 * handed a `stopKeepAlive` callback to release it after `buildMessageContext`
 * returns (and after any error path).
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import {
  encodeKeepAlive,
  encodeStatusEvent,
  safeEnqueue,
} from './streaming.service'
import {
  getCachedCompression,
  invalidateCompressionCache,
  type CachedCompressionResponse,
} from './compression-cache.service'
import { extractMemorySearchKeywords, stripToolArtifacts } from '@/lib/memory/cheap-llm-tasks'
import { buildSeatConversation, establishedFactRowIds, normalizeWhisperRoles, seatReadableRows } from './context-builder.service'
import { buildRecallQuery } from '@/lib/memory/recall/query'
import { frameOwnWhispers } from '@/lib/chat/context/whisper-privacy'
import { filterWhisperMessages, historyCutFor } from '@/lib/chat/context/message-attribution'
import { withoutSummaryPastCut } from '@/lib/chat/context/running-summary'
import { loadSpeakerNames } from '@/lib/chat/speaker-names'
import { findActiveUserParticipant } from '@/lib/chat/turn-manager'
import type { ChatMessage } from '@/lib/memory/cheap-llm-tasks/types'
import { searchRecall } from '@/lib/memory/recall/search'
import { buildTurnRecallContext } from '@/lib/memory/recall/tags'
import { PROACTIVE_RECALL_POOL_SIZE, type PreRecall } from '@/lib/memory/recall/assemble'
import type { RecallTrace } from '@/lib/memory/recall/types'
import { readOr } from '@/lib/database/repositories/read-or'
import { getMemoryRecallSettings } from '@/lib/instance-settings'
import { MemoryRecallSettingsSchema } from '@/lib/schemas/settings.types'
import { resolveUncensoredCheapLLMSelection } from '@/lib/llm/cheap-llm'
import { shouldUseUncensoredRoute } from '@/lib/concierge/chat-override'

import type { CheapLLMSelection } from '@/lib/llm/cheap-llm'
import type { ChatMetadataBase, ChatParticipantBase, Character, ConnectionProfile, MessageEvent } from '@/lib/schemas/types'
import { drewOnClosedFile, type ChatEvent } from '@/lib/schemas/chat.types'
import type { ResolvedConciergePolicy } from '@/lib/concierge/resolver'
import { RECALL_MIN_IMPORTANCE } from '@/lib/memory/scoring';
import { getErrorMessage } from '@/lib/error-utils'

export { PROACTIVE_RECALL_POOL_SIZE }

const logger = createServiceLogger('PreContextPreCompute')

export interface RunPreContextPreComputeOptions {
  chatId: string
  userId: string
  chat: ChatMetadataBase
  character: Character
  characterParticipant: Pick<ChatParticipantBase, 'id' | 'hasHistoryAccess' | 'createdAt'>
  isMultiCharacter: boolean
  /**
   * IDs of the characters present in the room this turn (responding character +
   * other character participants). Threaded into the recall context so the
   * proactive path applies the same participant-aware boost (item 4) the dynamic
   * head does. Empty/undefined → no participant boost.
   */
  presentAboutCharacterIds?: readonly string[]
  /**
   * Display names of those same characters — R4's entity anchors skip a name
   * that merely names someone in the room.
   */
  presentParticipantNames?: readonly string[]
  isContinueMode: boolean
  /** Verbatim user-message text for this turn (empty in continue mode). */
  content: string
  existingMessages: ChatEvent[]
  compressionEnabled: boolean
  bypassCompression: boolean
  cheapLLMSelection: CheapLLMSelection | null
  conciergePolicy: ResolvedConciergePolicy
  allProfiles: ConnectionProfile[]
  controller: ReadableStreamDefaultController<Uint8Array>
  encoder: TextEncoder
}

export interface PreContextPreComputeResult {
  cachedCompressionResponse: CachedCompressionResponse | undefined
  /**
   * The proactive recall: the query it distilled and embedded (once) and what
   * that query found. Threaded into buildContext, whose recall reuses both —
   * the head, the inter-character pool and the conversation lists all ride
   * this one embedding. Undefined when the proactive path didn't run.
   */
  preRecall: PreRecall | undefined
  /** Caller MUST invoke after buildMessageContext returns (or on error)
   * to release the keep-alive interval. Idempotent. */
  stopKeepAlive: () => void
}

export async function runPreContextPreCompute(
  opts: RunPreContextPreComputeOptions
): Promise<PreContextPreComputeResult> {
  const [cachedCompressionResponse, recallOutcome] = await Promise.all([
    compressionTask(opts),
    proactiveRecallTask(opts),
  ])

  // Keep-alive pings during the upcoming buildMessageContext (especially long
  // when compression is regenerating). Only armed when compression is enabled
  // AND we missed the cache — there's nothing slow to ping over otherwise.
  let keepAliveInterval: ReturnType<typeof setInterval> | null = null
  if (opts.compressionEnabled && !cachedCompressionResponse) {
    keepAliveInterval = setInterval(() => {
      if (!safeEnqueue(opts.controller, encodeKeepAlive(opts.encoder))) {
        // Stream closed — stop pinging.
        if (keepAliveInterval) {
          clearInterval(keepAliveInterval)
          keepAliveInterval = null
        }
      }
    }, 15000)
  }

  return {
    cachedCompressionResponse,
    preRecall: recallOutcome,
    stopKeepAlive: () => {
      if (keepAliveInterval) {
        clearInterval(keepAliveInterval)
        keepAliveInterval = null
      }
    },
  }
}

async function compressionTask(
  opts: RunPreContextPreComputeOptions
): Promise<CachedCompressionResponse | undefined> {
  const {
    chatId, chat, character, characterParticipant, isMultiCharacter,
    existingMessages, compressionEnabled, bypassCompression,
    controller, encoder,
  } = opts

  if (compressionEnabled && !bypassCompression) {
    safeEnqueue(controller, encodeStatusEvent(encoder, {
      stage: 'compressing',
      message: 'Checking context cache...',
      characterName: character.name,
      characterId: character.id,
    }))

    // Counted over the seat's own conversation, as the finalizer counts it for
    // triggerAsyncCompression: a count over other rows would put the start of
    // the word-for-word window in the wrong place.
    const historyCut = isMultiCharacter ? historyCutFor(characterParticipant, existingMessages) : null
    const { rows: readable } = withoutSummaryPastCut(
      seatReadableRows(existingMessages.filter((m): m is MessageEvent => m.type === 'message'), characterParticipant.id),
      historyCut,
      chat.summaryAnchorMessageIds,
      { chatId, participantId: characterParticipant.id, via: 'compression-lookup' },
    )
    // As the turn hands them over; only how many lines there are is asked here, so no names.
    const { rows: asCounted } = frameOwnWhispers(readable, characterParticipant.id, new Map())
    const { messages: seatMessages, scope } = buildSeatConversation(normalizeWhisperRoles(asCounted, false), {
      historyCut,
      factRowIds: establishedFactRowIds(readable),
    })
    const actualMessageCount = seatMessages.length
    const participantIdForCache = isMultiCharacter ? characterParticipant.id : undefined
    logger.debug('Looking for a stored compression of what the seat may read', {
      chatId,
      participantId: characterParticipant.id,
      stored: existingMessages.length,
      messageCount: actualMessageCount,
      scope,
    })
    const result = await getCachedCompression(chatId, actualMessageCount, scope, participantIdForCache)
    if (result) {
      logger.info('Using cached compression from async pre-computation', {
        chatId,
        messageCount: actualMessageCount,
        cachedMessageCount: result.cachedMessageCount,
        isFallback: result.isFallback,
        savings: result.result.compressionDetails?.totalSavings,
      })
    }
    return result
  } else if (bypassCompression) {
    invalidateCompressionCache(chatId)
  }
  return undefined
}

async function proactiveRecallTask(
  opts: RunPreContextPreComputeOptions
): Promise<PreRecall | undefined> {
  const {
    chatId, userId, chat, character, characterParticipant,
    presentAboutCharacterIds, presentParticipantNames, isContinueMode, content, existingMessages,
    cheapLLMSelection, conciergePolicy, allProfiles,
    controller, encoder,
  } = opts

  if (!cheapLLMSelection || !character.id) return undefined

  // Filter to actual message events with proper type narrowing.
  // Only what this seat could hear: a whisper to another seat is not
  // theirs to search their memories on.
  const messageEvents = filterWhisperMessages(
    existingMessages.filter((m): m is MessageEvent => m.type === 'message' && 'role' in m && 'content' in m),
    characterParticipant.id,
  )

  // Find messages since this character last spoke.
  const characterMessages = messageEvents.filter(
    m => m.role === 'ASSISTANT' && m.participantId === characterParticipant.id
  )

  if (characterMessages.length === 0) {
    return undefined
  }

  const lastCharacterMessage = characterMessages[characterMessages.length - 1]
  const lastCharacterMessageIndex = messageEvents.lastIndexOf(lastCharacterMessage)
  const messagesSinceLastSpoke = messageEvents
    .slice(lastCharacterMessageIndex + 1)
    .filter(m => m.role === 'USER' || m.role === 'ASSISTANT')
    // The keywords are embedded, and a line that drew on a closed file is not.
    .filter(m => !drewOnClosedFile(m))

  // Include the new user message that was just saved but isn't in the
  // existingMessages snapshot.
  // It is the seat the human is speaking as, so the transcript can name it.
  if (!isContinueMode && content) {
    const speakingAs = findActiveUserParticipant(
      chat.participants,
      chat.activeTypingParticipantId,
      chat.impersonatingParticipantIds,
    )
    messagesSinceLastSpoke.push({
      role: 'USER',
      content,
      participantId: speakingAs?.id ?? null,
    } as MessageEvent)
  }

  if (messagesSinceLastSpoke.length === 0) {
    return undefined
  }

  safeEnqueue(controller, encodeStatusEvent(encoder, {
    stage: 'recalling_keywords',
    message: 'Analyzing recent conversation...',
    characterName: character.name,
    characterId: character.id,
  }))

  // For dangerous chats, use uncensored provider for keyword extraction.
  // Gate on the canonical accessor so an Off-duty chat never reroutes here,
  // independent of how `conciergePolicy` was resolved upstream.
  let recallSelection = cheapLLMSelection
  if (shouldUseUncensoredRoute(chat)) {
    recallSelection = resolveUncensoredCheapLLMSelection(
      cheapLLMSelection,
      true,
      conciergePolicy,
      allProfiles
    )
  }

  // Extract keywords via cheap LLM, stripping tool artifacts from assistant
  // messages so the keyword extractor sees only narrative content. Lines keep
  // their seat so the transcript is labelled by speaker, never by role.
  const speakerNames = await loadSpeakerNames(chat)
  const keywordLines = messagesSinceLastSpoke.reduce<ChatMessage[]>((acc, m) => {
    const role = m.role.toLowerCase() as ChatMessage['role']
    // A line carries the name it was spoken under: its seat, and when.
    const seat = m.participantId
      ? { participantId: m.participantId, ...(m.createdAt ? { createdAt: m.createdAt } : {}) }
      : {}
    if (role === 'assistant') {
      const cleaned = stripToolArtifacts(m.content || '')
      if (cleaned) acc.push({ role, content: cleaned, ...seat })
    } else {
      acc.push({ role, content: m.content || '', ...seat })
    }
    return acc
  }, [])
  logger.debug('Distilling recall keywords', {
    chatId,
    characterId: character.id,
    lines: keywordLines.length,
    namedSeats: speakerNames.size,
  })
  const keywordResult = await extractMemorySearchKeywords(
    keywordLines,
    character.name,
    recallSelection,
    userId,
    chatId,
    character.id,
    // Episodic recall: the distillation resolves "last week" into an absolute
    // timeRange against this clock.
    {
      nowIso: new Date().toISOString(),
      timelineMode: chat.timelineMode ?? 'realtime',
    },
    undefined,
    speakerNames,
  )

  if (!keywordResult.success || !keywordResult.result || keywordResult.result.keywords.length === 0) {
    return undefined
  }
  const signals = keywordResult.result

  safeEnqueue(controller, encodeStatusEvent(encoder, {
    stage: 'recalling_memories',
    message: `Searching ${character.name}'s memories...`,
    characterName: character.name,
    characterId: character.id,
  }))

  // The turn's one query: the paraphrase (else the keyword join), embedded
  // once here and reused by every recall pool in buildContext.
  const trace: RecallTrace = []
  const query = await buildRecallQuery({
    userId,
    text: signals.keywords.join(' '),
    signals,
  }, trace)

  // The same per-turn recall context the fallback head builds (see
  // lib/memory/recall/tags.ts): scope gating, temporal weighting, context
  // steering, participant boost, anti-repetition and the fresh-event boost.
  const recallSettings = await readOr(MemoryRecallSettingsSchema.parse({}), getMemoryRecallSettings, 'the turn recalls by the default recall settings')
  const recallContext = buildTurnRecallContext({
    chat,
    characterId: character.id,
    recallSettings,
    turnContext: signals.context ?? null,
    turnTemporal: signals.temporal ?? null,
    turnRetrospective: query.retrospective,
    presentAboutCharacterIds,
    presentParticipantNames,
    nowMs: Date.now(),
  })

  try {
    const result = await searchRecall(character.id, query, {
      // The context builder drops every candidate already in the frozen
      // archive, then fills the head from what is left — and does not search
      // again. Pull enough that a full archive overlap still leaves the
      // largest head it can ask for (a retrospective turn: 2 × max).
      limit: PROACTIVE_RECALL_POOL_SIZE,
      minImportance: RECALL_MIN_IMPORTANCE,
      recallContext,
    }, trace, 'head')
    return { query, candidates: result.candidates, ranked: result.ranked, trace }
  } catch (error) {
    logger.warn('Proactive memory recall: memory search failed; the turn recalls with the query alone', {
      chatId,
      characterId: character.id,
      error: getErrorMessage(error),
    })
    return { query, candidates: [], trace }
  }
}
