/**
 * Turn phase: what the responding character recalls.
 *
 * Two independent reads from one recent-window query:
 *
 * - **Memories** (`assembleTurnRecall`) — every memory pool of the turn from
 *   one query and one embedding (`lib/memory/recall/assemble.ts`). Assembly
 *   only reads; what reached the model is recorded by `deliverRecall` once the
 *   request body is settled.
 * - **Knowledge** (`retrieveTurnKnowledge`) — the character's vault, its
 *   groups' stores, the project's stores and Quilltap General. First-class
 *   canon: never fed to the memory compressor. The same search recalls lore
 *   from those tiers' `Atlas/` folders, out of the same budget.
 */

import { assembleRecall, emptyRecallBundle, type PreRecall, type RecallBundle } from '@/lib/memory/recall/assemble'
import { stripToolArtifacts } from '@/lib/memory/cheap-llm-tasks'
import type { UncensoredFallbackOptions } from '@/lib/memory/cheap-llm-tasks'
import { readOr } from '@/lib/database/repositories/read-or'
import { getMemoryRecallSettings } from '@/lib/instance-settings'
import { MemoryRecallSettingsSchema } from '@/lib/schemas/settings.types'
import { getErrorMessage } from '@/lib/error-utils'
import { publicErrorMessage } from '@/lib/public-error-text'
import { loadSpeakerNames, type SpeakerNames } from '@/lib/chat/speaker-names'
import { isSummaryWithheldFrom } from '@/lib/chat/summary-vault-copies'
import { logger } from '@/lib/logger'
import { loadOutwardCast, ROOM_VIEWER, seatViewer, type OutwardCharacter } from '@/lib/characters/outward'
import { findActiveUserParticipant } from '@/lib/chat/turn-manager'
import type { ChatMessage } from '@/lib/memory/cheap-llm-tasks/types'
import { drewOnClosedFile, isInWhisperScope } from '@/lib/schemas/chat.types'
import { retrieveKnowledgeForTurn, type KnowledgeDebugEntry } from './knowledge-injector'
import type { AtlasRecallSource } from '@/lib/atlas/prompt-section'
import type { CheapLLMSelection } from '@/lib/llm/cheap-llm'
import type { TieredMountPool } from '@/lib/mount-index/tiered-mount-pool'
import type {
  Character,
  ChatEvent,
  ChatMetadataBase,
  ChatParticipantBase,
  MessageEvent,
  Provider,
} from '@/lib/schemas/types'

type HistoryRow = { role: string; content: string; participantId?: string | null; targetParticipantIds?: string[] | null; createdAt?: string | null; speaker?: string; drewOnClosedFile?: boolean | null }

/**
 * Whether a row is one the responding seat could hear: a public line, or a
 * whisper it sent or was sent. With no seat known, public lines only.
 */
function audibleTo(row: HistoryRow, seatId: string | null): boolean {
  const targets = row.targetParticipantIds
  if (!targets || targets.length === 0) return true
  if (!seatId) return false
  return row.participantId === seatId || targets.includes(seatId)
}

/**
 * Whether recall may search on a row: the responding seat could hear it, and it did
 * not draw on a file closed to embedding. A query is embedded like any other text.
 */
function searchableFor(row: HistoryRow, seatId: string | null): boolean {
  return audibleTo(row, seatId) && !drewOnClosedFile(row)
}

/** Max characters of recent-window prose used as the memory-search query. */
const RECENT_WINDOW_QUERY_MAX_CHARS = 600

/** How many history rows the fallback distillation reads. */
const DISTILL_WINDOW_ROWS = 12

/** Matches the conversation UUIDs a rendered conversation list prints in backticks. */
const CONVERSATION_UUID_PATTERN = /`([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})`/gi

/** A history row's text as recall reads it: an assistant turn without its tool markup. */
function conversationText(m: HistoryRow): string {
  const content = m.content || ''
  return m.role.toLowerCase() === 'assistant' ? (stripToolArtifacts(content) ?? '') : content
}

/**
 * A sentence-shaped memory-search query from the recent conversation.
 *
 * Embedding a single one-line message ("ok, go on") produces a near-useless
 * query. Instead the last three user/assistant turns, plus the new message,
 * are joined as prose, so the query represents *what this moment is about*.
 * Cheap (no LLM); the most recent text is kept when truncating.
 */
export function buildRecentWindowQuery(
  existingMessages: ReadonlyArray<HistoryRow>,
  newUserMessage?: string,
  respondingSeatId: string | null = null,
): string {
  const parts: string[] = []
  for (let i = existingMessages.length - 1; i >= 0 && parts.length < 3; i--) {
    const m = existingMessages[i]
    if (!searchableFor(m, respondingSeatId)) continue
    const role = m.role.toLowerCase()
    if (role !== 'user' && role !== 'assistant') continue
    const trimmed = conversationText(m).trim()
    if (trimmed.length > 0) parts.unshift(trimmed)
  }
  if (newUserMessage && newUserMessage.trim().length > 0) parts.push(newUserMessage.trim())
  const joined = parts.join('\n')
  return joined.length > RECENT_WINDOW_QUERY_MAX_CHARS ? joined.slice(-RECENT_WINDOW_QUERY_MAX_CHARS) : joined
}

/**
 * Conversation UUIDs already listed in the standing fold-posted
 * `relevant-conversations` whisper for one recipient scope. That whisper
 * persists across turns and is exempt from the LLM-context strip, so anything
 * it names is already in front of the character; the turn-scoped conversation
 * lists (the per-turn list and the retrospective mini-recap) filter against it
 * rather than printing a UUID twice.
 *
 * Reads the newest such whisper only: the fold refresh sweeps a recipient's
 * prior ones as it posts a fresh one, so at most one stands.
 */
export function collectStandingConversationIds(
  events: ReadonlyArray<ChatEvent>,
  targetParticipantId: string | null,
): Set<string> {
  const ids = new Set<string>()
  for (let i = events.length - 1; i >= 0; i--) {
    const m = events[i]
    if (m.type !== 'message') continue
    const msg = m as MessageEvent
    if (msg.systemSender !== 'commonplaceBook' || msg.systemKind !== 'relevant-conversations') continue
    if (!isInWhisperScope(msg, targetParticipantId)) continue
    for (const uuid of (msg.content ?? '').matchAll(CONVERSATION_UUID_PATTERN)) ids.add(uuid[1])
    break
  }
  return ids
}

export interface TurnRecallInput {
  userId: string
  embeddingProfileId?: string
  provider: Provider
  character: Character
  chat: ChatMetadataBase
  existingMessages: ReadonlyArray<HistoryRow>
  newUserMessage?: string
  /** The recent-window query (`buildRecentWindowQuery`). */
  recentWindow: string
  memoryBudget: number
  minImportance: number
  skipMemories: boolean
  /** The cast, in a multi-character chat. */
  cast?: {
    allParticipants: ChatParticipantBase[]
    participantCharacters: Map<string, Character>
    /** The seat this turn is for; the room is read as that seat knows it. */
    respondingParticipant?: ChatParticipantBase
  }
  /** Every character seated, whether or not the chat is multi-character. */
  participantCharacters?: Map<string, Character>
  currentStateTokens: number
  /** Context window for the recap's and the conversation lists' sizing. */
  maxContext?: number
  cheapLLMSelection?: CheapLLMSelection | null
  preRecall?: PreRecall | null
  generateMemoryRecap?: boolean
  uncensoredFallback?: UncensoredFallbackOptions
  /** The recipient scope's standing conversation UUIDs (read on demand). */
  standingConversationIds: () => Promise<Set<string>>
  onStatusChange?: (stage: string, message: string) => void
}

export async function assembleTurnRecall(input: TurnRecallInput): Promise<RecallBundle> {
  const { character, chat, existingMessages, newUserMessage, cheapLLMSelection } = input
  if (!character.id) {
    input.onStatusChange?.('assembling_context', 'Assembling context...')
    return emptyRecallBundle()
  }

  // The room as the responding seat knows it (the outward door), from the
  // characters already in hand: names here are the names that seat would use.
  const roomParticipants = input.cast?.allParticipants ?? chat.participants ?? []
  const roomCharacters = input.cast?.participantCharacters ?? input.participantCharacters ?? new Map<string, Character>()
  const respondingSeatId = input.cast?.respondingParticipant?.id
    ?? roomParticipants.find(p => p.type === 'CHARACTER' && p.characterId === character.id)?.id
    ?? null
  const outwardCast = await loadOutwardCast(
    { id: chat.id, participants: roomParticipants },
    respondingSeatId ? seatViewer(respondingSeatId) : ROOM_VIEWER,
    { characters: roomCharacters, charactersOnly: true },
  )
  const outwardByCharacterId = new Map<string, OutwardCharacter>()
  for (const participant of roomParticipants) {
    const seat = outwardCast.seat(participant.id)
    if (participant.characterId && seat && !outwardByCharacterId.has(participant.characterId)) {
      outwardByCharacterId.set(participant.characterId, seat.outward)
    }
  }

  // Everyone present, the responder first. A seat the responder cannot place
  // brings its name and no id, so it boosts nobody's memories.
  const present: Array<{ id: string; name: string }> = [{ id: character.id, name: character.name }]
  const presentIds = new Set<string>([character.id])
  for (const [id, c] of input.participantCharacters ?? []) {
    if (!id || presentIds.has(id)) continue
    presentIds.add(id)
    const outward = outwardByCharacterId.get(id)
    if (!outward) {
      present.push({ id, name: c.name ?? '' })
    } else {
      present.push({ id: outward.knownCharacterId ?? '', name: outward.name })
    }
  }

  // The others in the room, as the responder knows them. A subject's id is
  // who the responder knows them to be; one it cannot place is no subject.
  const interCharacterSubjects: Array<{ id: string; name: string }> = []
  for (const participant of input.cast?.allParticipants ?? []) {
    if (participant.type !== 'CHARACTER' || !participant.characterId || participant.characterId === character.id) continue
    const seat = outwardCast.seat(participant.id)
    if (!seat || !seat.outward.knownCharacterId) continue
    interCharacterSubjects.push({ id: seat.outward.knownCharacterId, name: seat.outward.name })
  }
  logger.debug('[TurnRecall] Present names and subjects from the responding seat\'s cast', {
    chatId: chat.id,
    characterId: character.id,
    viewer: outwardCast.viewer.kind,
    present: present.length,
    subjects: interCharacterSubjects.length,
  })

  const recapRelevanceQuery =
    newUserMessage ||
    existingMessages.findLast(m => !drewOnClosedFile(m))?.content ||
    chat.scenarioText ||
    chat.contextSummary ||
    ''

  // The fallback distillation, for when the proactive pass did not run
  // (first turn, continue mode, nothing to distil from). Its lines keep their
  // seats so the transcript is labelled by speaker, never by role; the new
  // message is the seat the human is speaking as.
  let distill: { messages: ChatMessage[]; selection: CheapLLMSelection; clockIso: string; speakerNames: SpeakerNames } | undefined
  if (cheapLLMSelection) {
    const speakingAs = newUserMessage
      ? findActiveUserParticipant(chat.participants, chat.activeTypingParticipantId, chat.impersonatingParticipantIds)
      : null
    const messages: ChatMessage[] = [
      ...existingMessages.filter(m => searchableFor(m, respondingSeatId)).slice(-DISTILL_WINDOW_ROWS)
        .map((m): ChatMessage => ({
          role: m.role.toLowerCase() as ChatMessage['role'],
          content: conversationText(m),
          // A line carries the name it was spoken under: its seat, and when.
          ...(m.participantId ? { participantId: m.participantId, ...(m.createdAt ? { createdAt: m.createdAt } : {}) } : {}),
          ...(m.speaker ? { speaker: m.speaker } : {}),
        }))
        .filter(m => m.content.length > 0),
      ...(newUserMessage
        ? [{ role: 'user' as const, content: newUserMessage, ...(speakingAs ? { participantId: speakingAs.id } : {}) }]
        : []),
    ]
    distill = {
      messages,
      selection: cheapLLMSelection,
      clockIso: new Date().toISOString(),
      speakerNames: await loadSpeakerNames(chat),
    }
    logger.debug('[TurnRecall] Prepared fallback distillation', {
      chatId: chat.id,
      characterId: character.id,
      lines: messages.length,
      namedSeats: distill.speakerNames.size,
    })
  }

  return assembleRecall({
    userId: input.userId,
    embeddingProfileId: input.embeddingProfileId,
    provider: input.provider,
    character: { id: character.id, name: character.name },
    chat,
    memoryBudget: input.memoryBudget,
    minImportance: input.minImportance,
    skipMemories: input.skipMemories,
    present,
    interCharacterSubjects,
    currentStateTokens: input.currentStateTokens,
    recallSettings: await readOr(MemoryRecallSettingsSchema.parse({}), getMemoryRecallSettings, 'the turn recalls by the default recall settings'),
    recentWindow: input.recentWindow,
    distill,
    preRecall: input.preRecall,
    recap: input.generateMemoryRecap && cheapLLMSelection
      ? {
          selection: cheapLLMSelection,
          uncensoredFallback: input.uncensoredFallback,
          maxContext: input.maxContext,
          fallbackQuery: recapRelevanceQuery,
          summaryWithheld: pastChat => isSummaryWithheldFrom(pastChat, character.id),
        }
      : null,
    conversations: {
      maxContext: input.maxContext ?? null,
      standingIds: input.standingConversationIds,
    },
    onStatusChange: input.onStatusChange,
  })
}

export interface TurnKnowledge {
  content: string
  tokens: number
  /** Lore recalled without being named (`lib/atlas/prompt-section.ts`); '' when none. */
  lore: string
  loreTokens: number
  debug: KnowledgeDebugEntry[]
}

const NO_KNOWLEDGE: TurnKnowledge = { content: '', tokens: 0, lore: '', loreTokens: 0, debug: [] }

/**
 * Knowledge from every tier the responding character can reach. Each tier
 * no-ops when its mount is unavailable; a failure costs the section, never
 * the turn.
 */
export async function retrieveTurnKnowledge(input: {
  userId: string
  embeddingProfileId?: string
  provider: Provider
  character: Character
  query: string
  budgetTokens: number
  skip: boolean
  mountPool: () => Promise<TieredMountPool>
  /** Resolves `Atlas/` hits for this character; null when they reach no entry. */
  atlas?: AtlasRecallSource | null
  warnings: string[]
}): Promise<TurnKnowledge> {
  const { character } = input
  if (input.skip || !character.id || !input.query || input.budgetTokens <= 0) return NO_KNOWLEDGE
  try {
    const { characterMountPointId, groupMountPointIds, projectMountPointIds, globalMountPointId } =
      await input.mountPool()
    if (!characterMountPointId && groupMountPointIds.length === 0 && projectMountPointIds.length === 0 && !globalMountPointId) {
      return NO_KNOWLEDGE
    }
    const result = await retrieveKnowledgeForTurn({
      characterId: character.id,
      userId: input.userId,
      embeddingProfileId: input.embeddingProfileId,
      query: input.query,
      characterMountPointId,
      groupMountPointIds,
      projectMountPointIds,
      globalMountPointId,
      budgetTokens: input.budgetTokens,
      provider: input.provider,
      atlas: input.atlas ?? null,
    })
    return {
      content: result.content,
      tokens: result.tokenCount,
      lore: result.lore,
      loreTokens: result.loreTokenCount,
      debug: result.debug,
    }
  } catch (error) {
    logger.warn('[TurnRecall] Failed to retrieve knowledge', { error: getErrorMessage(error) })
    input.warnings.push(`Failed to retrieve knowledge: ${publicErrorMessage(error)}`)
    return NO_KNOWLEDGE
  }
}
