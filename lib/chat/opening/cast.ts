/**
 * Casting — the quick half of starting a chat.
 *
 * `POST /api/v1/chats` validates the request, resolves every default once
 * (`resolveCastingDefaults`), resolves the scenario, creates the row and its
 * seats with the opening `'pending'`, applies the requested Concierge state,
 * and — for a continuation — replays the source chat's history, so the Salon
 * opens on it. Then it returns. Nothing here calls a model: dressing,
 * packing, the staff's posts and the greeting are the opening's (`run.ts`),
 * which the Salon starts when it opens the chat.
 *
 * Server-only.
 *
 * Design of record: docs/developer/features/complete/refactor-green-room-and-opening.md (D1, D5)
 *
 * @module chat/opening/cast
 */

import { applyDisguiseSelections, followUpDisguisedArrivals } from '@/lib/disguises/arrival'
import { loadDisguiseLedger } from '@/lib/disguises/ledger-loader'
import { EMPTY_DISGUISE_LEDGER, type DisguiseLedger } from '@/lib/disguises/ledger'
import { loadOutwardCast, ROOM_VIEWER } from '@/lib/characters/outward'
import { logger } from '@/lib/logger'
import { getErrorMessage, toError } from '@/lib/error-utils'
import type { RepositoryContainer } from '@/lib/repositories/factory'
import type { Character, ChatMetadata, ChatParticipantBaseInput } from '@/lib/schemas/types'
import {
  resolveScenarioSelection,
  ScenarioRefRefusedError,
  type ResolvedScenario,
} from '@/lib/chat/scenario-selection'
import { ensureFictionalBaseRealTime } from '@/lib/chat/timestamp-utils'
import { applyChatContinuation, carryDisguises, type ContinuationSource } from '@/lib/chat/apply-chat-continuation'
import { queueImportedChatRenders } from '@/lib/import/queue-chat-renders'
import { computeNextRunFromCron } from '@/lib/services/chat-message/autonomous-room-cron'
import {
  CastingProjectNotFoundError,
  requestNamesScenario,
  resolveCastingDefaults,
  scenarioDefaultAsRequest,
  titleForCast,
  type CastingSeat,
} from './defaults'
import {
  applyRequestedConciergeState,
  requestedConciergeStateAtCreation,
  type ConciergeColumns,
} from './concierge'
import type { CreateChatInput, CreateParticipantInput } from './schema'
import { whileCasting } from './castings'
import type { OpeningPlan } from './run'
import { getInstanceSettings, type InstanceSettings } from '@/lib/instance-settings'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { stillThere } from '@/lib/database/repository-errors'

/** Why casting refused, as the route maps it. */
export type CastingRefusal = { status: 400 | 404; message: string }

export type CastChatResult =
  | { ok: true; chat: ChatMetadata & ConciergeColumns }
  | { ok: false; refusal: CastingRefusal }

const refuse = (status: 400 | 404, message: string): CastChatResult => ({ ok: false, refusal: { status, message } })

type BuiltSeat = { participant: Omit<ChatParticipantBaseInput, 'id' | 'createdAt' | 'updatedAt'>; character: Character }

/** One requested seat, checked against the character and its profile. */
async function buildSeat(
  data: CreateParticipantInput,
  displayOrder: number,
  repos: RepositoryContainer,
): Promise<BuiltSeat | { error: string; status: 400 | 404 }> {
  const character = await repos.characters.findById(data.characterId)
  if (!character) return { error: 'Character not found', status: 400 }

  const controlledBy = data.controlledBy || character.controlledBy || 'llm'
  const isUserControlled = controlledBy === 'user'
  if (!isUserControlled && !data.connectionProfileId) {
    return { error: 'connectionProfileId is required for LLM-controlled CHARACTER participants', status: 400 }
  }
  if (data.connectionProfileId && !(await repos.connections.findById(data.connectionProfileId))) {
    return { error: 'Connection profile not found', status: 400 }
  }

  return {
    character,
    participant: {
      type: 'CHARACTER',
      characterId: data.characterId,
      controlledBy,
      connectionProfileId: isUserControlled ? null : data.connectionProfileId || null,
      imageProfileId: null,
      selectedSystemPromptId: data.selectedSystemPromptId || null,
      selectedSubpromptIds: isUserControlled ? [] : (data.selectedSubpromptIds ?? []),
      displayOrder,
      isActive: true,
    },
  }
}

/**
 * The autonomous room's schedule: a parseable `scheduleCron` (an all-whitespace
 * expression means "no schedule", i.e. manual-only). Yields the first
 * scheduled run to stamp on the row. The seat rules are checked on the
 * resolved seats (`checkSeatRules`), not here.
 */
function validateAutonomousSchedule(
  input: CreateChatInput,
): { ok: true; nextRunAt: string | null } | { ok: false; message: string } {
  const expr = input.scheduleCron?.trim() ?? ''
  if (expr.length === 0) return { ok: true, nextRunAt: null }
  const nextRun = computeNextRunFromCron(expr)
  if (!nextRun.ok) {
    logger.warn('[Casting] Invalid cron expression on autonomous-room create', { scheduleCron: expr, error: nextRun.error })
    return { ok: false, message: nextRun.message }
  }
  return { ok: true, nextRunAt: nextRun.nextRunAt }
}

/**
 * The seat rules, read from the seats as `buildSeat` resolved them (a request
 * that omits `controlledBy` takes the character's own, so the request alone
 * cannot answer). An ordinary chat has at least one played seat and one LLM
 * seat; an autonomous room has no played seat and at least two LLM seats.
 */
export function checkSeatRules(
  controlledBy: ReadonlyArray<'user' | 'llm' | string>,
  isAutonomous: boolean,
): string | null {
  const played = controlledBy.filter((c) => c === 'user').length
  const llm = controlledBy.length - played
  if (isAutonomous) {
    if (played > 0) return 'Autonomous rooms cannot include a character you play'
    if (llm < 2) return 'Autonomous rooms require at least two LLM-controlled characters'
    return null
  }
  if (llm < 1) return 'At least one LLM-controlled CHARACTER participant is required'
  if (played < 1) return 'An ordinary chat needs at least one character you play'
  return null
}

/** The first characterId the request seats more than once, or null. */
export function duplicateSeatCharacterId(
  participants: ReadonlyArray<{ characterId: string }>,
): string | null {
  const seen = new Set<string>()
  for (const { characterId } of participants) {
    if (seen.has(characterId)) return characterId
    seen.add(characterId)
  }
  return null
}

/** Cast a chat: create it, ready to be opened. */
export async function castChat(
  input: CreateChatInput,
  { userId, repos }: { userId: string; repos: RepositoryContainer },
): Promise<CastChatResult> {
  const isAutonomous = input.chatType === 'autonomous'

  // The continuation source must be an existing chat.
  const sourceChat = input.continuationFromChatId ? await repos.chats.findById(input.continuationFromChatId) : null
  if (input.continuationFromChatId && !sourceChat) {
    logger.warn('[Casting] continuationFromChatId names a chat not owned by the current user', {
      userId,
      continuationFromChatId: input.continuationFromChatId,
    })
    return refuse(404, 'Source chat not found')
  }

  let autonomousNextRunAt: string | null = null
  if (isAutonomous) {
    const autonomous = validateAutonomousSchedule(input)
    if (!autonomous.ok) return refuse(400, autonomous.message)
    autonomousNextRunAt = autonomous.nextRunAt
  }

  // One seat per character (#689): the operator and the model must never both
  // play one character, the seat rules count seats, and everything downstream
  // finds a seat by its characterId.
  const duplicate = duplicateSeatCharacterId(input.participants)
  if (duplicate) {
    logger.debug('[Casting] Refused a cast that seats one character twice', { characterId: duplicate })
    return refuse(400, 'A character can take only one seat in a chat')
  }

  const built: BuiltSeat[] = []
  for (let i = 0; i < input.participants.length; i++) {
    const seat = await buildSeat(input.participants[i], i, repos)
    if ('error' in seat) return refuse(seat.status, seat.error)
    built.push(seat)
  }
  const seatRule = checkSeatRules(built.map((s) => s.participant.controlledBy ?? 'llm'), isAutonomous)
  if (seatRule) {
    logger.debug('[Casting] Seat rule refused the cast', { chatType: input.chatType ?? 'salon', seatRule })
    return refuse(400, seatRule)
  }

  if (input.roleplayTemplateId && !(await repos.roleplayTemplates.findById(input.roleplayTemplateId))) {
    return refuse(400, 'Roleplay template not found')
  }

  const seats: CastingSeat[] = built.map((s) => ({
    character: s.character,
    controlledBy: s.participant.controlledBy === 'user' ? 'user' : 'llm',
  }))
  let defaults
  try {
    defaults = await resolveCastingDefaults({
      repos,
      userId,
      seats,
      projectId: input.projectId ?? null,
      continuationFromChatId: input.continuationFromChatId ?? null,
      chatType: input.chatType,
      request: input,
    })
  } catch (error) {
    if (error instanceof CastingProjectNotFoundError) return refuse(404, 'Project not found')
    throw error
  }

  // The scenario is one override: whatever the request named, or the default.
  const primary = seats.find((s) => s.controlledBy === 'llm')?.character ?? null
  const scenarioFields = requestNamesScenario(input) ? input : scenarioDefaultAsRequest(defaults.scenario)
  let scenario: ResolvedScenario
  try {
    scenario = await resolveScenarioSelection(
      {
        scenario: scenarioFields.scenario,
        scenarioRef: scenarioFields.scenarioRef,
        scenarioId: scenarioFields.scenarioId,
        projectScenarioPath: scenarioFields.projectScenarioPath,
        groupScenarioPath: scenarioFields.groupScenarioPath,
        groupScenarioGroupId: scenarioFields.groupScenarioGroupId,
        generalScenarioPath: scenarioFields.generalScenarioPath,
      },
      { repos, userId, projectId: input.projectId, characterId: primary?.id ?? null, logTag: '[Casting]' },
    )
  } catch (error) {
    if (error instanceof ScenarioRefRefusedError) return refuse(400, error.message)
    throw error
  }

  const now = new Date().toISOString()
  const participants: ChatParticipantBaseInput[] = built.map((s) => ({
    ...s.participant,
    id: crypto.randomUUID(),
    createdAt: now,
    updatedAt: now,
  }))
  const tags = new Set<string>()
  for (const s of built) for (const tag of s.character.tags ?? []) tags.add(tag)

  // Read before there is a chat: a failure then leaves none behind half cast.
  // A room allowed destructive tools is made only while their ceiling can be told.
  const chatSettings = await getInstanceSettings({
    require: isAutonomous && input.runDestructiveToolsAllowed
      ? ['conciergeSettings', 'autonomousRoomSettings']
      : ['conciergeSettings'],
  })
  const source: ContinuationSource | null = sourceChat
    ? { chat: sourceChat, ledger: await loadDisguiseLedger(sourceChat.id) }
    : null
  const chat = await repos.chats.create({
    participants,
    title: defaults.title,
    // A scenario is a stage direction; `contextSummary` is the record of a
    // conversation that has happened, and only the summarizer writes it (bug 158).
    contextSummary: null,
    tags: Array.from(tags),
    roleplayTemplateId: defaults.roleplayTemplateId,
    // Anchor a fictional clock as it lands on the chat: from here on it runs.
    timestampConfig: ensureFictionalBaseRealTime(defaults.timestampConfig),
    projectId: input.projectId || null,
    scenarioText: scenario.scenarioText,
    scenarioSource: scenario.scenarioSource,
    scenarioNotes: scenario.scenarioNotes,
    disabledTools: defaults.toolDefaults.disabledTools,
    disabledToolGroups: defaults.toolDefaults.disabledToolGroups,
    imageProfileId: defaults.imageProfileId,
    avatarGenerationEnabled: defaults.avatarGenerationEnabled,
    documentEditingMode: defaults.documentEditingMode,
    ...(isAutonomous ? {
      chatType: 'autonomous' as const,
      scheduleCron: input.scheduleCron?.trim() ? input.scheduleCron.trim() : null,
      scheduleFreshnessWindowMs: input.scheduleFreshnessWindowMs ?? null,
      scheduleNextRunAt: autonomousNextRunAt,
      budgetMaxTurns: input.budgetMaxTurns ?? null,
      budgetMaxTokens: input.budgetMaxTokens ?? null,
      budgetMaxWallClockMs: input.budgetMaxWallClockMs ?? null,
      budgetEstimatedSpendCapUSD: input.budgetEstimatedSpendCapUSD ?? null,
      runVisibility: input.runVisibility ?? null,
      runDestructiveToolsAllowed: input.runDestructiveToolsAllowed ? 1 : 0,
      // Exclude prompt-cache hits from the budget unless explicitly told not to.
      budgetExcludeCacheHits: input.budgetExcludeCacheHits === false ? 0 : 1,
      runState: 'idle' as const,
      currentRunId: null,
      runTurnsConsumed: 0,
      runTokensConsumed: 0,
      runSpendUSD: 0,
    } : {}),
  })

  // An opening asked for from here on waits until this has ended.
  const conciergeColumns = await whileCasting(chat.id, () =>
    settleCastChat(repos, chat, { input, userId, chatSettings, source, characters: built.map((s) => s.character) }))
  if (!conciergeColumns) {
    logger.warn('[Casting] The new chat was deleted while it was being cast', {
      chatId: chat.id,
      continuationFromChatId: input.continuationFromChatId ?? null,
    })
    return refuse(404, 'The new chat was deleted while the old conversation was being copied into it.')
  }

  logger.info('[Casting] Chat cast; awaiting its opening', {
    chatId: chat.id,
    chatType: input.chatType ?? 'salon',
    seats: participants.length,
    continuationFromChatId: input.continuationFromChatId ?? null,
    explicitOutfits: input.outfitSelections?.length ?? 0,
  })
  return { ok: true, chat: { ...chat, ...conciergeColumns } }
}

/**
 * What a created chat needs before it may be opened: its opening plan, the
 * Concierge's state, a continuation's history and the chosen disguises.
 *
 * @returns null when the chat was deleted while its history was copied in;
 *   nothing more is written for it then
 */
async function settleCastChat(
  repos: RepositoryContainer,
  chat: ChatMetadata,
  { input, userId, chatSettings, source, characters }: {
    input: CreateChatInput
    userId: string
    chatSettings: InstanceSettings
    /** A continuation's source chat and its disguises, read before the chat was made. */
    source: ContinuationSource | null
    /** The seats' characters, as they were cast. */
    characters: Character[]
  },
): Promise<ConciergeColumns | null> {
  // The opening is the Salon's to start; until then the chat is "not yet opened".
  const plan: OpeningPlan = {
    outfitSelections: input.outfitSelections,
    sourceChatId: input.continuationFromChatId ?? null,
  }
  await repos.chats.setOpeningState(chat.id, 'pending', null, plan)

  // The Concierge's state lands before anything is said in the chat, so the
  // greeting is composed under it.
  const conciergeColumns = await applyRequestedConciergeState(
    chat,
    requestedConciergeStateAtCreation(input.conciergeState, chatSettings, chat),
    repos,
  )

  // A chat just made has no disguises but the ones carried over, so nothing here
  // reads its ledger back: a read that failed would cost every seat its own.
  const carried = source ? await carryDisguises(repos, source, chat) : EMPTY_DISGUISE_LEDGER

  let carriedLines = 0
  if (source) {
    try {
      const replayed = await applyChatContinuation({
        newChatId: chat.id,
        sourceChatId: source.chat.id,
        sourceLedger: source.ledger,
        userId,
        repos,
      })
      if (replayed.newChatGone) return null
      carriedLines = replayed.replayedMessageCount
    } catch (error) {
      logger.error('[Casting] applyChatContinuation failed', {
        chatId: chat.id,
        sourceChatId: source.chat.id,
        error: getErrorMessage(error),
      }, toError(error))
    }
  }

  // Disguises from the first moment: recorded at casting (after a
  // continuation has carried its travelling seats' over), dated before any
  // message, so every Staff line and the identity stacks meet the disguise.
  await castDisguises(repos, chat, input, carried, characters)

  // The carried lines are found by conversation search from now on, not from
  // the first turn: a chat that never gets one would wait for the daily sweep.
  // Only here, because the render names the speakers as the room knows them.
  if (carriedLines > 0) await queueImportedChatRenders([chat.id])
  return conciergeColumns
}

/**
 * Record each seat's chosen disguise (and, for a continuation, the travelling
 * seats' are copied by `carryDisguises`; an explicit choice here wins
 * for a seat that has one) and follow each wearer up
 * (`followUpDisguisedArrivals`); then retitle the chat by the names the room
 * knows. `carried` is the ledger as it stands. Never throws.
 */
async function castDisguises(
  repos: RepositoryContainer,
  chat: ChatMetadata,
  input: CreateChatInput,
  carried: DisguiseLedger,
  characters: Character[],
): Promise<void> {
  // `previous_chat` is the continuation's copy, already made; `none` takes a
  // carried disguise off; `chosen` puts one on.
  const chosen = (input.disguiseSelections ?? []).filter((s) => s.mode !== 'previous_chat')
  let ledger = carried
  if (chosen.length > 0) {
    try {
      const seats = chosen
        .map((selection) => ({
          characterId: selection.characterId,
          participant: chat.participants.find((p) => p.characterId === selection.characterId),
          selection,
        }))
        .filter((s): s is { characterId: string; participant: NonNullable<typeof s.participant>; selection: typeof s.selection } => !!s.participant)
      const applied = await applyDisguiseSelections(repos, chat, seats, { source: 'chat-start', ledger: carried })
      ledger = applied.ledger
      await followUpDisguisedArrivals(repos, chat, applied.recorded)
      logger.debug('[Casting] Disguises recorded at casting', { chatId: chat.id, worn: applied.recorded.size, refused: applied.refused.size })
    } catch (error) {
      logger.warn('[Casting] Disguises could not be recorded; the seats arrive as themselves', {
        chatId: chat.id,
        error: getErrorMessage(error),
      })
    }
  }
  // An operator's own title stands. Only a chosen disguise or a continuation's
  // carried one can be on a seat this early.
  if (!input.title) await retitleForDisguises(repos, chat, ledger, characters)
}

/**
 * The default title names each LLM seat as the room knows it. Casting's
 * default is the real names (no disguise is worn until casting records it), so
 * once the chosen disguises and a continuation's carried ones are on, a chat
 * with any seat disguised is retitled. The copy of a continuation lets other
 * requests in, so the chat is read again first, and a name it was given
 * meanwhile stands. Never throws.
 */
async function retitleForDisguises(
  repos: RepositoryContainer,
  chat: ChatMetadata,
  ledger: DisguiseLedger,
  characters: Character[],
): Promise<void> {
  try {
    if (ledger.currentWearings().length === 0) return
    const cast = await loadOutwardCast(chat, ROOM_VIEWER, { ledger, characters, charactersOnly: true })
    const names = chat.participants
      .filter((p) => p.controlledBy !== 'user' && p.characterId)
      .map((p) => cast.seat(p.id)?.outward.name ?? '')
    const title = titleForCast(names.filter(Boolean))
    logger.debug('[Casting] Default title by the names the room knows', {
      chatId: chat.id,
      worn: ledger.currentWearings().length,
      changed: title !== chat.title,
    })
    if (title === chat.title) return
    const now = await withStrictRepositoryFailures(() => repos.chats.findById(chat.id))
    if (!now) return
    if (now.isManuallyRenamed || now.title !== chat.title) {
      logger.debug('[Casting] The chat was renamed while it was being cast; keeping its name', { chatId: chat.id })
      chat.title = now.title
      return
    }
    stillThere(await repos.chats.update(chat.id, { title }), 'The chat')
    chat.title = title
  } catch (error) {
    logger.warn('[Casting] Could not retitle the chat for its disguises; its title stands', {
      chatId: chat.id,
      error: getErrorMessage(error),
    })
  }
}
