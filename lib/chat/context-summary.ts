/**
 * Context Summary Service
 * Sprint 5: Context Management
 *
 * Generates and updates conversation summaries for long chats.
 * Uses the cheap LLM system for efficient summarization.
 */

import { createHash } from 'node:crypto'
import { countEstablishedFacts, establishedFactKindOf, frameEstablishedFact, isEstablishedFactAnnouncement } from '@/lib/chat/established-fact'
import { getRepositories } from '@/lib/repositories/factory'
import { getCheapLLMProvider, resolveUncensoredCheapLLMSelection } from '@/lib/llm/cheap-llm'
import { warnIfParallelCallsOnLocal } from '@/lib/llm/local-parallel-calls'
import { foldChatSummary, ChatMessage, generateTitleFromSummary, generateHelpChatTitleFromSummary } from '@/lib/memory/cheap-llm-tasks'
import { Provider, ConnectionProfile, ChatEvent, ChatMetadata, MessageEvent, isHelpLikeChatType } from '@/lib/schemas/types'
import { isLeftOutOfRoomText } from '@/lib/schemas/chat.types'
import { resolveConciergeSettings } from '@/lib/concierge/resolver'
import { shouldUseUncensoredRoute } from '@/lib/concierge/chat-override'
import { resolveMaxTokens } from '@/lib/llm/model-context-data'
import { logger } from '@/lib/logger'
import { createContextSummaryEvent, createTitleGenerationEvent } from '@/lib/services/system-events.service'
import { estimateMessageCost } from '@/lib/services/cost-estimation.service'
import { enqueueTitleUpdate } from '@/lib/background-jobs/queue-service'
import { postLibrarianSummaryAnnouncement, SUMMARY_CONTENT_PREFIX } from '@/lib/services/librarian-notifications/writer'
import { removeConversationSummariesFromVaults } from '@/lib/file-storage/conversation-summary-vault-bridge'
import { mirrorSummaryToVaults } from '@/lib/chat/summary-vault-copies'
import { summaryReaders } from '@/lib/chat/context/seat-reach'
import { refreshRelevantConversationsOnFold } from '@/lib/services/commonplace-notifications/relevant-conversations-refresh'
import { buildExtractionContext, runFoldPass } from '@/lib/memory/extraction'
import { loadSpeakerNames, speakerLabel, type SpeakerNames } from '@/lib/chat/speaker-names'
import { applyAutoTitle } from '@/lib/chat/auto-title'
import { createSingleFlight } from '@/lib/utils/single-flight'
import { isScenarioSeededSummary } from '@/lib/chat/scenario-seeded-summary'
import { withoutSupersededSwipes } from '@/lib/chat/swipe-variants'
import { readOr } from '@/lib/database/repositories/read-or'
import { MODEL_ROUTE_PREFERENCES, getChatParallelCallsSettings, getInstanceSettings } from '@/lib/instance-settings'
import { ChatParallelCallsSettingsSchema } from '@/lib/schemas/settings.types'
import { createCallGate, type CallGate } from '@/lib/utils/call-gate'
import { getErrorMessage } from '@/lib/error-utils'
import { runDetached } from '@/lib/process/stoppable-runs'
import { isJobChild } from '@/lib/process/runtime'
import { createKeyedLock } from '@/lib/utils/keyed-lock'

/**
 * Rolling-window summarization cadence.
 *
 * The chat-message LLM call sees `[running summary] + [last 5–10 turns]`. The
 * running summary lives as a Librarian whisper at the head of the kept
 * messages. Older USER + character messages get dropped from the LLM context
 * once a fold has covered them. Knobs:
 *
 *   - FOLD_TURN_BATCH: number of turns folded per fire (5).
 *   - FOLD_TAIL_FLOOR: minimum recent turns kept verbatim (5).
 *   - FOLD_TRIGGER_DELTA: turns of accumulated tail before a fold fires
 *     (FOLD_TAIL_FLOOR + FOLD_TURN_BATCH = 10). When `currentTurn -
 *     lastFoldedTurn > FOLD_TRIGGER_DELTA`, fold the next 5 turns.
 *   - T_HARD_TURN_THRESHOLD: periodic full from-scratch rebuild (50). Cheap
 *     insurance against accumulated paraphrase drift across many folds.
 *
 * `chat.lastSummaryTurn` is reused as the fold anchor (semantically:
 * "lastFoldedTurn" — the turn number through which the running summary has
 * already absorbed content). `chat.compactionGeneration` bumps on every fold
 * so the Librarian-whisper sweep and Phase 3 frozen-memory archive cache
 * invalidate together. `chat.lastFullRebuildTurn` anchors the T_hard window.
 */
export const FOLD_TURN_BATCH = 5
export const FOLD_TAIL_FLOOR = 5
export const FOLD_TRIGGER_DELTA = FOLD_TAIL_FLOOR + FOLD_TURN_BATCH
export const T_HARD_TURN_THRESHOLD = 50

export type SummarizationGateDecision = 'skip' | 'fold' | 'hard'

export interface SummarizationGateInputs {
  /** Current interchange count (output of calculateInterchangeCount). */
  currentTurn: number
  /** Turn through which the running summary has already absorbed content. */
  lastFoldedTurn: number
  /** Turn at which the last from-scratch rebuild fired. */
  lastFullRebuildTurn: number
}

/**
 * Decide whether to skip, fold the next batch, or do a full rebuild.
 * Pure function — no side effects.
 */
export function evaluateSummarizationGate(
  inputs: SummarizationGateInputs,
): SummarizationGateDecision {
  const { currentTurn, lastFoldedTurn, lastFullRebuildTurn } = inputs

  // Below the floor + batch threshold, no fold needs to happen — the LLM still
  // sees the full conversation as recent tail.
  if (currentTurn <= FOLD_TRIGGER_DELTA) return 'skip'

  // T_hard wins over the regular fold path. A from-scratch rebuild implicitly
  // satisfies any fold that was due.
  if (currentTurn - lastFullRebuildTurn >= T_HARD_TURN_THRESHOLD) {
    return 'hard'
  }

  if (currentTurn - lastFoldedTurn > FOLD_TRIGGER_DELTA) {
    return 'fold'
  }

  return 'skip'
}

/**
 * Calculates the number of interchanges in a chat.
 *
 * For normal chats an interchange is one user message + one assistant
 * response — count is the minimum of the two so partial pairs don't tick the
 * meter. Autonomous rooms have no human user, so that floor is permanently
 * zero; instead, count each assistant turn as one interchange so the title
 * check and summarization gate fire on the natural cadence of the room.
 *
 * Staff whispers (`systemSender` set — host/prospero/aurora/commonplaceBook/
 * librarian/etc.) carry role ASSISTANT but are synthetic system messages, not
 * real turns. They are excluded from the count: each autonomous turn drags
 * along several whispers, so counting them inflated the meter by ~5/turn and
 * collapsed the title-check / summarization cadence (meant to fire roughly
 * every 10 interchanges) down to nearly every turn.
 *
 * A regenerated reply counts once, however many versions are stored: the count
 * paces the title check and the fold, and the fold's own turns
 * (`partitionMessagesIntoTurns`) and `lastSummaryTurn` leave the others out.
 */
export function calculateInterchangeCount(
  messages: Array<{ role?: string; type?: string; systemSender?: string | null; swipeGroupId?: string | null; swipeIndex?: number | null }>,
  chatType?: string,
): number {
  let userMessages = 0
  let assistantMessages = 0

  for (const msg of withoutSupersededSwipes(messages)) {
    // Skip non-message types (like context-summary, tool-result, etc.)
    if (msg.type && msg.type !== 'message') {
      continue
    }

    // Skip staff whispers — they are not interchange-bearing turns.
    if (msg.systemSender) {
      continue
    }

    const role = msg.role?.toUpperCase()
    if (role === 'USER') {
      userMessages++
    } else if (role === 'ASSISTANT') {
      assistantMessages++
    }
  }

  if (chatType === 'autonomous') {
    return assistantMessages
  }

  // An interchange is complete when both user and assistant have spoken
  // Return the minimum of the two (limiting factor)
  return Math.min(userMessages, assistantMessages)
}

/**
 * Determines if we should check for title update at this interchange count.
 *
 * - Regular chats: checks at 2, 3, 5, 7, 10, then every 10 after
 * - Help chats: checks at 1, 2, 3, 5, 7, 10, then every 10 after (fires
 *   immediately after first Q&A)
 *
 * Crossing semantics: each checkpoint fires when the counter has *reached
 * or passed* it since the last check. This matters for autonomous rooms,
 * where the interchange counter is "assistant messages including staff
 * whispers" and a single character turn can bump the count by 5+ — easily
 * skipping past exact 10/20/30 marks. Using `>=` here means the check
 * fires on the first turn after we cross 10, then again after 20, etc.
 */
export function shouldCheckTitleAtInterchange(
  currentInterchange: number,
  lastCheckedInterchange: number,
  chatType?: string
): boolean {
  const isHelpChat = isHelpLikeChatType(chatType)

  // Help-like chats (Help Chat, Brahma Console) fire at interchange 1 (right
  // after first Q&A). Regular chats never check before interchange 2
  const minimumInterchange = isHelpChat ? 1 : 2
  if (currentInterchange < minimumInterchange) {
    return false
  }

  // Fire if we've crossed any not-yet-checked early checkpoint.
  const earlyCheckpoints = isHelpChat ? [1, 2, 3, 5, 7, 10] : [2, 3, 5, 7, 10]
  for (const checkpoint of earlyCheckpoints) {
    if (currentInterchange >= checkpoint && lastCheckedInterchange < checkpoint) {
      return true
    }
  }

  // After 10, fire if the most recently crossed multiple of 10 is one we
  // haven't checked yet. `Math.floor(n / 10) * 10` is the highest multiple
  // of 10 ≤ n; if that's greater than `lastCheckedInterchange`, we've
  // crossed a new boundary since the last check.
  if (currentInterchange >= 10) {
    const lastCrossedMultipleOf10 = Math.floor(currentInterchange / 10) * 10
    if (lastCrossedMultipleOf10 > lastCheckedInterchange) {
      return true
    }
  }

  return false
}

/**
 * Options for generating a context summary
 */
export interface GenerateSummaryOptions {
  /** User ID for API access */
  userId: string
  /** Chat ID to summarize */
  chatId: string
  /** Current connection profile being used */
  connectionProfile: ConnectionProfile
  /** Available connection profiles for fallback */
  availableProfiles: ConnectionProfile[]
  /** Force regeneration even if summary exists */
  forceRegenerate?: boolean
}

/**
 * Result of summary generation
 */
export interface SummaryGenerationResult {
  success: boolean
  summary?: string
  error?: string
  /** Whether the summary was newly generated or already existed */
  wasGenerated: boolean
  /**
   * True when the fold was lost to a cheap-LLM timeout rather than answered.
   * Propagated from the task so the background handler can fail the job
   * instead of reporting a clean finish over a summary that never ran
   * (bug 107).
   */
  timedOut?: boolean
  /**
   * True when the summary was made but not kept: while the model worked, the
   * stored summary or a line the fold had read was changed (#1102). Nothing
   * was written; a caller that owes the chat a summary folds again.
   */
  superseded?: boolean
  /** Token usage for the generation */
  usage?: {
    promptTokens: number
    completionTokens: number
    totalTokens: number
  }
}

interface FoldedTurn {
  /** 1-indexed turn number. */
  turnNumber: number
  /** USER + non-staff ASSISTANT messages composing this turn, chronological. */
  messages: MessageEvent[]
  /** IDs of those messages, for summaryAnchorMessageIds. */
  ids: string[]
}

/**
 * Where a fold of turns `fromTurn`..`throughTurn` stops when a scene close
 * ends inside that batch: at the last whole turn that ends at or before the
 * latest such close, as long as that folds at least one turn. Otherwise the
 * batch's own end. A close's message that was deleted is placed by its time.
 * Pure: exported for tests.
 */
export function foldStopAtClose(
  turns: readonly FoldedTurn[],
  allMessages: readonly ChatEvent[],
  closes: ReadonlyArray<{ throughMessageId: string; throughAt: string }>,
  fromTurn: number,
  throughTurn: number,
): number {
  if (closes.length === 0 || throughTurn < fromTurn) return throughTurn
  const position = new Map(allMessages.map((m, i) => [m.id, i]))
  const turnEnd = (t: FoldedTurn) => Math.max(...t.ids.map(id => position.get(id) ?? -1))
  const turnStart = (t: FoldedTurn) => Math.min(...t.ids.map(id => position.get(id) ?? Infinity))
  const closePosition = (close: { throughMessageId: string; throughAt: string }): number => {
    const at = position.get(close.throughMessageId)
    if (at !== undefined) return at
    const ms = Date.parse(close.throughAt)
    let found = -1
    allMessages.forEach((m, i) => {
      const created = (m as { createdAt?: string }).createdAt
      const t = created ? Date.parse(created) : NaN
      if (Number.isFinite(t) && t <= ms) found = i
    })
    return found
  }
  const first = turns[fromTurn - 1]
  const last = turns[throughTurn - 1]
  if (!first || !last) return throughTurn
  const batchStart = turnStart(first)
  const batchEnd = turnEnd(last)
  const inside = closes.map(closePosition).filter(p => p >= batchStart && p < batchEnd)
  if (inside.length === 0) return throughTurn
  const latest = Math.max(...inside)
  let stop = fromTurn - 1
  for (let t = fromTurn; t <= throughTurn; t++) {
    if (turnEnd(turns[t - 1]) <= latest) stop = t
  }
  return stop >= fromTurn ? stop : throughTurn
}

/**
 * Walk chat history in chronological order, grouping messages into turns.
 * A turn begins on a USER message; trailing non-staff ASSISTANT messages
 * before the next USER message belong to that turn. Staff-authored messages
 * (`systemSender` set) are excluded from summary input but do not affect
 * turn numbering. ASSISTANT-only greeting messages before any USER message
 * are folded into turn 1. Of a regenerated reply only the newest version is
 * read (`lib/chat/swipe-variants.ts`).
 */
export function partitionMessagesIntoTurns(
  allMessages: ChatEvent[],
  chatType?: string,
): FoldedTurn[] {
  const turns: FoldedTurn[] = []
  let currentTurn: FoldedTurn | null = null
  let leadingAssistant: { messages: MessageEvent[]; ids: string[] } | null = null
  // Autonomous rooms have no USER pivot — partition on each character-
  // attributed ASSISTANT message instead. Without this, `turns.length` is
  // permanently 0 for autonomous chats and summarisation always bails with
  // "No messages to summarize". Staff whispers (systemSender set) are still
  // skipped by the filter below.
  const isAutonomous = chatType === 'autonomous'

  for (const msg of withoutSupersededSwipes(allMessages)) {
    if (msg.type !== 'message') continue
    const m = msg as MessageEvent
    if (m.role !== 'USER' && m.role !== 'ASSISTANT') continue
    // A machine-delivered established fact is a Host row, but it is settled
    // truth the summary must carry — kept, as a turn of its own.
    const isMachineFact = isEstablishedFactAnnouncement(m)
    if (m.systemSender && !isMachineFact) continue

    const startsNewTurn = m.role === 'USER'
      || isMachineFact
      || (isAutonomous && m.role === 'ASSISTANT')

    if (startsNewTurn) {
      const turnNumber = turns.length + 1
      const startMessages = leadingAssistant ? [...leadingAssistant.messages, m] : [m]
      const startIds = leadingAssistant ? [...leadingAssistant.ids, m.id] : [m.id]
      currentTurn = { turnNumber, messages: startMessages, ids: startIds }
      turns.push(currentTurn)
      leadingAssistant = null
    } else if (currentTurn) {
      currentTurn.messages.push(m)
      currentTurn.ids.push(m.id)
    } else {
      leadingAssistant = leadingAssistant ?? { messages: [], ids: [] }
      leadingAssistant.messages.push(m)
      leadingAssistant.ids.push(m.id)
    }
  }

  return turns
}

/**
 * What the running summary may read: every row but those that are left out of the
 * room's text (`isLeftOutOfRoomText`). The summary is posted to the whole room and
 * copied into every participant's vault, where it is embedded, so a line meant for one
 * seat never enters it, and neither does one that drew on a file closed to embedding.
 * Such a line is therefore no turn of the fold and no anchor either: it stays word for
 * word in the history of the seats that heard it.
 */
export function withoutLinesLeftOut(messages: readonly ChatEvent[]): ChatEvent[] {
  return messages.filter(m => m.type !== 'message' || !isLeftOutOfRoomText(m))
}

/**
 * How many of `turns` the running summary has absorbed. That is the chat's
 * `lastSummaryTurn`, unless the messages the summary covers end sooner: a count
 * kept from when every version of a regenerated line, or every whisper, was a
 * turn of its own overshoots, and would step the next fold over turns nobody
 * has read.
 *
 * The last turn the summary reaches counts only if it was read to its end. A
 * line nobody has folded can join it later, when the whisper that used to open
 * its own turn is left out; that turn is then folded again, since reading a
 * line twice does less harm than never reading it. Only the last turn is
 * opened again: a line without an anchor further back (a covered reply
 * regenerated before that cleared the summary) must not send the fold back
 * over everything after it. A summary whose anchors are all outside `turns`
 * was made of whispers alone, so it covers none of them. Exported for tests.
 */
export function turnsFolded(
  turns: readonly FoldedTurn[],
  chat: { lastSummaryTurn?: number | null; summaryAnchorMessageIds?: readonly string[] | null },
): number {
  const counted = chat.lastSummaryTurn ?? 0
  const anchors = new Set(chat.summaryAnchorMessageIds ?? [])
  if (counted === 0 || anchors.size === 0) return counted
  let covered = 0
  turns.forEach((turn, i) => { if (turn.ids.some((id) => anchors.has(id))) covered = i + 1 })
  const lastLine = turns[covered - 1]?.ids.at(-1)
  if (lastLine !== undefined && !anchors.has(lastLine)) covered -= 1
  return Math.min(counted, covered)
}

/**
 * Render folded turns for the fold prompt. Every line carries a speaker label
 * resolved from the chat's seats — a bare `USER:` / `ASSISTANT:` transcript is
 * what let a model invent a name for the character nobody happened to address
 * (bug 161). Exported for tests.
 */
export function turnsToChatMessages(
  turns: FoldedTurn[],
  names: SpeakerNames,
): Array<ChatMessage & { speaker: string; createdAt?: string | null }> {
  const result: Array<ChatMessage & { speaker: string; createdAt?: string | null }> = []
  for (const t of turns) {
    for (const m of t.messages) {
      // A machine fact rides under the fixed `Established fact` label
      // (speakerLabel); a seat line keeps its speaker and gets the seat frame.
      const kind = establishedFactKindOf(m)
      result.push({
        speaker: speakerLabel(m, names),
        role: kind === 'announcement' ? 'user' : m.role.toLowerCase() as 'user' | 'assistant',
        content: kind === 'seat' ? frameEstablishedFact(m.content, { kind, voice: 'plain' }) : m.content,
        // Message dates feed the fold summary's Timeline section.
        createdAt: m.createdAt ?? null,
      })
    }
  }
  return result
}

/**
 * Folds running in this process, keyed by chat. A fold takes tens of seconds
 * and only advances `lastSummaryTurn` when it finishes, so in a group chat the
 * next character's reply used to read the same un-advanced anchor, pass the
 * gate again and start a second fold over the same turns. Each fold retitled
 * the chat and each retitle queued a story background, so the operator got
 * two pictures back to back and never saw the first. One fold per chat at a
 * time; a caller that arrives mid-fold shares its result.
 */
const folds = createSingleFlight<SummaryGenerationResult>('chat.contextSummary.folds')

/** True while a fold for this chat is running in this process. */
export function isContextSummaryFoldInFlight(chatId: string): boolean {
  return folds.peek(chatId) !== undefined
}

/** Resolves once no fold for this chat is running in this process, however the last one ended. */
export async function whenContextSummaryFoldsSettled(chatId: string): Promise<void> {
  for (let fold = folds.peek(chatId); fold; fold = folds.peek(chatId)) {
    await fold.catch(() => undefined)
  }
}

/**
 * Generate or update a context summary for a chat using the rolling-window
 * fold cadence. Caller is expected to have run the gate (or to set
 * `forceRegenerate` for an unconditional T_hard rebuild). Single-flight per
 * chat: a call made while a fold for the same chat is running joins it.
 */
export function generateContextSummary(
  options: GenerateSummaryOptions
): Promise<SummaryGenerationResult> {
  if (folds.peek(options.chatId)) {
    logger.debug('[Context Summary] Fold already running; joining it', {
      chatId: options.chatId,
      forceRegenerate: options.forceRegenerate === true,
    })
  }
  return folds.run(options.chatId, () => runContextSummaryFold(options))
}

async function runContextSummaryFold(
  options: GenerateSummaryOptions
): Promise<SummaryGenerationResult> {
  const {
    userId,
    chatId,
    connectionProfile,
    availableProfiles,
    forceRegenerate = false,
  } = options

  const repos = getRepositories()

  // What chooses the model that reads the chat. The fold asks for itself: a
  // turn goes on with the default of a damaged preference, and its copy would
  // send the chat to a model nobody chose. Outside the `try`, so a failure is
  // the caller's to log or to fail on, and no summary that merely was not made.
  const preferences = await getInstanceSettings({ require: MODEL_ROUTE_PREFERENCES })

  try {
    const chat = await repos.chats.findById(chatId)
    if (!chat) {
      return { success: false, error: 'Chat not found', wasGenerated: false }
    }

    let cheapLLM = getCheapLLMProvider(
      connectionProfile,
      {
        strategy: preferences.cheapLLMSettings.strategy,
        userDefinedProfileId: preferences.cheapLLMSettings.userDefinedProfileId ?? undefined,
        defaultCheapProfileId: preferences.cheapLLMSettings.defaultCheapProfileId ?? undefined,
        fallbackToLocal: preferences.cheapLLMSettings.fallbackToLocal,
      },
      availableProfiles
    )

    if (!cheapLLM) {
      return { success: false, error: 'No cheap LLM provider available', wasGenerated: false }
    }

    if (shouldUseUncensoredRoute(chat)) {
      const conciergePolicy = resolveConciergeSettings(preferences, chat)
      logger.debug('[Context Summary] Unmoderated chat; resolving uncensored cheap LLM', {
        chatId,
        conciergeSource: conciergePolicy.source,
        routeDirect: conciergePolicy.routeDirect,
      })
      cheapLLM = resolveUncensoredCheapLLMSelection(
        cheapLLM,
        true,
        conciergePolicy,
        availableProfiles
      )
    }

    // Read once without the versions a regenerate replaced: the fold, its stats
    // and its memory passes all take the newest version as what was said.
    const allChatMessages = withoutSupersededSwipes(await repos.chats.getMessages(chatId))
    const roomMessages = withoutLinesLeftOut(allChatMessages)
    if (roomMessages.length < allChatMessages.length) {
      logger.debug('[Context Summary] Left out of the fold what is no part of the room\'s text', {
        chatId,
        leftOut: allChatMessages.length - roomMessages.length,
      })
    }
    const allTurns = partitionMessagesIntoTurns(roomMessages, chat.chatType)
    const currentTurn = allTurns.length

    if (currentTurn === 0) {
      return { success: false, error: 'No messages to summarize', wasGenerated: false }
    }

    const lastFoldedTurn = turnsFolded(allTurns, chat)
    if (lastFoldedTurn !== (chat.lastSummaryTurn ?? 0)) {
      logger.debug('[Context Summary] Stored turn count corrected to what the summary covers', {
        chatId,
        storedTurn: chat.lastSummaryTurn ?? 0,
        lastFoldedTurn,
        anchorCount: chat.summaryAnchorMessageIds?.length ?? 0,
      })
    }

    // Decide what range of turns to fold. T_hard absorbs everything up to the
    // tail floor in a single from-scratch call; the regular fold path takes
    // the next FOLD_TURN_BATCH turns and updates the prior summary.
    const isHardRebuild = forceRegenerate
    let foldFromTurn: number
    let foldThroughTurn: number
    if (isHardRebuild) {
      foldFromTurn = 1
      foldThroughTurn = Math.max(1, currentTurn - FOLD_TAIL_FLOOR)
    } else {
      foldFromTurn = lastFoldedTurn + 1
      foldThroughTurn = Math.min(lastFoldedTurn + FOLD_TURN_BATCH, currentTurn - FOLD_TAIL_FLOOR)
      // A scene close that ends inside the batch stops the fold at the last
      // whole turn that ends at or before it. The fold only ever stops short:
      // it never reaches past its batch for a boundary.
      if (foldThroughTurn >= foldFromTurn) {
        try {
          const closes = await repos.chatSceneCloses.findByChatId(chatId)
          const stopped = foldStopAtClose(allTurns, allChatMessages, closes, foldFromTurn, foldThroughTurn)
          if (stopped !== foldThroughTurn) {
            logger.debug('[Context Summary] Fold stopped short at a scene close', {
              chatId,
              foldFromTurn,
              batchThroughTurn: foldThroughTurn,
              stoppedAtTurn: stopped,
            })
            foldThroughTurn = stopped
          }
        } catch (error) {
          logger.warn('[Context Summary] Could not read scene closes; folding the whole batch', {
            chatId,
            error: getErrorMessage(error),
          })
        }
      }
    }

    if (foldThroughTurn < foldFromTurn) {
      return { success: false, error: 'Not enough turns to fold', wasGenerated: false }
    }

    const turnsToFold = allTurns.slice(foldFromTurn - 1, foldThroughTurn)
    const speakerNames = await loadSpeakerNames(chat)
    const unresolvedParticipantIds = chat.participants
      .filter(p => !speakerNames.has(p.id))
      .map(p => p.id)
    logger.debug('[Context Summary] Resolved speaker names for fold', {
      chatId,
      seatCount: chat.participants.length,
      resolvedCount: speakerNames.size,
      unresolvedParticipantIds,
    })
    const newTurnsContent = turnsToChatMessages(turnsToFold, speakerNames)
    const foldedFacts = countEstablishedFacts(turnsToFold.flatMap(t => t.messages))
    if (foldedFacts.seat + foldedFacts.announcement > 0) {
      logger.debug('[Context Summary] Folding established facts', {
        chatId,
        seatLines: foldedFacts.seat,
        machineFacts: foldedFacts.announcement,
      })
    }

    if (newTurnsContent.length === 0) {
      return { success: false, error: 'No content in turns to fold', wasGenerated: false }
    }

    const priorSummary = isHardRebuild ? null : (chat.contextSummary ?? null)

    const foldResult = await foldChatSummary(
      { priorSummary, newTurns: newTurnsContent },
      cheapLLM,
      userId,
      chatId,
    )

    if (!foldResult.success || !foldResult.result) {
      return {
        success: false,
        error: foldResult.error || 'Failed to fold summary',
        wasGenerated: false,
        timedOut: foldResult.timedOut,
      }
    }

    const newSummary: string = foldResult.result
    const result: SummaryGenerationResult = {
      success: true,
      summary: newSummary,
      wasGenerated: true,
      usage: foldResult.usage,
    }

    // Anchor every conversation message in turns 1 through foldThroughTurn
    // so the edit-aware invalidation hook clears the summary when a covered
    // message is touched. Recompute (don't append) so the set is always
    // consistent with the current fold boundary.
    const summaryAnchorMessageIds = allTurns
      .slice(0, foldThroughTurn)
      .flatMap(t => t.ids)

    // Row, whisper and vault copies go together or not at all, decided in the
    // parent against the rows as they are now.
    const stored = await storeFoldedSummary({
      chatId,
      summary: newSummary,
      expectedGeneration: chat.compactionGeneration ?? 0,
      ...(isHardRebuild ? {} : { expectedPriorSummary: priorSummary }),
      summaryAnchorMessageIds,
      coveredLinesDigest: coveredLinesDigest(roomMessages, summaryAnchorMessageIds),
      lastSummaryTurn: foldThroughTurn,
      ...(isHardRebuild ? { lastFullRebuildTurn: currentTurn } : {}),
    })
    if (!stored.stored) {
      logger.info('[Context Summary] Dropped a summary that was out of date before it was finished', {
        chatId,
        reason: stored.reason,
        foldFromTurn,
        foldThroughTurn,
      })
      // The call was still made and paid for.
      await recordFoldCost(chatId, cheapLLM, foldResult.usage)
      return {
        success: false,
        error: 'The chat changed while its summary was being written',
        wasGenerated: false,
        superseded: true,
      }
    }

    // Relevance drifts as the conversation advances, so re-run ONLY the
    // relevant-past-conversations search against the fresh summary and post a
    // refreshed Commonplace Book whisper to each present character. Ordering is
    // deliberate: the vault summary above is written first, so this search reads
    // the fresh corpus rather than racing it. Best-effort — never fails a fold.
    try {
      await refreshRelevantConversationsOnFold({
        chatId,
        summary: newSummary,
        userId,
        embeddingProfileId: undefined,
        maxContext: connectionProfile.maxContext ?? null,
      })
    } catch (e) {
      logger.error('[Context Summary] Failed to refresh relevant conversations:', { chatId }, e instanceof Error ? e : new Error(String(e)))
    }

    // The summary's own cost event goes down first: it needs nothing below,
    // and the work below finishes in no fixed order.
    await recordFoldCost(chatId, cheapLLM, result.usage)

    // What follows the summary — the two fold memory passes and the title —
    // reads the summary just written and nothing of each other's, so their
    // model calls are made together through one gate, at most
    // `chatParallelCalls.maxParallelCalls` at a time. An autonomous room waits
    // on all of it before its next turn, which is what this saves.
    const { maxParallelCalls } = await readOr(ChatParallelCallsSettingsSchema.parse({}), getChatParallelCallsSettings, 'the fold goes on at the default number of calls at once')
    const modelCalls = createCallGate(maxParallelCalls)
    warnIfParallelCallsOnLocal(cheapLLM, modelCalls.limit, 'summary fold', { chatId })
    const foldTranscript = allChatMessages.filter(
      (m): m is MessageEvent => m.type === 'message',
    ) as unknown as MessageEvent[]
    logger.debug('[Context Summary] Running the fold\'s memory passes and title together', {
      chatId,
      atOnce: modelCalls.limit,
      titleSkipped: chat.isManuallyRenamed === true,
    })
    const tail: Array<Promise<void>> = [
      runFoldMemoryPasses({
        chatId,
        userId,
        // With the new summary's anchors: they decide which holders see it.
        chat: { ...chat, summaryAnchorMessageIds },
        foldTranscript,
        // The stretch as it was stored, whispers included: these passes work
        // per character and give each one only the whispers it was party to.
        foldWindowMessages: foldedStretch(allChatMessages, allTurns, foldFromTurn, foldThroughTurn),
        connectionProfile,
        newSummary,
        modelCalls,
      }),
    ]
    // A hand-renamed chat keeps its title, so don't pay for one (bug 164).
    // applyAutoTitle re-checks after the call in case the user renames mid-flight.
    if (chat.isManuallyRenamed) {
      logger.debug('[Context Summary] Chat renamed by hand; skipping fold title', { chatId })
    } else {
      tail.push(generateFoldTitle({
        chatId,
        userId,
        helpLike: isHelpLikeChatType(chat.chatType),
        newSummary,
        cheapLLM,
        modelCalls,
      }))
    }
    await Promise.all(tail)

    return result
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error),
      wasGenerated: false,
    }
  }
}

/** File what the fold's model call cost. Best-effort: never throws. */
async function recordFoldCost(
  chatId: string,
  cheapLLM: { provider: Parameters<typeof estimateMessageCost>[0]; modelName: string },
  usage: SummaryGenerationResult['usage'],
): Promise<void> {
  if (!usage || (usage.promptTokens <= 0 && usage.completionTokens <= 0)) return
  try {
    const costResult = await estimateMessageCost(
      cheapLLM.provider,
      cheapLLM.modelName,
      usage.promptTokens,
      usage.completionTokens
    )
    await createContextSummaryEvent(chatId, usage, cheapLLM.provider, cheapLLM.modelName, costResult.cost)
  } catch (e) {
    logger.error('[Context Summary] Failed to create system event:', {}, e instanceof Error ? e : new Error(String(e)))
  }
}

/**
 * One at a time per chat, in the parent: storing a fold, withdrawing the
 * summary, rewriting it in place and copying it out again. Each reads the row, decides, and then
 * writes the row, the whisper and the vault copies; run together, one would
 * put back what the other had just taken out (#1102). A withdrawal that waits
 * here behind a fold sees the summary that fold stored and withdraws that.
 */
const summaryWriteLock = createKeyedLock('chat.contextSummary.write')

/** What a fold hands over to be stored. Plain data: it may cross the host-RPC wire. */
export interface FoldedSummary {
  chatId: string
  summary: string
  /** The row's `compactionGeneration` when the fold read it. */
  expectedGeneration: number
  /**
   * The stored summary the fold extended. Left out by a rebuild from scratch,
   * which read none.
   */
  expectedPriorSummary?: string | null
  /** Every line the new summary covers. */
  summaryAnchorMessageIds: string[]
  /** `coveredLinesDigest` of those lines as the fold read them. */
  coveredLinesDigest: string | null
  lastSummaryTurn: number
  lastFullRebuildTurn?: number
}

export type StoreFoldedSummaryResult =
  | { stored: true; generation: number }
  | { stored: false; reason: 'chat-gone' | 'summary-changed' | 'lines-changed' }

/**
 * A fingerprint of what the fold reads of each covered line: who said it, its
 * words, and whether it is an established fact. Null when a line is no longer
 * among `roomMessages` (deleted, replaced by a newer version, or whispered).
 */
function coveredLinesDigest(roomMessages: readonly ChatEvent[], ids: readonly string[]): string | null {
  const byId = new Map(roomMessages.map(m => [m.id, m]))
  const hash = createHash('sha256')
  for (const id of ids) {
    const m = byId.get(id) as MessageEvent | undefined
    if (!m) return null
    hash.update(JSON.stringify([m.id, m.role, m.participantId ?? null, establishedFactKindOf(m) ?? null, m.content]))
  }
  return hash.digest('hex')
}

/**
 * Store a finished fold: the chat row, the Librarian's whisper and the vault
 * copies, unless the summary or a covered line changed while the model worked;
 * then nothing is written. The only way a fold's result is stored.
 *
 * It always runs in the parent. A fold in the job child (an autonomous room's
 * turn, a CONTEXT_SUMMARY job) sends it over host-RPC, so it commits at once
 * and is not part of the job's buffered writes: those are applied when the job
 * ends, unchecked, and the child could not learn the answer.
 */
async function storeFoldedSummary(fold: FoldedSummary): Promise<StoreFoldedSummaryResult> {
  if (!isJobChild()) return storeFoldedSummaryOnHost(fold)
  logger.debug('[Context Summary] Job child: asking the parent to store the fold', { chatId: fold.chatId })
  const { callHost } = await import('@/lib/background-jobs/child/host-rpc-client')
  return callHost<StoreFoldedSummaryResult>('storeFoldedSummary', fold)
}

/** The parent's half of `storeFoldedSummary` (the host-RPC entry point). */
export function storeFoldedSummaryOnHost(fold: FoldedSummary): Promise<StoreFoldedSummaryResult> {
  const { chatId, summary, summaryAnchorMessageIds } = fold
  return summaryWriteLock(chatId, async () => {
    const repos = getRepositories()
    const chat = await repos.chats.findById(chatId)
    if (!chat) return { stored: false, reason: 'chat-gone' }

    const generation = chat.compactionGeneration ?? 0
    // The words are compared too: search and replace rewrites a summary in
    // place and leaves its generation alone.
    const rewritten = fold.expectedPriorSummary !== undefined
      && (chat.contextSummary ?? null) !== fold.expectedPriorSummary
    if (generation !== fold.expectedGeneration || rewritten) {
      logger.debug('[Context Summary] The stored summary changed during the fold', {
        chatId, generation, expectedGeneration: fold.expectedGeneration, rewritten,
      })
      return { stored: false, reason: 'summary-changed' }
    }

    // A line only this fold has read is no anchor of the stored summary, so
    // the invalidation hook had nothing to withdraw when it changed. An edit
    // that lands after this read finds the new anchors: its hook waits for
    // this lock.
    const events = withoutSupersededSwipes(await repos.chats.getMessages(chatId))
    const digest = coveredLinesDigest(withoutLinesLeftOut(events), summaryAnchorMessageIds)
    if (digest === null || digest !== fold.coveredLinesDigest) {
      logger.debug('[Context Summary] A line changed during the fold that read it', {
        chatId, coveredCount: summaryAnchorMessageIds.length, lineGone: digest === null,
      })
      return { stored: false, reason: 'lines-changed' }
    }

    const newGeneration = generation + 1
    const stored = await repos.chats.update(chatId, {
      contextSummary: summary,
      compactionGeneration: newGeneration,
      lastSummaryTurn: fold.lastSummaryTurn,
      summaryAnchorMessageIds,
      ...(fold.lastFullRebuildTurn !== undefined ? { lastFullRebuildTurn: fold.lastFullRebuildTurn } : {}),
      updatedAt: new Date().toISOString(),
    })
    if (stored === null) return { stored: false, reason: 'chat-gone' }
    logger.debug('[Context Summary] Fold stored on the chat', {
      chatId, newGeneration, lastSummaryTurn: fold.lastSummaryTurn, summaryLength: summary.length,
    })

    // Sweep prior Librarian summary whispers from older generations, then
    // post the fresh one. Whispers from the new generation are left
    // untouched. Legacy unanchored whispers are identified by content prefix.
    // The summary is stored by now, so the room is told of it in any case.
    await trySweepSummaryWhispers(chatId, newGeneration, events)
    try {
      await postLibrarianSummaryAnnouncement({
        chatId,
        summary,
        targetParticipantIds: null,
        summaryAnchor: { compactionGeneration: newGeneration },
      })
    } catch (e) {
      logger.error('[Context Summary] Failed to post broadcast summary whisper:', { chatId }, e instanceof Error ? e : new Error(String(e)))
    }

    // Mirror the fresh summary into the participant characters' vaults under
    // "Conversation Summaries/" (Commonplace Book retrieval — Part A), except
    // for one that has no access to the history it covers (#1024). The UUID
    // in the file's frontmatter lets this replace its own prior file across
    // renames. Best-effort: a vault-write failure must never fail the summary.
    try {
      await mirrorSummaryToVaults({
        chat: { ...chat, summaryAnchorMessageIds },
        summary,
        summaryGeneration: newGeneration,
        events,
      })
    } catch (e) {
      logger.error('[Context Summary] Failed to mirror summary into character vaults:', { chatId }, e instanceof Error ? e : new Error(String(e)))
    }
    return { stored: true, generation: newGeneration }
  })
}

/**
 * The rows of turns `fromTurn`..`throughTurn` with everything stored between
 * them, from just after the turn before.
 */
function foldedStretch(
  messages: readonly ChatEvent[],
  turns: readonly FoldedTurn[],
  fromTurn: number,
  throughTurn: number,
): MessageEvent[] {
  const lastIdOf = (turnNumber: number) => turns[turnNumber - 1]?.ids.at(-1)
  const start = fromTurn > 1 ? messages.findIndex(m => m.id === lastIdOf(fromTurn - 1)) + 1 : 0
  const end = messages.findIndex(m => m.id === lastIdOf(throughTurn)) + 1
  return messages.slice(start, end).filter((m): m is MessageEvent => m.type === 'message')
}

/**
 * The two fold memory passes — the episode pass and the fold-grain OTHER pass
 * — on one extraction context: the chat, its cast, the project, the
 * Concierge-resolved cheap LLM and its uncensored fallback (bug 213), all read
 * once. Each reads from its own cursor through the end of the folded window,
 * so a hard rebuild's turns-1..N window only reads what that pass has not
 * (bug 207). The transcript the fold already read places the cursors.
 *
 * The passes start together, so their model calls overlap (through the
 * context's gate); the OTHER pass admits nothing until the episode pass has
 * finished, so the episode records land first, as when the passes ran one
 * after the other. Best-effort: a failed memory pass never fails the fold.
 */
async function runFoldMemoryPasses(input: {
  chatId: string
  userId: string
  chat: ChatMetadata
  foldTranscript: MessageEvent[]
  foldWindowMessages: MessageEvent[]
  connectionProfile: ConnectionProfile
  newSummary: string
  modelCalls: CallGate
}): Promise<void> {
  const { chatId, foldWindowMessages } = input
  try {
    const extraction = await buildExtractionContext(chatId, input.userId, {
      chat: input.chat,
      messages: input.foldTranscript,
      connectionProfile: input.connectionProfile,
      chatContextSummary: input.newSummary,
      summaryReaders,
      modelCalls: input.modelCalls,
    })
    // Episodic spine: 0–2 dated episode records over the folded window,
    // linked to the window's per-turn fragments.
    const episode = runFoldPass(extraction, 'episode-fold', { windowMessages: foldWindowMessages })
    // What each present character took away about the others across the
    // folded window, each thread stated once ('fold' and 'hybrid' modes).
    const other = runFoldPass(extraction, 'other-fold', { windowMessages: foldWindowMessages, admitAfter: episode })
    await Promise.all([episode, other])
  } catch (e) {
    logger.error('[Context Summary] Fold memory passes failed:', { chatId }, e instanceof Error ? e : new Error(String(e)))
  }
}

/**
 * The title a fresh summary suggests, applied through `applyAutoTitle` (a
 * changed title is the Lantern's scene-change cue, same as the checkpoint
 * title check — bug 163). Its one model call goes through the fold's gate.
 * Best-effort: never throws.
 */
async function generateFoldTitle(input: {
  chatId: string
  userId: string
  helpLike: boolean
  newSummary: string
  cheapLLM: Parameters<typeof generateTitleFromSummary>[1]
  modelCalls: CallGate
}): Promise<void> {
  const { chatId, userId, newSummary, cheapLLM } = input
  try {
    const titleResult = await input.modelCalls.run(() => input.helpLike
      ? generateHelpChatTitleFromSummary(newSummary, cheapLLM, userId, chatId)
      : generateTitleFromSummary(newSummary, cheapLLM, userId, chatId))
    if (titleResult.success && titleResult.result) {
      // The title is paid for, and the settings only decide on a new background.
      const chatSettings = await readOr(null, getInstanceSettings, 'the title is kept and no new background is drawn for it')
      const outcome = await applyAutoTitle({
        userId,
        chatId,
        title: titleResult.result,
        chatSettings,
        source: 'summary-fold',
      })
      logger.info(`[Context Summary] Generated title for chat ${chatId}: ${titleResult.result}`, { outcome })

      if (titleResult.usage && (titleResult.usage.promptTokens > 0 || titleResult.usage.completionTokens > 0)) {
        try {
          const titleCostResult = await estimateMessageCost(
            cheapLLM.provider,
            cheapLLM.modelName,
            titleResult.usage.promptTokens,
            titleResult.usage.completionTokens
          )
          await createTitleGenerationEvent(
            chatId,
            titleResult.usage,
            cheapLLM.provider,
            cheapLLM.modelName,
            titleCostResult.cost
          )
        } catch (e) {
          logger.error('[Context Summary] Failed to create title generation system event:', {}, e instanceof Error ? e : new Error(String(e)))
        }
      }
    } else {
      logger.warn(`[Context Summary] Failed to generate title for chat ${chatId}: ${titleResult.error}`)
    }
  } catch (titleError) {
    logger.error(`[Context Summary] Error generating title for chat ${chatId}:`, {}, titleError instanceof Error ? titleError : new Error(String(titleError)))
  }
}

/**
 * Take the Librarian's summary whispers older than `generation` out of the
 * chat. They ride at the head of the model's history, so one left behind goes
 * on telling what its summary told. A whisper from before generations were
 * recorded is known by its opening words. `events` is the transcript, when the
 * caller has just read it.
 */
async function sweepSummaryWhispers(chatId: string, generation: number, events?: readonly ChatEvent[]): Promise<void> {
  const repos = getRepositories()
  const priorSummaryIds = (events ?? await repos.chats.getMessages(chatId))
    .filter((m): m is MessageEvent => m.type === 'message')
    .filter(m => {
      if (m.systemSender !== 'librarian') return false
      if (m.summaryAnchor) {
        return m.summaryAnchor.compactionGeneration < generation
      }
      return typeof m.content === 'string' && m.content.startsWith(SUMMARY_CONTENT_PREFIX)
    })
    .map(m => m.id)
  if (priorSummaryIds.length === 0) return
  const removed = await repos.chats.deleteMessagesByIds(chatId, priorSummaryIds)
  logger.info('[Context Summary] Swept prior broadcast summary whispers', { chatId, removed, generation })
}

/** {@link sweepSummaryWhispers} for a caller that goes on without it. Never throws. */
async function trySweepSummaryWhispers(chatId: string, generation: number, events?: readonly ChatEvent[]): Promise<void> {
  try {
    await sweepSummaryWhispers(chatId, generation, events)
  } catch (error) {
    // The next fold sweeps it.
    logger.warn('[Context Summary] Could not take the old summary whisper out of the chat', {
      chatId,
      generation,
      error: getErrorMessage(error),
    })
  }
}

/**
 * Take the copies of a withdrawn summary out of the participants' vaults.
 * Nothing else would: a chat that gets no new reply, or is now too short to
 * fold, never replaces them. Never throws, because the chat row is the summary
 * of record and is already cleared.
 *
 * An archived character is swept too, though a fold does not write to one:
 * removing a file cannot bring back the folder the archive packed away. The
 * copy inside the archive bundle is out of reach here. It returns when the
 * character is rehydrated and stays until the chat's next summary.
 */
async function removeSummaryCopiesFromVaults(chat: ChatMetadata): Promise<void> {
  const participantCharacterIds = Array.from(
    new Set((chat.participants ?? []).map(p => p.characterId).filter(Boolean))
  )
  if (participantCharacterIds.length === 0) return
  try {
    await removeConversationSummariesFromVaults({ chatId: chat.id, participantCharacterIds })
    logger.debug('[Context Summary] Swept the withdrawn summary from the participants’ vaults', {
      chatId: chat.id,
      characterCount: participantCharacterIds.length,
    })
  } catch (error) {
    logger.warn('[Context Summary] Could not take the old summary out of the participants’ vaults', {
      chatId: chat.id,
      error: getErrorMessage(error),
    })
  }
}

/**
 * Withdraw a chat's running summary from everywhere it is kept: clear the chat
 * row, take the summary's whisper out of the chat so the next turn does not
 * read the old summary from there, and take its copy out of every participant's
 * vault, where search, the Scriptorium and the document tools would go on
 * reading it. The invalidation hook and `?action=rebuild-summary` both come
 * here; nothing else clears a stored summary. The next fold writes the whisper
 * and the copies afresh.
 *
 * The summary, its anchors and the fold cursor (`lastSummaryTurn`) go in one
 * update, so no fold can advance a cursor over a summary that is already gone.
 * `compactionGeneration` is bumped so downstream caches and the whisper sweep
 * refresh in step. `lastFullRebuildTurn` is zeroed only on request: zeroing it
 * sends a chat past `T_HARD_TURN_THRESHOLD` into the single-shot rebuild.
 *
 * Works from the chat even when it has no summary now, so copies left behind by
 * an earlier failure go too. Throws when the row cannot be cleared, and then
 * touches nothing else; the whisper and the copies are best-effort.
 *
 * A fold already running is not stopped. It finds the generation moved when it
 * comes to store its result, and drops it (`storeFoldedSummaryOnHost`). One that
 * is storing right now is waited for and withdrawn with the rest, which is why
 * the row is read again here: `chat` may be from before it. Runs in the parent.
 *
 * @returns the chat's new `compactionGeneration`
 */
export function withdrawContextSummary(
  chat: ChatMetadata,
  options: { resetFullRebuildTurn: boolean },
): Promise<number> {
  return summaryWriteLock(chat.id, async () =>
    withdrawUnderLock((await getRepositories().chats.findById(chat.id)) ?? chat, options))
}

/** `withdrawContextSummary` for a caller that holds the lock and has just read `chat`. */
async function withdrawUnderLock(
  chat: ChatMetadata,
  options: { resetFullRebuildTurn: boolean },
): Promise<number> {
  const chatId = chat.id
  const newGeneration = (chat.compactionGeneration ?? 0) + 1
  await getRepositories().chats.update(chatId, {
    contextSummary: null,
    summaryAnchorMessageIds: [],
    compactionGeneration: newGeneration,
    lastSummaryTurn: 0,
    ...(options.resetFullRebuildTurn ? { lastFullRebuildTurn: 0 } : {}),
    updatedAt: new Date().toISOString(),
  })
  logger.debug('[Context Summary] Withdrew the running summary', {
    chatId,
    newGeneration,
    hadSummary: Boolean(chat.contextSummary),
    resetFullRebuildTurn: options.resetFullRebuildTurn,
  })

  await trySweepSummaryWhispers(chatId, newGeneration)
  await removeSummaryCopiesFromVaults(chat)
  return newGeneration
}

/**
 * Edit/delete/regenerate/re-attribute invalidation hook. When a conversation
 * message is edited, deleted, regenerated or moved to another speaker, withdraw
 * the running summary (`withdrawContextSummary`) if the changed message ID was
 * part of the set that fed it. Resets `lastFullRebuildTurn` too, so the next
 * fold rebuilds from scratch.
 *
 * Called with one or more message IDs (a single edit, the swipe-group IDs the
 * delete and regenerate paths collect, or every line a bulk re-attribution
 * moved, in one call), after the change is written. Returns true when the
 * summary was invalidated; false when none of the IDs were covered. A line that
 * only a running fold has read is not covered yet: that fold sees the line has
 * changed and drops its own result (`storeFoldedSummaryOnHost`).
 */
export async function invalidateContextSummaryIfMessageCovered(
  chatId: string,
  messageIds: string[],
): Promise<boolean> {
  if (messageIds.length === 0) return false

  try {
    return await summaryWriteLock(chatId, async () => {
      const chat = await getRepositories().chats.findById(chatId)
      if (!chat || !chat.contextSummary) return false

      const covered = chat.summaryAnchorMessageIds ?? []
      if (covered.length === 0) return false

      const coveredSet = new Set(covered)
      const intersects = messageIds.some(id => coveredSet.has(id))
      if (!intersects) return false

      const newGeneration = await withdrawUnderLock(chat, { resetFullRebuildTurn: true })
      logger.info('[Context Summary] Invalidated on covered message change', {
        chatId,
        changedMessageCount: messageIds.length,
        coveredCount: covered.length,
        newGeneration,
      })
      return true
    })
  } catch (error) {
    logger.error('[Context Summary] Invalidation hook failed', { chatId },
      error instanceof Error ? error : new Error(String(error)))
    return false
  }
}

/**
 * Rewrite the words of a chat's running summary without re-folding it: search
 * and replace renaming a thing the summary mentions. The summary still covers
 * the same turns, so the fold anchors and the generation stay as they are;
 * only the text changes, on the chat row and in the copy kept in every
 * participant's vault (`Conversation Summaries/`), which is re-chunked and
 * queued for embedding by its own write.
 *
 * `rewrite` returns the new text; returning the text it was given means
 * "nothing to change". A summary that is only the scenario the chat was
 * created with (the pre-4.1 shape, `isScenarioSeededSummary`) is left alone:
 * every reader treats it as no summary at all, and rewriting it would make it
 * look like a real one.
 *
 * The Librarian's whisper that carries the summary into the transcript is a
 * chat message and is rewritten with the staff's other lines, not here.
 *
 * A fold that is running over the old words drops its result when it finishes
 * (`storeFoldedSummaryOnHost`).
 *
 * @returns true when the summary was rewritten
 */
export function rewriteContextSummary(
  chatId: string,
  rewrite: (summary: string) => string,
): Promise<boolean> {
  return summaryWriteLock(chatId, () => rewriteUnderLock(chatId, rewrite))
}

async function rewriteUnderLock(
  chatId: string,
  rewrite: (summary: string) => string,
): Promise<boolean> {
  const repos = getRepositories()
  const chat = await repos.chats.findById(chatId)
  if (!chat || !chat.contextSummary || isScenarioSeededSummary(chat)) return false

  const newSummary = rewrite(chat.contextSummary)
  if (newSummary === chat.contextSummary) return false

  if ((await repos.chats.update(chatId, { contextSummary: newSummary })) === null) return false
  logger.debug('[Context Summary] Rewrote the running summary in place', {
    chatId,
    lengthBefore: chat.contextSummary.length,
    lengthAfter: newSummary.length,
  })

  // Mirror the rewritten text into the participants' vaults, as a fold does.
  // Best-effort: the chat row is the summary of record.
  try {
    await mirrorSummaryToVaults({
      chat,
      summary: newSummary,
      summaryGeneration: chat.compactionGeneration ?? 0,
      events: await repos.chats.getMessages(chatId),
    })
  } catch (e) {
    logger.error('[Context Summary] Failed to mirror a rewritten summary into character vaults:', { chatId }, e instanceof Error ? e : new Error(String(e)))
  }
  return true
}

export interface RemirrorSummaryResult {
  /** False when the chat has no summary now, or nobody to give it to. */
  mirrored: boolean
  /** Characters given a copy. */
  written: number
  /** Characters without the history the summary covers, whose copy was taken away. */
  withheld: number
}

/**
 * Copy the summary a chat has now into its characters' vaults again: the
 * regenerate job's step for one chat. The summary is read and the copies
 * written under the lock, always in the parent, so a summary withdrawn or
 * replaced since the job listed its chats is not put back (#1102). Throws when
 * the write fails as a whole.
 */
export async function remirrorContextSummary(chatId: string): Promise<RemirrorSummaryResult> {
  if (!isJobChild()) return remirrorContextSummaryOnHost(chatId)
  logger.debug('[Context Summary] Job child: asking the parent to copy the summary to the vaults', { chatId })
  const { callHost } = await import('@/lib/background-jobs/child/host-rpc-client')
  return callHost<RemirrorSummaryResult>('remirrorContextSummary', chatId)
}

/** The parent's half of `remirrorContextSummary` (the host-RPC entry point). */
export function remirrorContextSummaryOnHost(chatId: string): Promise<RemirrorSummaryResult> {
  return summaryWriteLock(chatId, async () => {
    const repos = getRepositories()
    const chat = await repos.chats.findById(chatId)
    if (!chat?.contextSummary?.trim() || chat.participants.length === 0) {
      logger.debug('[Context Summary] No summary to copy to the vaults', {
        chatId, chatGone: !chat, hasSummary: Boolean(chat?.contextSummary?.trim()),
      })
      return { mirrored: false, written: 0, withheld: 0 }
    }
    const summaryGeneration = chat.compactionGeneration ?? 0
    const { written, withheld } = await mirrorSummaryToVaults({
      chat,
      summary: chat.contextSummary,
      summaryGeneration,
      events: await repos.chats.getMessages(chatId),
    })
    logger.debug('[Context Summary] Copied the summary to the vaults again', {
      chatId, summaryGeneration, written, withheld,
    })
    return { mirrored: true, written, withheld }
  })
}

/**
 * Generate summary in the background (non-blocking)
 * Used after message exchanges to keep summaries up to date
 */
export function generateContextSummaryAsync(options: GenerateSummaryOptions): void {
  // Run in background without waiting, as a run of its own: the lock stops the
  // model call and waits for the writes.
  runDetached('summary-fold', () => generateContextSummary(options)
    .then(result => {
      if (result.success && result.wasGenerated) {
        logger.info(`[Context Summary] Generated summary for chat ${options.chatId}`)
      } else if (!result.success && !result.superseded) {
        // A superseded fold is no failure, and the fold has logged it at info.
        logger.warn(`[Context Summary] Failed for chat ${options.chatId}: ${result.error}`)
      }
    })
    .catch(error => {
      logger.error(`[Context Summary] Error for chat ${options.chatId}:`, {}, error instanceof Error ? error : new Error(String(error)))
    }))
}

/**
 * Check and generate summary if needed after a message
 * Also checks if title should be updated based on interchange count
 * Call this after message exchanges to maintain context
 */
export async function checkAndGenerateSummaryIfNeeded(
  chatId: string,
  provider: Provider,
  modelName: string,
  userId: string,
  connectionProfile: ConnectionProfile,
  availableProfiles: ConnectionProfile[],
  options: { awaitFold?: boolean } = {}
): Promise<void> {
  const repos = getRepositories()
  const chat = await repos.chats.findById(chatId)

  if (!chat) {

    return
  }

  // Get all messages to calculate interchange count
  const allMessages = await repos.chats.getMessages(chatId)
  const currentInterchange = calculateInterchangeCount(allMessages, chat.chatType)

  // Check if we should consider updating the title
  const lastCheckedInterchange = chat.lastRenameCheckInterchange || 0

  const isAtTitleCheckpoint = shouldCheckTitleAtInterchange(currentInterchange, lastCheckedInterchange, chat.chatType)

  if (isAtTitleCheckpoint) {
    logger.info(`[Title Update] Checking title at interchange ${currentInterchange} for ${isHelpLikeChatType(chat.chatType) ? 'help-like ' : ''}chat ${chatId}`)

    // Enqueue a TITLE_UPDATE job rather than running the cheap-LLM call
    // inline. Inline used to leak writes when this path ran inside the
    // forked job-runner child (autonomous rooms): the title update's
    // `repos.chats.update` was detached from the handler's write-buffer
    // flush, so the rename happened in the LLM but never reached the DB.
    // The job gets its own AsyncLocalStorage scope, so its writes flush
    // back to the parent normally. Dedup on chatId folds repeat firings
    // at the same checkpoint into a single pending job.
    try {
      await enqueueTitleUpdate({
        chatId,
        connectionProfileId: connectionProfile.id,
        currentInterchange,
      })
    } catch (error) {
      logger.error(`[Title Update] Failed to enqueue title-update job for chat ${chatId}:`, {}, error instanceof Error ? error : new Error(String(error)))
    }
  }

  // A fold already running for this chat has read the same anchor this check
  // would; it will advance `lastSummaryTurn` when it lands, and the next
  // reply's check sees that. Starting another would fold the same turns twice.
  if (isContextSummaryFoldInFlight(chatId)) {
    logger.debug('[Context Summary] Fold in flight; skipping gate', { chatId, currentInterchange })
    return
  }

  // The fold counts turns without the lines left out, so its gate does too. How far the
  // summary reaches is measured on the same turns: a count kept from when a
  // whisper was a turn would hold the next fold back.
  const roomMessages = withoutLinesLeftOut(allMessages)
  const currentTurn = calculateInterchangeCount(roomMessages, chat.chatType)
  const lastFoldedTurn = turnsFolded(partitionMessagesIntoTurns(roomMessages, chat.chatType), chat)
  const decision = evaluateSummarizationGate({
    currentTurn,
    lastFoldedTurn,
    lastFullRebuildTurn: chat.lastFullRebuildTurn ?? 0,
  })

  if (decision !== 'skip') {
    logger.info('[Context Summary] Gate fired', {
      chatId,
      decision,
      currentTurn,
      lastFoldedTurn,
      lastFullRebuildTurn: chat.lastFullRebuildTurn ?? 0,
    })
    const summaryOptions = {
      userId,
      chatId,
      connectionProfile,
      availableProfiles,
      forceRegenerate: decision === 'hard',
    }
    if (options.awaitFold) {
      // Autonomous rooms call this from the forked job child, where a
      // fire-and-forget fold settles *after* the job's write-buffer flush and
      // what it buffers (the title, the cost events) is silently dropped. The
      // summary, and the memory passes' memories and cursors, are stored
      // through the parent at once (#1119), but the room's next turn should
      // find them there. The caller invokes this OUTSIDE the
      // autonomous-run-id scope, so the fold's cheap-LLM tokens are not billed
      // against the per-run budget.
      await generateContextSummary(summaryOptions)
    } else {
      generateContextSummaryAsync(summaryOptions)
    }
  } else {
  }
}

