/**
 * What editing a line of the Salon transcript disturbs.
 *
 * Any message the operator can see may be edited — their own lines, a
 * character's, a Staff announcement. Two things can already have happened to
 * the old text, and the operator should hear about both before they save:
 *
 *  - **A model read it.** Every later model call in the chat (a character's
 *    turn, a memory extraction, a summary fold, a title check…) sent the old
 *    text. Editing the row changes what future calls see; it cannot unsay
 *    what earlier answers were built on. We count later `llm_logs` rows for
 *    the chat (less the line's own generation calls) and, because logging can
 *    be off or pruned, later character lines too.
 *  - **It fed memories.** Memories are stamped with one source message, and
 *    which one depends on the path that formed them:
 *      - a conversation line → its *turn* (a memory carries its holder's own
 *        last line of the turn, or the turn's last when it only listened, so
 *        what a line fed can sit on any row of the turn);
 *      - a Carina answer → the answer row (`CARINA_MEMORY_EXTRACTION`);
 *      - a machine established fact → the Host row (`ESTABLISHED_FACT_MEMORIES`).
 *    Other Staff rows are never extraction material, so they have none.
 *    Some rows stamped with a line were not formed from it alone, and stay
 *    ({@link outlivesItsLine}).
 *
 * {@link locateMemorySource} is pure; {@link assessMessageEditImpact} reads;
 * {@link regenerateEditedMessageMemories} retires the old memories through
 * `retireMemories` and enqueues the path's own job to form them afresh from
 * the edited text. It must run *after* the edit is written — the job reads
 * the transcript when it runs. {@link retireTurnMemoriesBeforeReread} is that
 * job's own first step, for what another job of the turn wrote meanwhile.
 *
 * Deleting a line asks the same question of the same turn:
 * {@link memoriesOfLines} says which memories go with the lines, and
 * {@link settleMemoriesOfLines} retires them once the lines are gone.
 * A line replaced by a new version of itself is settled by the same two
 * (`act: 'regenerate'`). Either can take memories drawn from other lines of the
 * turn with it; {@link mustAskFirst} says when the person is to be asked before,
 * and {@link askAboutLine} puts the question.
 */

import { getRepositories } from '@/lib/repositories/factory'
import { retireMemories } from '@/lib/memory/retire'
import {
  enqueueCarinaMemoryExtraction,
  enqueueEstablishedFactMemories,
  enqueueMemoryExtraction,
  runningTurnExtraction,
  type MemoryExtractionPayload,
} from '@/lib/background-jobs/queue-service'
import { ensureProcessorRunning } from '@/lib/background-jobs/processor'
import { resolveChatExtractionProfileId } from '@/lib/memory/extraction'
import { readExtractionSettings } from '@/lib/memory/settings'
import { InvalidSettingError } from '@/lib/instance-settings/errors'
import {
  isAutonomousTurnAnchor,
  isCharacterContribution,
  isReadByExtraction,
  listExtractionTurns,
  opensTurn,
  type ExtractionTurnLocator,
} from './turn-transcript'
import { liveSwipeVariantIds, withoutSupersededSwipes } from '@/lib/chat/swipe-variants'
import { logger } from '@/lib/logger'
import type { RetireReason } from '@/lib/memory/retire'
import { MemoryKindEnum, MemorySourceEnum, MemoryTierEnum } from '@/lib/schemas/memory.types'
import type { ChatMetadata, MessageEvent } from '@/lib/schemas/types'
import type { MemoryCascadeAction } from '@/lib/schemas/settings.types'
import { actionFor, removesMemories, type LineAct } from '@/lib/settings/memory-cascade'
import type { StoredLineMemory } from '@/lib/database/repositories/memories.repository'
import { isLineBound, outlivesItsLine } from '@/lib/memory/origin-keywords'
import { getErrorMessage } from '@/lib/error-utils'
import type { LLMLogType } from '@/lib/schemas/llm-log.types'
import type { EditedMessageMemorySourceKind, MessageEditImpact } from '@/lib/schemas/message-edit-impact.types'

export type { MessageEditImpact }

/** Where an edited line's memories came from, and how to form them again. */
export type EditedMessageMemorySource =
  | {
      kind: 'turn'
      /** The turn as extraction addresses it — exactly one of `listExtractionTurns`'s entries. */
      locator: ExtractionTurnLocator
      /** The turn's messages, staff rows left out: its memories are stamped with one of these. */
      sourceMessageIds: string[]
    }
  | { kind: 'carina'; messageId: string; answererId: string }
  | { kind: 'established-fact'; messageId: string }

/** A line's own generation calls: not "read since it landed", they wrote it. */
const OWN_GENERATION_LOG_TYPES: LLMLogType[] = ['CHAT_MESSAGE', 'TOOL_CONTINUATION']

/**
 * Locate the path that formed (or would form) this message's memories.
 * `messages` is the chat's message events in transcript order, swipe variants
 * included.
 *
 * Extraction reads a swipe group as its newest variant alone
 * (`loadChatMessageEvents`), so the turn is located on that reading too. A
 * superseded variant is located through the variant that replaced it — the
 * same turn — and its own id stays among the turn's sources, since memories
 * formed from it are stamped with it (#236). A staff row that stands in the
 * turn is not one of them: a Carina answer's or a fact's memories are its own,
 * and reading the turn again would not write them.
 */
export function locateMemorySource(
  messages: MessageEvent[],
  target: MessageEvent,
  chatType: string | null | undefined,
): EditedMessageMemorySource | null {
  if (target.systemSender === 'carina') {
    const answererId = target.carinaMeta?.answererId
    return answererId ? { kind: 'carina', messageId: target.id, answererId } : null
  }
  if (target.systemSender === 'host' && target.systemKind === 'established-fact') {
    return { kind: 'established-fact', messageId: target.id }
  }
  // Every other Staff row is left out of the turn transcript.
  if (target.systemSender) return null
  if (!messages.some(m => m.id === target.id)) return null

  const live = withoutSupersededSwipes(messages)
  const standingId = target.swipeGroupId && !live.some(m => m.id === target.id)
    ? liveSwipeVariantIds(messages).get(target.swipeGroupId)
    : target.id
  const index = live.findIndex(m => m.id === standingId)
  if (index === -1) return null

  const span = turnSpanFor(live, index, chatType)
  if (!span) return null

  const locator = listExtractionTurns(live, chatType).find(
    t =>
      (t.turnOpenerMessageId ?? null) === span.turnOpenerMessageId &&
      (t.extractionAnchorMessageId ?? null) === (span.extractionAnchorMessageId ?? null),
  )
  if (!locator) return null

  const sourceMessageIds = live.slice(span.start, span.end).filter(m => !m.systemSender).map(m => m.id)
  if (!sourceMessageIds.includes(target.id)) sourceMessageIds.push(target.id)
  return { kind: 'turn', locator, sourceMessageIds }
}

/** The half-open slice of `messages` that is the turn holding `index`, addressed as extraction addresses it. */
function turnSpanFor(
  messages: MessageEvent[],
  index: number,
  chatType: string | null | undefined,
): { start: number; end: number; turnOpenerMessageId: string | null; extractionAnchorMessageId?: string | null } | null {
  if (chatType === 'autonomous') {
    // A speaker's turn runs from just past the previous anchor to its own.
    let anchor = -1
    for (let i = index; i < messages.length; i++) {
      if (isAutonomousTurnAnchor(messages[i])) { anchor = i; break }
    }
    if (anchor === -1) return null // the turn has not closed yet
    let previous = -1
    for (let i = anchor - 1; i >= 0; i--) {
      if (isAutonomousTurnAnchor(messages[i])) { previous = i; break }
    }
    return { start: previous + 1, end: anchor + 1, turnOpenerMessageId: null, extractionAnchorMessageId: messages[anchor].id }
  }

  let opener = -1
  for (let i = index; i >= 0; i--) {
    if (opensTurn(messages[i])) { opener = i; break }
  }
  let next = messages.length
  for (let i = index + 1; i < messages.length; i++) {
    if (opensTurn(messages[i])) { next = i; break }
  }
  // Before the first user line: the greeting turn (null opener).
  return opener === -1
    ? { start: 0, end: next, turnOpenerMessageId: null }
    : { start: opener, end: next, turnOpenerMessageId: messages[opener].id }
}

function memorySourceIds(source: EditedMessageMemorySource): string[] {
  return source.kind === 'turn' ? source.sourceMessageIds : [source.messageId]
}

export { outlivesItsLine }

/**
 * Whether a stored row cannot be told from one that must stay: its source, kind
 * or tier is not a known value, or its keywords, where the marker of an episode
 * or a fold memory would be, do not parse. A doubt keeps the row, as a chat
 * wipe does. An empty kind or tier reads as the schema's default.
 */
function cannotBeTold(row: StoredLineMemory): boolean {
  return !MemorySourceEnum.safeParse(row.source).success
    || !MemoryKindEnum.safeParse(row.kind ?? 'semantic').success
    || !MemoryTierEnum.safeParse(row.tier ?? 'hot').success
    || row.keywords === null
}

/** Log what was left alone, and why, by count. */
function notePassedOver(rows: readonly StoredLineMemory[], taken: readonly string[]): void {
  if (rows.length === taken.length) return
  const unreadable = rows.filter(cannotBeTold).map(row => row.id)
  logger.debug('[MessageEdit] Memories stamped with the lines kept', { stamped: rows.length, kept: rows.length - taken.length })
  if (unreadable.length > 0) {
    logger.warn('[MessageEdit] Memories kept: what they are cannot be told', { memoryIds: unreadable })
  }
}

/** The memories a regenerate would retire. */
function findSourcedMemoryIds(source: EditedMessageMemorySource): Promise<string[]> {
  return findExtractedFrom(memorySourceIds(source), source.kind)
}

/** What the source's own job wrote and stamped with these messages. */
async function findExtractedFrom(messageIds: readonly string[], kind: EditedMessageMemorySource['kind']): Promise<string[]> {
  const rows = await getRepositories().memories.findBySourceMessageIds(messageIds)
  const ids = rows
    // An established fact is admitted as MANUAL rows; the extractors write AUTO.
    .filter(row => !cannotBeTold(row)
      && (kind === 'established-fact' || (row.source === 'AUTO' && !outlivesItsLine(row))))
    .map(row => row.id)
  notePassedOver(rows, ids)
  return ids
}

/** The memories that go with some lines. */
export interface LineMemories {
  ids: string[]
  /** Those of them that are stamped with none of those lines, but with another of the turn. */
  beyondLine: string[]
}

/** Whether a line can have formed a memory: extraction reads it, or it has a memory job of its own. */
function formsMemories(m: MessageEvent): boolean {
  return m.systemSender === 'carina' || (m.systemSender === 'host' && m.systemKind === 'established-fact') || isReadByExtraction(m)
}

/**
 * Those of the lines that bring their turn's memories along: every line that can
 * have formed one, and the turn's opener whatever it says, since without it the
 * turn is no more and the replies it leaves join another (the owner's ruling,
 * 2027-01-01). A line that is replaced always does: its turn is read again whole.
 */
function linesThatTakeTheirTurn(messages: readonly MessageEvent[], lineIds: readonly string[], act: LineAct): string[] {
  const wanted = new Set(lineIds)
  return messages.filter(m => wanted.has(m.id) && (act === 'regenerate' || formsMemories(m) || opensTurn(m))).map(m => m.id)
}

/** The turn each of these lines is in, as `messages` has it; lines that feed no turn have none. */
function turnsOfLines(
  chat: Pick<ChatMetadata, 'chatType'>,
  messages: MessageEvent[],
  lineIds: readonly string[],
): Extract<EditedMessageMemorySource, { kind: 'turn' }>[] {
  const wanted = new Set(lineIds)
  return messages
    .filter(m => wanted.has(m.id))
    .map(m => locateMemorySource(messages, m, chat.chatType))
    .filter(source => source?.kind === 'turn')
}

/**
 * "The memories of these lines", the one answer: what the turns the lines are
 * in formed, as the edit notice counts it, and the line-bound rows stamped with
 * the lines themselves (a Carina answer's, an established fact's). A keystone,
 * a closed scene's memory, an episode and a fold memory are never among them
 * ({@link outlivesItsLine}). A line that fed extraction nothing (blank, silent, a
 * tool's, any other staff row) brings none of its turn's along: only what is
 * stamped with the line itself, as before 5.1 a listener's memory could be with
 * a blank reply. The line that opened the turn brings them even when it is blank
 * (pictures sent with no words). One query, however many memories or lines.
 *
 * Of a regenerated line (`act`) the old version stays in the chat, so a memory a
 * person wrote by hand for it stays too, and is not counted.
 *
 * A memory is stamped with its holder's own last line of the turn, so a long
 * turn's are mostly tied to lines other than these: `beyondLine` names those.
 *
 * @param messages the chat's message events in order, the lines among them.
 * @throws when the memories cannot be read: that is not "none"
 */
export async function memoriesOfLines(
  chat: Pick<ChatMetadata, 'id' | 'chatType'>,
  messages: MessageEvent[],
  lineIds: readonly string[],
  act: LineAct = 'delete',
): Promise<LineMemories> {
  const own = new Set(lineIds)
  const ofTurns = turnsOfLines(chat, messages, linesThatTakeTheirTurn(messages, lineIds, act)).flatMap(turn => turn.sourceMessageIds)
  const rows = await getRepositories().memories.findBySourceMessageIds([...new Set([...own, ...ofTurns])])
  const taken = rows.filter(row => !cannotBeTold(row) && isLineBound(row)
    && (row.source === 'AUTO' || (act === 'delete' && own.has(row.sourceMessageId ?? ''))))
  const found: LineMemories = {
    ids: taken.map(row => row.id),
    beyondLine: taken.filter(row => !own.has(row.sourceMessageId ?? '')).map(row => row.id),
  }
  notePassedOver(rows, found.ids)
  logger.debug('[MessageEdit] Found the memories of lines', {
    chatId: chat.id, act, lines: lineIds.length, stamped: rows.length, memories: found.ids.length, beyondLine: found.beyondLine.length,
  })
  return found
}

/**
 * Whether a regenerate has a profile to run on. While the setting that would
 * name it is damaged there is none to offer, and the rest of the report does
 * not hang on it; the regenerate itself fails on the damage.
 */
async function hasExtractionProfile(chat: ChatMetadata): Promise<boolean> {
  try {
    return (await resolveChatExtractionProfileId(chat)) !== null
  } catch (error) {
    if (!(error instanceof InvalidSettingError)) throw error
    logger.warn('[MessageEdit] The setting that names the extraction profile is damaged; no regenerate is offered', {
      chatId: chat.id,
      setting: error.key,
    })
    return false
  }
}

/** Everything an edit of `target` would disturb. Reads only. */
export async function assessMessageEditImpact(
  chat: ChatMetadata,
  messages: MessageEvent[],
  target: MessageEvent,
): Promise<MessageEditImpact> {
  const repos = getRepositories()
  const landedAt = target.createdAt

  // The line's own generation (and its swipe siblings') wrote it; it did not read it.
  const ownIds = target.swipeGroupId
    ? messages.filter(m => m.swipeGroupId === target.swipeGroupId).map(m => m.id)
    : [target.id]

  let laterLlmCalls = 0
  if (landedAt) {
    const [allLater, ownLater] = await Promise.all([
      repos.llmLogs.countForChatSince(chat.id, landedAt),
      repos.llmLogs.countForChatSince(chat.id, landedAt, { messageIds: ownIds, types: OWN_GENERATION_LOG_TYPES }),
    ])
    laterLlmCalls = Math.max(0, allLater - ownLater)
  }

  const index = messages.findIndex(m => m.id === target.id)
  const laterCharacterLines = index === -1
    ? 0
    : messages.slice(index + 1).filter(
        m => m.role === 'ASSISTANT' && !m.systemSender && !!m.participantId && !ownIds.includes(m.id),
      ).length

  const source = locateMemorySource(messages, target, chat.chatType)
  const memoryCount = source ? (await findSourcedMemoryIds(source)).length : 0
  const canRegenerateMemories =
    !!source && memoryCount > 0 && (await hasExtractionProfile(chat))

  const impact: MessageEditImpact = {
    seenByLlm: laterLlmCalls > 0 || laterCharacterLines > 0,
    laterLlmCalls,
    laterCharacterLines,
    memoryCount,
    memorySource: source?.kind ?? null,
    canRegenerateMemories,
  }
  logger.debug('[MessageEdit] Assessed edit impact', { chatId: chat.id, messageId: target.id, ...impact })
  return impact
}

export interface RegenerateEditedMemoriesResult {
  memoriesRetired: number
  jobId: string | null
}

/**
 * Retire the memories an edited line formed and enqueue the job that forms
 * them again from its new text. Call after the edit is written.
 *
 * A regenerate with no profile to extract on retires nothing: the operator
 * keeps the old memories rather than losing them for nothing.
 *
 * @throws with nothing retired when a memory setting cannot be read or is
 *   damaged: the job would fail on it (an established fact's reads none)
 */
export async function regenerateEditedMessageMemories(
  chat: Pick<ChatMetadata, 'id' | 'participants' | 'chatType'>,
  messages: MessageEvent[],
  target: MessageEvent,
): Promise<RegenerateEditedMemoriesResult> {
  const reason = 'message-edit'
  const plan = await planReread(chat, messages, target)
  if (!plan) return { memoriesRetired: 0, jobId: null }

  const memoryIds = await findSourcedMemoryIds(plan.source)
  const report = memoryIds.length > 0
    ? await retireMemories(memoryIds, { reason })
    : { retired: 0 }
  const jobId = await enqueueReread(chat.id, plan, { messageIds: [target.id], reason })

  logger.info('[MessageEdit] Regenerating memories for edited line', {
    chatId: chat.id,
    messageId: target.id,
    reason,
    source: plan.source.kind,
    memoriesRetired: report.retired,
    jobId,
  })
  return { memoriesRetired: report.retired, jobId }
}

/** What a reread of a line's source runs on; an established fact's needs no profile. */
type RereadPlan =
  | { source: Exclude<EditedMessageMemorySource, { kind: 'established-fact' }>; connectionProfileId: string }
  | { source: Extract<EditedMessageMemorySource, { kind: 'established-fact' }>; connectionProfileId: null }

/**
 * Whether and how the line's source can be read again, asked before anything is
 * retired. Null when it has none, or no profile to read it with.
 *
 * @throws when a memory setting cannot be read or is damaged
 */
async function planReread(
  chat: Pick<ChatMetadata, 'id' | 'participants' | 'chatType'>,
  messages: MessageEvent[],
  target: MessageEvent,
): Promise<RereadPlan | null> {
  const source = locateMemorySource(messages, target, chat.chatType)
  if (!source) {
    logger.debug('[MessageEdit] No memory source for the line; nothing to regenerate', { chatId: chat.id, messageId: target.id })
    return null
  }
  // The established-fact job admits verbatim and needs no model.
  if (source.kind === 'established-fact') return { source, connectionProfileId: null }

  const connectionProfileId = await resolveChatExtractionProfileId(chat)
  if (!connectionProfileId) {
    logger.warn('[MessageEdit] No connection profile to regenerate memories; keeping the old ones', { chatId: chat.id, messageId: target.id })
    return null
  }
  await readExtractionSettings()
  return { source, connectionProfileId }
}

/** Enqueue the source's own job. `reread` is for a turn: the lines it is read again for, and why. */
async function enqueueReread(
  chatId: string,
  plan: RereadPlan,
  reread: NonNullable<MemoryExtractionPayload['reread']>,
): Promise<string> {
  let jobId: string
  if (plan.connectionProfileId === null) {
    jobId = await enqueueEstablishedFactMemories({ chatId, messageId: plan.source.messageId })
  } else if (plan.source.kind === 'carina') {
    jobId = await enqueueCarinaMemoryExtraction({
      chatId,
      carinaMessageId: plan.source.messageId,
      answererId: plan.source.answererId,
      connectionProfileId: plan.connectionProfileId,
    })
  } else {
    const { locator } = plan.source
    jobId = await enqueueMemoryExtraction({
      chatId,
      turnOpenerMessageId: locator.turnOpenerMessageId,
      extractionAnchorMessageId: locator.extractionAnchorMessageId ?? null,
      ...(locator.extractAfterMessageId ? { extractAfterMessageId: locator.extractAfterMessageId } : {}),
      connectionProfileId: plan.connectionProfileId,
      // Read the turn whole, past the live cursor, and outside the rate limit.
      backfill: true,
      // Not to be absorbed by a job of the turn that reads only its newer lines (#1009).
      reread,
    })
  }
  ensureProcessorRunning()
  return jobId
}

/** Why the memories of a line go, as `retireMemories` and a reread note it. */
const REASON_OF: Record<LineAct, Extract<RetireReason, 'message-cascade' | 'swipe-regenerate'>> = {
  delete: 'message-cascade',
  regenerate: 'swipe-regenerate',
}

/** What became of the memories of deleted or replaced lines. */
export interface SettledLineMemories {
  memoriesDeleted: number
  /** The job that reads the rest of the turn; null when none was asked for or there is nothing to read. */
  memoryJobId: string | null
  /** Memories that were to go could not be retired, or looked up; some or all of them may still be there. */
  memoryDeleteFailed: boolean
  /**
   * A reread was asked for, there was something to read, and none is coming.
   * With no profile, or while a memory setting is damaged, the old memories
   * were kept on purpose: `memoriesDeleted` is 0 and `memoryDeleteFailed` false.
   */
  memoryRegenerateFailed: boolean
}

/** What is left to read of the turn of deleted lines: a line to find it by, and how it is read. */
interface RestOfTurn {
  target: MessageEvent
  reread: NonNullable<MemoryExtractionPayload['reread']>
}

/**
 * What is left to read of the lines' turn in `now`, the transcript without them;
 * null when extraction would form nothing from it. Lines whose opener was
 * deleted have joined the turn before: they alone are read, as what that turn
 * formed stays. A replaced line leaves at least its new version, which is in
 * both `before` and `now`.
 */
function restOfTurn(
  chat: Pick<ChatMetadata, 'participants' | 'chatType'>,
  before: MessageEvent[],
  deletedIds: readonly string[],
  now: MessageEvent[],
  act: LineAct,
): RestOfTurn | null {
  const gone = new Set(deletedIds)
  const turns = turnsOfLines(chat, before, deletedIds)
  const ofTurns = new Set(turns.flatMap(turn => turn.sourceMessageIds))
  const lines = now.filter(m => ofTurns.has(m.id) && !gone.has(m.id))
  const target = lines.find(m => isCharacterContribution(m, chat.participants))
  if (!target) return null
  const source = locateMemorySource(now, target, chat.chatType)
  const joined = source?.kind === 'turn'
    && !turns.some(turn => (turn.locator.turnOpenerMessageId ?? null) === (source.locator.turnOpenerMessageId ?? null))
  return {
    target,
    reread: {
      messageIds: [...(joined ? lines.map(m => m.id) : [target.id]), ...deletedIds],
      reason: REASON_OF[act],
      ...(joined ? { fromLinesOn: true } : {}),
    },
  }
}

/** Whether anything would be left to read again once these lines are deleted. */
export function leavesSomethingToRead(
  chat: Pick<ChatMetadata, 'participants' | 'chatType'>,
  messages: MessageEvent[],
  lineIds: readonly string[],
): boolean {
  const going = new Set(lineIds)
  return restOfTurn(chat, messages, lineIds, messages.filter(m => !going.has(m.id)), 'delete') !== null
}

/**
 * What is left to read of the lines' turn, and how. Something left and
 * no plan for it: a reread was wanted and cannot be made, so the old memories
 * stay.
 *
 * @throws when a memory setting cannot be read or is damaged; they stay then too
 */
async function planRestOfTurn(
  chat: Pick<ChatMetadata, 'id' | 'participants' | 'chatType'>,
  before: MessageEvent[],
  deletedIds: readonly string[],
  now: MessageEvent[],
  act: LineAct,
): Promise<{ rest: RestOfTurn | null; plan: RereadPlan | null }> {
  const rest = restOfTurn(chat, before, deletedIds, now, act)
  return { rest, plan: rest ? await planReread(chat, now, rest.target) : null }
}

/** What the request to delete or regenerate a line says becomes of the memories. */
export interface LineMemoryChoice {
  memoryAction: MemoryCascadeAction | null
  /** The person was asked about this very line; else the action is a choice saved earlier. */
  asked: boolean
  /** How many memories of other lines the person was warned of when asked; null when the request does not say. */
  warnedOf: number | null
  /** The action is the saved choice, and whoever saved it was told that it covers the whole turn. */
  coversTurn: boolean
}

/** Whether to ask before the lines go, and the memories that was judged on. */
export interface LineVerdict {
  asks: boolean
  memories: LineMemories
}

/**
 * Whether the person must be asked before these lines are deleted or replaced,
 * and their memories with them: the one rule. With no saved choice, whenever
 * there are any. A saved choice that removes memories is followed without a
 * word, when the person was told on saving it that it covers the whole turn
 * (the owner's rulings, 2027-01-01). One saved before they were told is put to
 * them once more: for a delete, when memories of other lines would go; for a
 * regenerate, whenever there are memories, since its old default was stored as
 * though it had been chosen. An answer speaks for as many memories of other
 * lines as the person was warned of, so it asks again when there are more by
 * now: another window or a job can have written since, or joined the line to
 * another turn. "Delete and regenerate" on a turn that cannot be read again
 * keeps them all, and has nothing to ask. "Always keep" never asks.
 *
 * The memories in the verdict are the ones to settle by: no other line's goes
 * that is not in `beyondLine` ({@link settleMemoriesOfLines}).
 *
 * @param messages for a regenerate, the transcript with the new version in it ({@link withNewVersionOf})
 * @throws when the memories, the profile or a memory setting cannot be read: nothing was done yet
 */
export async function mustAskFirst(
  chat: Pick<ChatMetadata, 'id' | 'participants' | 'chatType'>,
  messages: MessageEvent[],
  lineIds: readonly string[],
  { memoryAction, asked, warnedOf, coversTurn }: LineMemoryChoice,
  act: LineAct = 'delete',
): Promise<LineVerdict> {
  const removes = removesMemories(memoryAction)
  if (!removes && (asked || memoryAction === 'KEEP_MEMORIES')) return { asks: false, memories: { ids: [], beyondLine: [] } }

  const memories = await memoriesOfLines(chat, messages, lineIds, act)
  if (!removes) return { asks: memories.ids.length > 0, memories }
  const spokenFor = asked ? warnedOf ?? Infinity : coversTurn ? Infinity : 0
  const unsaid = act === 'regenerate' && !asked && !coversTurn ? memories.ids.length : memories.beyondLine.length
  if (unsaid <= spokenFor) return { asks: false, memories }
  if (memoryAction === 'REGENERATE_MEMORIES' && !(await takesMemories(chat, messages, lineIds, act))) {
    return { asks: false, memories: { ...memories, beyondLine: [] } }
  }
  return { asks: true, memories }
}

/** The stand-in for a version that is not written yet. */
const VERSION_TO_COME = 'version-to-come'

/**
 * The transcript as it will be once `target` has a new version: what a
 * regenerate is judged on before there is one. The version says something,
 * whatever the old line said.
 */
function withNewVersionOf(messages: readonly MessageEvent[], target: MessageEvent): MessageEvent[] {
  const swipeGroupId = target.swipeGroupId ?? VERSION_TO_COME
  const grouped = messages.map(m => (m.id === target.id ? { ...m, swipeGroupId, swipeIndex: m.swipeIndex ?? 0 } : m))
  const versions = grouped.filter(m => m.swipeGroupId === swipeGroupId)
  const last = grouped.lastIndexOf(versions[versions.length - 1])
  const version: MessageEvent = {
    ...target, id: VERSION_TO_COME, content: VERSION_TO_COME, isSilentMessage: null, swipeGroupId,
    swipeIndex: Math.max(...versions.map(m => m.swipeIndex ?? 0)) + 1,
  }
  return [...grouped.slice(0, last + 1), version, ...grouped.slice(last + 1)]
}

/** The question put to the person; `MessageDeleteConfirmationResponse` of the API contract. */
interface LineMemoryQuestion {
  requiresConfirmation: true
  memoryCount: number
  memoryCountBeyondLine: number
  savedAction: MemoryCascadeAction | null
  memorySource: EditedMessageMemorySourceKind | null
  rereadable: boolean
  messageIds: string[]
  isSwipeGroup: boolean
}

/** What was settled before a line goes: a question, or what becomes of its memories. */
export interface LineMemoryVerdict {
  /** Every version of the line: they go, or are replaced, together. */
  messageIds: string[]
  question: LineMemoryQuestion | null
  /** With no question: the memories of other lines that may go. */
  othersToTake: string[]
}

/**
 * Judge a delete or a regenerate of `target` before anything is done, and put
 * the question when there is one. The one door for both: the routes call this
 * and nothing else decides whether the person is asked. A caller awaits nothing
 * between the verdict and the act.
 *
 * @param messages the chat's message events in order, as stored
 * @throws as {@link mustAskFirst}
 */
export async function askAboutLine(
  act: LineAct,
  chat: Pick<ChatMetadata, 'id' | 'participants' | 'chatType'>,
  messages: MessageEvent[],
  target: MessageEvent,
  choice: LineMemoryChoice,
): Promise<LineMemoryVerdict> {
  const messageIds = target.swipeGroupId
    ? messages.filter(m => m.swipeGroupId === target.swipeGroupId).map(m => m.id)
    : [target.id]
  const judged = act === 'regenerate' ? withNewVersionOf(messages, target) : messages
  const memoryAction = choice.memoryAction && actionFor(act, choice.memoryAction)
  const { asks, memories } = await mustAskFirst(chat, judged, messageIds, { ...choice, memoryAction }, act)
  const memoryCount = memories.ids.length
  const memoryCountBeyondLine = memories.beyondLine.length
  logger.debug('[MessageEdit] Judged the memories of the turn before a line goes', {
    act, messageId: target.id, chatId: chat.id, ...choice, memoryCount, memoryCountBeyondLine, asks,
  })
  return {
    messageIds,
    othersToTake: memories.beyondLine,
    question: asks
      ? {
          requiresConfirmation: true,
          memoryCount,
          memoryCountBeyondLine,
          savedAction: choice.asked ? null : memoryAction,
          memorySource: locateMemorySource(messages, target, chat.chatType)?.kind ?? null,
          rereadable: act === 'regenerate' || leavesSomethingToRead(chat, messages, messageIds),
          messageIds,
          isSwipeGroup: !!target.swipeGroupId,
        }
      : null,
  }
}

/** Whether "Delete and regenerate" would take the memories: not when the rest of the turn is there and cannot be read again. */
async function takesMemories(
  chat: Pick<ChatMetadata, 'id' | 'participants' | 'chatType'>,
  messages: MessageEvent[],
  lineIds: readonly string[],
  act: LineAct,
): Promise<boolean> {
  const going = new Set(lineIds)
  try {
    const { rest, plan } = await planRestOfTurn(chat, messages, lineIds, messages.filter(m => !going.has(m.id)), act)
    return rest === null || plan !== null
  } catch (error) {
    if (error instanceof InvalidSettingError) return false
    throw error
  }
}

/**
 * Have what a running job of the turn stamps with the deleted lines retired
 * once it is done: a reread that finds none of its lines reads nothing.
 */
async function clearUpAfter(
  running: NonNullable<Awaited<ReturnType<typeof runningTurnExtraction>>>,
  deletedIds: readonly string[],
  act: LineAct,
): Promise<void> {
  const jobId = await enqueueMemoryExtraction({
    chatId: running.payload.chatId,
    turnOpenerMessageId: running.turnOpenerMessageId,
    extractionAnchorMessageId: running.payload.extractionAnchorMessageId ?? null,
    connectionProfileId: running.payload.connectionProfileId,
    backfill: true,
    reread: { messageIds: [...deletedIds], reason: REASON_OF[act], fromLinesOn: true },
  })
  ensureProcessorRunning()
  logger.debug('[MessageEdit] A job of the turn is running; what it stamps with the deleted lines goes after it', {
    chatId: running.payload.chatId, runningJobId: running.jobId, jobId, lines: deletedIds.length,
  })
}

/**
 * Retire the memories of lines that were deleted ({@link memoriesOfLines}), and
 * with `reread` form them again from what is left of their turn
 * ({@link restOfTurn}). Call after the rows are gone; `before` is the transcript
 * with them. The memories are looked up again now: one stamped with a deleted
 * line since goes too, but of other lines' only those in `othersToTake`, which
 * the person was told of ({@link askAboutLine}). A job of the turn that is still
 * running is followed by one that retires what it writes.
 *
 * With a reread: no memories and no running job, nothing to read again; nothing
 * left that extraction reads, they are retired and no job is queued; no
 * profile, they stay and the answer says so.
 *
 * Never throws: the lines are gone whatever happens here, so a step that fails
 * is logged and named in the answer.
 *
 * For a regenerate the lines are the replaced versions, still in the chat;
 * `before` is the transcript with the new one in it, and the turn is read again
 * whether or not it had memories, for the new version is not remembered yet.
 */
export async function settleMemoriesOfLines(
  act: LineAct,
  chat: Pick<ChatMetadata, 'id' | 'participants' | 'chatType'>,
  before: MessageEvent[],
  deletedIds: readonly string[],
  { reread, othersToTake }: { reread: boolean; othersToTake: readonly string[] },
): Promise<SettledLineMemories> {
  const outcome: SettledLineMemories = { memoriesDeleted: 0, memoryJobId: null, memoryDeleteFailed: false, memoryRegenerateFailed: false }
  let step: 'look up' | 'plan' | 'retire' | 'queue the reread' | 'clear up' = 'look up'
  try {
    // No job drew on a line that says nothing, unless it opened the turn.
    const [turn] = turnsOfLines(chat, before, linesThatTakeTheirTurn(before, deletedIds, act))
    const running = turn ? await runningTurnExtraction(chat.id, turn.locator) : null
    const found = await memoriesOfLines(chat, before, deletedIds, act)
    const unspokenFor = new Set(found.beyondLine)
    othersToTake.forEach(id => unspokenFor.delete(id))
    const memoryIds = found.ids.filter(id => !unspokenFor.has(id))
    if (unspokenFor.size > 0) {
      logger.info('[MessageEdit] Memories of other lines were written after the count; they stay', { chatId: chat.id, memories: unspokenFor.size })
    }
    if (memoryIds.length === 0 && !running && act === 'delete') return outcome

    step = 'plan'
    let plan: RereadPlan | null = null
    let rest: RestOfTurn | null = null
    if (reread) {
      // Strict: an unreadable transcript is not one with no line left.
      const now = (await getRepositories().chats.readEveryEvent(chat.id)).rows.filter((m): m is MessageEvent => m.type === 'message')
      ;({ rest, plan } = await planRestOfTurn(chat, before, deletedIds, now, act))
      if (rest && !plan) return { ...outcome, memoryRegenerateFailed: true }
    }

    step = 'retire'
    if (memoryIds.length > 0) outcome.memoriesDeleted = (await retireMemories(memoryIds, { reason: REASON_OF[act] })).retired

    if (plan && rest) {
      step = 'queue the reread'
      outcome.memoryJobId = await enqueueReread(chat.id, plan, rest.reread)
    } else if (running) {
      step = 'clear up'
      await clearUpAfter(running, deletedIds, act)
    }
    logger.info('[MessageEdit] Settled the memories of lines', {
      act, chatId: chat.id, lines: deletedIds.length, reread, lineLeft: rest?.target.id ?? null, joined: !!rest?.reread.fromLinesOn, ...outcome,
    })
    return outcome
  } catch (error) {
    logger.error('[MessageEdit] The lines were deleted or replaced, but their memories could not be dealt with', {
      act, chatId: chat.id, messageIds: [...deletedIds], reread, step, memoriesDeleted: outcome.memoriesDeleted, error: getErrorMessage(error),
    })
    return {
      ...outcome,
      memoryDeleteFailed: step !== 'plan' && step !== 'queue the reread',
      memoryRegenerateFailed: reread && step !== 'clear up',
    }
  }
}

/**
 * The lines a reread with `fromLinesOn` covers: from the first of `messageIds`
 * still in the chat to the end of its turn; one that was regenerated since is
 * there as its new version. Empty when none of them is.
 */
function linesFromOn(messages: MessageEvent[], messageIds: readonly string[]): MessageEvent[] {
  const live = withoutSupersededSwipes(messages)
  const wanted = new Set(messageIds)
  const standing = liveSwipeVariantIds(messages)
  for (const m of messages) if (m.swipeGroupId && wanted.has(m.id)) wanted.add(standing.get(m.swipeGroupId)!)
  const start = live.findIndex(m => wanted.has(m.id))
  if (start === -1) return []
  const next = live.findIndex((m, i) => i > start && opensTurn(m))
  return live.slice(start, next === -1 ? undefined : next)
}

/**
 * Where the job of a reread starts reading: after which message, or null from
 * the turn's start. Undefined when there is nothing for it to read.
 */
export async function rereadStart(payload: MemoryExtractionPayload): Promise<string | null | undefined> {
  const { chatId, reread } = payload
  if (!reread?.fromLinesOn) return payload.extractAfterMessageId ?? null
  const messages = (await getRepositories().chats.readEveryEvent(chatId)).rows.filter((m): m is MessageEvent => m.type === 'message')
  const [first] = linesFromOn(messages, reread.messageIds)
  const live = withoutSupersededSwipes(messages)
  const after = first ? (live[live.findIndex(m => m.id === first.id) - 1]?.id ?? null) : undefined
  logger.debug('[MessageEdit] Found where a reread starts', { chatId, firstLineId: first?.id ?? null, after: after ?? null })
  return after
}

/**
 * Retire what the turn of a rewritten line has gained since
 * {@link regenerateEditedMessageMemories} retired its memories: a job of the
 * turn that was running then may have read the old text, and wrote memories
 * for the newer lines that a whole read would count again (#1009). Called by
 * the reread job before it reads. Returns how many were retired; 0 when the
 * chat or the turn is gone.
 */
export async function retireTurnMemoriesBeforeReread(payload: MemoryExtractionPayload): Promise<number> {
  const { chatId, reread } = payload
  if (!reread) return 0
  const repos = getRepositories()
  const chat = await repos.chats.findById(chatId)
  if (!chat) {
    logger.debug('[MessageEdit] Chat gone before its turn was read again; nothing to retire', { chatId })
    return 0
  }
  const messages = (await repos.chats.getMessages(chatId)).filter((m): m is MessageEvent => m.type === 'message')

  const retire = async (messageIds: readonly string[]) => {
    const memoryIds = await findExtractedFrom(messageIds, 'turn')
    const retired = memoryIds.length > 0 ? (await retireMemories(memoryIds, { reason: reread.reason })).retired : 0
    logger.debug('[MessageEdit] Checked the turn for memories written since the line was rewritten', {
      chatId,
      messageIds: reread.messageIds,
      turnOpenerMessageId: payload.turnOpenerMessageId,
      fromLinesOn: !!reread.fromLinesOn,
      retired,
    })
    return retired
  }
  if (reread.fromLinesOn) {
    const lines = linesFromOn(messages, reread.messageIds).filter(m => !m.systemSender).map(m => m.id)
    return retire([...new Set([...reread.messageIds, ...lines])])
  }

  // The opener and the anchor stand in for a rewritten line deleted since.
  const lineIds = [...reread.messageIds, payload.turnOpenerMessageId, payload.extractionAnchorMessageId]
  const sourceMessageIds = new Set<string>()
  let found = false
  for (const target of messages.filter(m => lineIds.includes(m.id))) {
    const source = locateMemorySource(messages, target, chat.chatType)
    if (
      source?.kind !== 'turn' ||
      (source.locator.turnOpenerMessageId ?? null) !== (payload.turnOpenerMessageId ?? null) ||
      (source.locator.extractionAnchorMessageId ?? null) !== (payload.extractionAnchorMessageId ?? null)
    ) continue
    found = true
    source.sourceMessageIds.forEach(id => sourceMessageIds.add(id))
  }
  if (!found) {
    logger.debug('[MessageEdit] The rewritten line\'s turn is no longer there; nothing to retire', { chatId, messageIds: reread.messageIds })
    return 0
  }

  // A job that read a line before it was deleted stamps its memories with it.
  const inChat = new Set(messages.map(m => m.id))
  reread.messageIds.filter(id => !inChat.has(id)).forEach(id => sourceMessageIds.add(id))

  return retire([...sourceMessageIds])
}
