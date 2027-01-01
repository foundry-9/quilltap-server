/**
 * Closing a scene by hand: the operator's own filing for one stretch of one
 * chat. It does what the sweep cannot: it knows who witnessed what, keeps an
 * item to its witnesses, and can send an item to any history.
 *
 * The ledger (`chat_scene_closes`) is written only here, through one function
 * each for: file a close, dismiss a stretch, remove the latest close. Runs in
 * the parent, from the routes; drafting calls the model from the route, like
 * a swipe.
 *
 * Design of record: docs/developer/features/complete/scene-closing-and-history.md
 *
 * @module scene-close/service
 */

import { getRepositories } from '@/lib/repositories/factory'
import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution'
import { loadSpeakerNames, speakerLabel } from '@/lib/chat/speaker-names'
import { framedEstablishedFactBody, isEstablishedFact, isEstablishedFactAnnouncement } from '@/lib/chat/established-fact'
import { isFoldEligibleMessage } from '@/lib/memory/extraction/window'
import { memoryClockFor, memoryDateStamp } from '@/lib/memory/time/clock'
import { retireMemories } from '@/lib/memory/retire'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { resolveProjectStore } from '@/lib/mount-index/reach'
import { enqueueMemoryExtraction, isSceneCloseJobInFlight, type MemoryExtractionPayload } from '@/lib/background-jobs/queue-service'
import { anchorProfileFor } from '@/lib/llm/chat-background-model'
import { pickExtractionConnectionProfileId } from '@/lib/memory/extraction/context'
import { postLibrarianSceneCloseAnnouncement } from '@/lib/services/librarian-notifications/writer'
import { publishRealtime } from '@/lib/realtime/bus'
import { calculateTimestampAt } from '@/lib/chat/timestamp-utils'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'
import { HISTORY_STANDING_PATH, renderEntryDocuments, type EntryChatPart } from '@/lib/history/entry'
import {
  createEntryDocument,
  historyStoreRefusal,
  readHistoryDocument,
  replaceHistoryDocument,
  resolveHistoryOwnerStore,
  takeBackHistoryDocument,
  type HistoryStore,
} from '@/lib/history/store'
import { DocumentConflictError } from '@/lib/documents/core'
import { draftStandingProposal, readStandingFacts } from '@/lib/history/standing'
import { startHistory } from '@/lib/history/manage'
import { resolveHistoryRoute } from '@/lib/history/route'
import { resolveHistorySourceChats } from '@/lib/history/sources'
import type { MessageEvent } from '@/lib/schemas/types'
import { drewOnClosedFile } from '@/lib/schemas/chat.types'
import type { ChatSceneClose, History, HistoryFiling, HistoryOwnerKind, SceneRecordItem, SceneScope } from '@/lib/schemas/history.types'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { isDomainError } from '@/lib/domain-error'
import { withoutDiskPaths } from '@/lib/public-error-text'
import { createKeyedLock } from '@/lib/utils/keyed-lock'
import {
  CLOSE_SLICE_LINES,
  CLOSE_MIN_SLICE_LINES,
  buildCloseDraftMessages,
  parseCloseDraft,
  type CloseLine,
  type CloseScopeOffer,
} from './draft'
import { SceneCloseError, closeEndIndex, loadChatLedgerView, stretchThrough, type ChatLedgerView } from './stretch'
import { witnessesOfRange } from '@/lib/memory/extraction/window'
import { holdersKeepingEpisodes } from './pass'
import { compareTitles } from '@/lib/utils/title-sort'
import { isInvalidRowError, isUnreadableError } from '@/lib/database/repository-errors'
import { isEmptyDraftAnswer } from '@/lib/history/draft'

export { SceneCloseError } from './stretch'

const moduleLogger = logger.child({ module: 'scene-close.service' })

// ============================================================================
// Scopes
// ============================================================================

/** A scope the dialog offers. */
export interface ScopeOnOffer {
  key: string
  label: string
  scope: SceneScope
  /** The owner keeps a history now (ticking one that does not starts it, with the sweep off). */
  hasHistory: boolean
  /** Why the scope's store cannot take a write; the chip is disabled. */
  refusal: string | null
}

export function scopeKey(scope: SceneScope): string {
  return scope.kind === 'general' ? 'general' : `${scope.kind}:${scope.id}`
}

function ownerOf(scope: SceneScope): { ownerKind: HistoryOwnerKind; ownerId: string | null } {
  return scope.kind === 'general' ? { ownerKind: 'general', ownerId: null } : { ownerKind: scope.kind, ownerId: scope.id }
}

/**
 * The scopes on offer at a close: every group a witness of the stretch
 * belongs to; the chat's project, when it has one and its store is there
 * (a frozen one is offered with its refusal, as the others are); General, listed last.
 */
export async function scopesOnOffer(view: ChatLedgerView, stretchWitnessIds: readonly string[]): Promise<ScopeOnOffer[]> {
  const repos = getRepositories()
  const offers: ScopeOnOffer[] = []
  const groupIds = new Set<string>()
  for (const characterId of stretchWitnessIds) {
    for (const m of await repos.groupCharacterMembers.findByCharacterId(characterId)) groupIds.add(m.groupId)
  }
  const groups: ScopeOnOffer[] = []
  for (const groupId of groupIds) {
    // Raw: only the name is wanted, and a damaged group store must not cost the close every scope.
    const group = await repos.groups.findByIdRaw(groupId)
    if (!group) continue
    const history = await repos.histories.findByOwner('group', groupId)
    const store = await resolveHistoryOwnerStore('group', groupId)
    groups.push({
      key: `group:${groupId}`,
      label: `Group: ${group.name}`,
      scope: { kind: 'group', id: groupId },
      hasHistory: !!history,
      refusal: store ? await historyStoreRefusal(store.mountPointId) : null,
    })
  }
  groups.sort((a, b) => compareTitles(a.label, b.label))
  offers.push(...groups)

  if (view.chat.projectId) {
    const resolution = await resolveProjectStore(view.chat.projectId, { for: 'read', context: 'scene-close' })
    if (resolution.store && resolution.mountPointId) {
      const history = await repos.histories.findByOwner('project', view.chat.projectId)
      offers.push({
        key: `project:${view.chat.projectId}`,
        label: `Project: ${resolution.projectName ?? 'this project'}`,
        scope: { kind: 'project', id: view.chat.projectId },
        hasHistory: !!history,
        refusal: await historyStoreRefusal(resolution.mountPointId),
      })
    }
  }

  const general = await resolveHistoryOwnerStore('general', null)
  offers.push({
    key: 'general',
    label: 'Quilltap General',
    scope: { kind: 'general' },
    hasHistory: !!(await repos.histories.findByOwner('general', null)),
    refusal: general ? await historyStoreRefusal(general.mountPointId) : 'Quilltap General has no store.',
  })
  return offers
}

// ============================================================================
// Drafting
// ============================================================================

/** An item as the dialog receives it. */
export interface DialogItem {
  lead: string
  text: string
  timePhrase: string | null
  firstMessageId: string | null
  lastMessageId: string | null
  witnessCharacterIds: string[]
  /** Scope keys the drafter suggested (hints; every item starts at witnesses only). */
  suggestedScopes: string[]
  /** A suggested world-change fact; the toggle starts on only when the drafter proposed it. */
  worldChange: string | null
  worldChangeOn: boolean
  /** True for an item made from an established fact (offered, toggle off). */
  fromEstablishedFact: boolean
}

export interface CloseDraftSlice {
  title: string
  items: DialogItem[]
  /** The message to start the next slice after, or null when this was the last. */
  nextAfterMessageId: string | null
  slicesRemaining: number
  /** The characters who heard any part of the stretch (a hand-added item's witnesses). */
  stretchWitnessIds: string[]
  /** Characters of the chat, by id, for the witness chips. */
  characters: Array<{ id: string; name: string }>
  scopes: ScopeOnOffer[]
  /** Leads a sweep already filed from this stretch, so they are not filed twice. */
  sweptLeads: string[]
}

/** The numbered lines a drafter sees for `messages`. */
async function closeLines(view: ChatLedgerView, messages: readonly MessageEvent[]): Promise<CloseLine[]> {
  const names = await loadSpeakerNames(view.chat)
  const seatName = new Map<string, string>()
  for (const seat of view.chat.participants) {
    const label = speakerLabel({ participantId: seat.id, role: 'ASSISTANT' }, names)
    seatName.set(seat.id, label)
  }
  const present = (id: string) => [...(view.heard.get(id) ?? [])].map(s => seatName.get(s) ?? 'Someone')
  const lines: CloseLine[] = []
  for (const m of messages) {
    if (m.systemSender === 'host' && m.hostEvent?.participantId && (m.systemKind === 'add' || m.systemKind === 'remove' || m.systemKind === 'status-change')) {
      lines.push({
        n: lines.length + 1,
        messageId: m.id,
        createdAt: m.createdAt ?? null,
        speaker: null,
        text: m.opaqueContent ?? m.content ?? '',
        heardBy: present(m.id),
        public: true,
        kind: 'presence',
      })
      continue
    }
    if (isEstablishedFactAnnouncement(m) && !drewOnClosedFile(m)) {
      lines.push({ n: lines.length + 1, messageId: m.id, createdAt: m.createdAt ?? null, speaker: null, text: m.content ?? '', heardBy: present(m.id), public: true, kind: 'established-fact' })
      continue
    }
    if (!isFoldEligibleMessage(m)) continue
    const whisper = Array.isArray(m.targetParticipantIds) && m.targetParticipantIds.length > 0
    lines.push({
      n: lines.length + 1,
      messageId: m.id,
      createdAt: m.createdAt ?? null,
      speaker: speakerLabel(m, names),
      text: framedEstablishedFactBody(m, 'plain') ?? m.content ?? '',
      heardBy: present(m.id),
      public: !whisper,
      kind: 'spoken',
    })
  }
  return lines
}

/** Leads a sweep filed from inside this stretch. */
async function sweptLeadsInStretch(chatId: string, stretchIds: ReadonlySet<string>): Promise<string[]> {
  const repos = getRepositories()
  const cursors = await repos.historySweepCursors.findByChatId(chatId)
  if (!cursors.some(c => stretchIds.has(c.lastMessageId))) {
    // No cursor stopped inside; one may have passed through it.
  }
  const leads: string[] = []
  for (const cursor of cursors) {
    const filings = await repos.historyFilings.findByHistoryId(cursor.historyId)
    for (const f of filings) {
      if (f.kind !== 'entry' || f.origin !== 'sweep') continue
      const touches = f.sources.some(s => s.chatId === chatId && (stretchIds.has(s.firstMessageId) || stretchIds.has(s.lastMessageId)))
      if (touches) leads.push(...f.leads)
    }
  }
  return [...new Set(leads)]
}

/**
 * Draft one slice of the stretch through `throughMessageId`, starting after
 * `afterMessageId` (or at the stretch's start). Calls the model.
 */
export async function draftCloseSlice(chatId: string, throughMessageId: string, afterMessageId?: string | null): Promise<CloseDraftSlice> {
  const view = await loadChatLedgerView(chatId)
  const { messages: stretch } = stretchThrough(view, throughMessageId)
  const allLines = await closeLines(view, stretch)
  const startAt = afterMessageId ? allLines.findIndex(l => l.messageId === afterMessageId) + 1 : 0
  const remaining = allLines.slice(Math.max(0, startAt))
  let sliceSize = CLOSE_SLICE_LINES
  let sliceLines = remaining.slice(0, sliceSize).map((l, i) => ({ ...l, n: i + 1 }))

  const stretchIds = stretch.map(m => m.id)
  const stretchWitnessIds = witnessesOfRange(stretchIds, view.heard, view.seats)
  const scopes = await scopesOnOffer(view, stretchWitnessIds)
  const offers: CloseScopeOffer[] = scopes.filter(s => s.key !== 'general' && !s.refusal).map(s => ({ label: s.label, key: s.key }))
  const characters = await Promise.all(
    [...new Set(view.chat.participants.map(p => p.characterId).filter((id): id is string => !!id))].map(async id => ({
      id,
      name: (await getRepositories().characters.findByIdRaw(id))?.name ?? 'Someone',
    })),
  )

  let title = ''
  const items: DialogItem[] = []
  if (sliceLines.length > 0) {
    const route = await resolveHistoryRoute(view.chat)
    if (!route) throw new SceneCloseError('No connection profile can draft for this chat.', 409)
    const clock = await memoryClockFor(view.chat)
    const draftSlice = async () => {
      const lastStamped = [...sliceLines].reverse().find(l => l.createdAt)
      return executeCheapLLMTask(
        route.selection,
        buildCloseDraftMessages({
          chatTitle: view.chat.title || 'Untitled conversation',
          lines: sliceLines,
          scopes: offers,
          clock: { nowIso: lastStamped?.createdAt ?? new Date().toISOString(), timelineMode: clock.timelineMode ?? 'realtime', timeZone: clock.timeZone },
          sliceNote: afterMessageId ? 'This is a later part of the stretch; earlier parts were drafted separately.' : undefined,
        }),
        SINGLE_USER_ID,
        raw => parseCloseDraft(raw, sliceLines, offers),
        'scene-close-draft',
        chatId,
        undefined,
        route.uncensoredFallback ?? undefined,
        route.maxTokens,
      )
    }
    let result = await draftSlice()
    // A reasoning model can think itself out of room and answer nothing: try
    // fewer lines, and the rest of the stretch becomes later slices.
    while (!result.success && isEmptyDraftAnswer(result.error) && sliceLines.length > CLOSE_MIN_SLICE_LINES) {
      sliceSize = Math.max(CLOSE_MIN_SLICE_LINES, Math.ceil(sliceLines.length / 2))
      sliceLines = remaining.slice(0, sliceSize).map((l, i) => ({ ...l, n: i + 1 }))
      moduleLogger.info('A close slice got no answer; drafting fewer lines', { chatId, lines: sliceLines.length })
      result = await draftSlice()
    }
    if (!result.success || !result.result) {
      throw new SceneCloseError(`The draft could not be made: ${result.error ?? 'no answer'}`, 409)
    }
    title = result.result.title
    const order = new Map(view.messages.map((m, i) => [m.id, i]))
    for (const item of result.result.items) {
      const a = order.get(item.firstMessageId) ?? 0
      const b = order.get(item.lastMessageId) ?? a
      const ids = view.messages.slice(Math.min(a, b), Math.max(a, b) + 1).map(m => m.id)
      items.push({
        lead: item.lead,
        text: item.text,
        timePhrase: item.timePhrase,
        firstMessageId: item.firstMessageId,
        lastMessageId: item.lastMessageId,
        witnessCharacterIds: witnessesOfRange(ids, view.heard, view.seats),
        suggestedScopes: item.suggestedScopes,
        worldChange: item.worldChange,
        worldChangeOn: !!item.worldChange,
        fromEstablishedFact: false,
      })
    }
    // Each established fact comes back as an item, offered as a possible world change with the toggle off.
    for (const line of sliceLines.filter(l => l.kind === 'established-fact')) {
      items.push({
        lead: 'Established fact',
        text: line.text,
        timePhrase: null,
        firstMessageId: line.messageId,
        lastMessageId: line.messageId,
        witnessCharacterIds: witnessesOfRange([line.messageId], view.heard, view.seats),
        suggestedScopes: [],
        worldChange: line.text,
        worldChangeOn: false,
        fromEstablishedFact: true,
      })
    }
    // A seat line posted as an established fact is offered the same way.
    for (const line of sliceLines.filter(l => l.kind === 'spoken')) {
      const m = view.messages[order.get(line.messageId) ?? -1]
      if (!m || !isEstablishedFact(m)) continue
      items.push({
        lead: 'Established fact',
        text: m.content ?? line.text,
        timePhrase: null,
        firstMessageId: line.messageId,
        lastMessageId: line.messageId,
        witnessCharacterIds: witnessesOfRange([line.messageId], view.heard, view.seats),
        suggestedScopes: [],
        worldChange: m.content ?? line.text,
        worldChangeOn: false,
        fromEstablishedFact: true,
      })
    }
  }

  const slicesRemaining = Math.max(0, Math.ceil((remaining.length - sliceLines.length) / CLOSE_SLICE_LINES))
  const nextAfterMessageId = slicesRemaining > 0 ? sliceLines[sliceLines.length - 1]?.messageId ?? null : null
  moduleLogger.debug('Close slice drafted', {
    chatId,
    throughMessageId,
    lines: sliceLines.length,
    items: items.length,
    slicesRemaining,
  })
  return {
    title,
    items,
    nextAfterMessageId: nextAfterMessageId ? stretch.find(m => m.id === nextAfterMessageId)?.id ?? null : null,
    slicesRemaining,
    stretchWitnessIds,
    characters,
    scopes,
    sweptLeads: await sweptLeadsInStretch(chatId, new Set(stretchIds)),
  }
}

// ============================================================================
// Standing facts at a close
// ============================================================================

export interface CloseStandingProposal {
  scope: SceneScope
  label: string
  current: string
  proposed: string
  baseMtime: number | null
}

/** A history left without a proposal, because its standing facts, or Quilltap's record of it, could not be read. */
export interface UnreadStanding {
  scope: SceneScope
  label: string
  /** Why, in words a person may see. */
  reason: string
}

const KIND_NAMES = { general: 'Quilltap General', group: 'Group', project: 'Project' } as const

/** A scope as the dialog names it; the kind alone when its owner's name could not be read. */
function scopeLabel(scope: SceneScope, name: string | null): string {
  return name === null || scope.kind === 'general' ? KIND_NAMES[scope.kind] : `${KIND_NAMES[scope.kind]}: ${name}`
}

/** What was being done for a history: reading the rows of it and its owner, reading the file of its standing facts, or writing to it. */
type HistoryStep = 'record' | 'file' | 'entry' | 'facts'

/**
 * Why a history was left out, for the person closing the scene. A refusal is
 * told in its own sentence; any other error's words are the driver's or the
 * disk's, and stay in the log.
 */
function leftOutReason(error: unknown, step: HistoryStep): string {
  // The folder of its store is away: a write says so itself, a failed read in its cause.
  const cause = isUnreadableError(error) ? (error as { cause?: unknown }).cause : null
  if ((error as { code?: unknown } | null)?.code === 'STORE_UNAVAILABLE' || (isDomainError(cause) && cause.refusal.code === 'CONFLICT')) {
    return 'The folder of its document store is beyond our reach; perhaps a drive has been unplugged.'
  }
  if (isDomainError(error)) return withoutDiskPaths(error.sentence)
  if (!isUnreadableError(error)) return `Its document store declined to take ${step === 'facts' ? 'them' : 'the entry'}.`
  const what = step === 'file' ? 'The file they are kept in' : "Quilltap's own record of it"
  if (isInvalidRowError(error)) return `${what} has suffered some calamity and can no longer be read.`
  return step === 'file' ? `${what} declined to be read.` : `${what} declined to open just now.`
}

/**
 * Propose standing facts for each history a world change reaches. Calls the
 * model, once for each, and only when every file has been read. A history whose
 * file, own row or owner's row cannot be read loses its own proposal and no
 * other's, and is answered in `unread`: nothing is drafted from an empty text
 * unless the history has none.
 */
export async function proposeCloseStanding(
  chatId: string,
  items: readonly SceneRecordItem[],
): Promise<{ proposals: CloseStandingProposal[]; unread: UnreadStanding[] }> {
  const repos = getRepositories()
  const chat = await repos.chats.findById(chatId)
  if (!chat) throw new SceneCloseError('No such chat.', 404)
  const byScope = new Map<string, { scope: SceneScope; facts: string[] }>()
  for (const item of items) {
    if (!item.worldChange) continue
    for (const scope of item.scopes) {
      const key = scopeKey(scope)
      const entry = byScope.get(key) ?? { scope, facts: [] }
      entry.facts.push(item.worldChange)
      byScope.set(key, entry)
    }
  }

  const readable: Array<Omit<Parameters<typeof draftStandingProposal>[0], 'chat'> & { scope: SceneScope; label: string }> = []
  const unread: UnreadStanding[] = []
  for (const { scope, facts } of byScope.values()) {
    const { ownerKind, ownerId } = ownerOf(scope)
    let name: string | null = null
    let reading: 'record' | 'file' = 'record'
    try {
      const history = await repos.histories.findByOwner(ownerKind, ownerId)
      const store = await resolveHistoryOwnerStore(ownerKind, ownerId)
      if (store) name = store.ownerName
      reading = 'file'
      const current = store ? await readStandingFacts(store.mountPointId) : { content: '', mtime: null }
      readable.push({ scope, label: scopeLabel(scope, name), history, ownerName: name ?? KIND_NAMES[scope.kind], facts, current })
    } catch (error) {
      if (!isUnreadableError(error)) throw error
      unread.push({ scope, label: scopeLabel(scope, name), reason: leftOutReason(error, reading) })
      moduleLogger.warn('A history could not be read at a close; no standing facts are proposed for it', {
        chatId,
        scope: scopeKey(scope),
        reading,
        code: error.code,
        error: getErrorMessage(error),
      })
    }
  }

  const proposals: CloseStandingProposal[] = []
  for (const { scope, label, ...input } of readable) {
    const drafted = await draftStandingProposal({ ...input, chat })
    if (!drafted) continue
    proposals.push({ scope, label, current: input.current.content, proposed: drafted.proposedText, baseMtime: drafted.baseMtime })
  }
  moduleLogger.debug('Standing facts proposed at a close', { chatId, scopes: byScope.size, proposals: proposals.length, unread: unread.length })
  return { proposals, unread }
}

// ============================================================================
// The ledger's three writers
// ============================================================================

/** Move every history's sweep cursor for the chat forward to the close's last message, when it is behind. Never back. */
async function moveSweepCursorsPast(view: ChatLedgerView, through: MessageEvent): Promise<void> {
  const repos = getRepositories()
  const order = new Map(view.messages.map((m, i) => [m.id, i]))
  const throughIdx = order.get(through.id) ?? -1
  const throughAt = Date.parse(through.createdAt ?? '')
  const cursors = new Map((await repos.historySweepCursors.findByChatId(view.chat.id)).map(c => [c.historyId, c]))
  for (const history of await repos.histories.findAllOrThrow()) {
    const reads = (await resolveHistorySourceChats(history, [view.chat])).length > 0
    const cursor = cursors.get(history.id)
    if (!reads && !cursor) continue
    if (cursor) {
      const idx = order.get(cursor.lastMessageId)
      const behind = idx !== undefined ? idx < throughIdx : Date.parse(cursor.lastMessageAt) < throughAt
      if (!behind) continue
    }
    await repos.historySweepCursors.setCursor(history.id, view.chat.id, through.id, through.createdAt ?? new Date().toISOString())
  }
}

/** Move the sweep cursors past `close`, answering whether they were moved. Logs and never throws: the close is stored already. */
async function tryMoveSweepCursorsPast(view: ChatLedgerView, close: ChatSceneClose): Promise<boolean> {
  const endIdx = closeEndIndex(view.messages, close)
  if (endIdx === -1) return true
  try {
    await moveSweepCursorsPast(view, view.messages[endIdx])
    return true
  } catch (error) {
    moduleLogger.error('Could not move the sweep cursors past a close', {
      chatId: view.chat.id,
      sceneCloseId: close.id,
      error: getErrorMessage(error),
    })
    return false
  }
}

/** A history that did not take what the close sent it. */
export interface UnfiledHistory {
  scope: SceneScope
  label: string
  /** Why, in words a person may see. */
  reason: string
}

/** A close's input, as the dialog confirms it. */
export interface FileCloseInput {
  throughMessageId: string
  title: string
  items: SceneRecordItem[]
  standing: Array<{ scope: SceneScope; text: string; baseMtime: number | null }>
}

export interface FileCloseResult {
  close: ChatSceneClose
  entries: Array<{ scope: SceneScope; path: string; itemCount: number }>
  /** The histories the entry could not be filed to, or not all of it. {@link refileClose} files what is missing. */
  failed: UnfiledHistory[]
  /** The daily sweeps were not told to pass over the stretch, so one may still file from it. {@link refileClose} tells them. */
  sweepsUntold: boolean
  standingAccepted: number
  /** The histories whose facts were changed by someone else after they were proposed, by scope key. */
  standingConflicts: string[]
  /** The histories whose facts could not be written for any other reason. */
  standingFailed: UnfiledHistory[]
  memoriesQueued: boolean
  /** Said plainly when no memory can be written (no embedding profile, or the job could not be queued). */
  memoryNote: string | null
}

/** What a second filing of a close did, and what is still undone. */
export type RefileCloseResult = Pick<FileCloseResult, 'entries' | 'failed' | 'sweepsUntold'>

/** The date by the chat's story clock at a time, when the chat keeps fictional time; else null. */
function storyDateOf(view: ChatLedgerView, atIso: string | null | undefined): string | null {
  const config = view.chat.timestampConfig
  if (!config?.useFictionalTime || !config.fictionalBaseTimestamp || !atIso) return null
  try {
    const at = calculateTimestampAt(
      new Date(atIso),
      config,
      config.timezone ?? undefined,
      view.chat.createdAt ? new Date(view.chat.createdAt) : undefined,
    )
    return at.isoValue.slice(0, 10)
  } catch {
    return null
  }
}

/**
 * The history of a scope and its store, each made where there is none.
 * `named` is told the owner's name as soon as it is known.
 *
 * @throws when the history, its owner or its store cannot be read, or the store cannot be made
 */
async function openHistory(scope: SceneScope, named: (ownerName: string) => void): Promise<{ history: History; store: HistoryStore }> {
  const { ownerKind, ownerId } = ownerOf(scope)
  // Asked without `ensure` first: with it, an owner that could not be read is answered as one that is not there.
  const known = await resolveHistoryOwnerStore(ownerKind, ownerId)
  if (known) named(known.ownerName)
  const history = (await getRepositories().histories.findByOwner(ownerKind, ownerId))
    ?? await startHistory(ownerKind, ownerId, { sweepEnabled: false })
  const store = await resolveHistoryOwnerStore(ownerKind, ownerId, { ensure: true })
  if (!store) throw new SceneCloseError('It has no document store, and none could be made for it.', 409)
  named(store.ownerName)
  return { history, store }
}

/** Write one entry document and record its filing row; takes the document back if the row cannot be saved. */
async function writeEntryFiling(
  mountPointId: string,
  day: string,
  content: string,
  rowFor: (path: string) => Omit<HistoryFiling, 'id' | 'createdAt' | 'updatedAt'>,
): Promise<string> {
  const path = await createEntryDocument(mountPointId, day, content)
  try {
    await getRepositories().historyFilings.create(rowFor(path))
  } catch (error) {
    await takeBackHistoryDocument(mountPointId, path)
    throw error
  }
  return path
}

/** The filings of one close, one at a time: what is not filed yet is asked for and then written, with waits between. */
const oneFilingAtATime = createKeyedLock('scene-close.filing')

async function fileCloseEntries(
  view: ChatLedgerView,
  close: ChatSceneClose,
): Promise<Pick<FileCloseResult, 'entries' | 'failed'> & { destinations: Array<{ name: string; itemCount: number }> }> {
  const byScope = new Map<string, { scope: SceneScope; items: SceneRecordItem[] }>()
  if (close.kind === 'filed') {
    for (const item of close.record) {
      for (const scope of item.scopes) {
        const key = scopeKey(scope)
        const entry = byScope.get(key) ?? { scope, items: [] }
        entry.items.push(item)
        byScope.set(key, entry)
      }
    }
  }
  if (byScope.size === 0) return { entries: [], failed: [], destinations: [] }

  const repos = getRepositories()
  let existingFilings: HistoryFiling[]
  let clock: Awaited<ReturnType<typeof memoryClockFor>>
  try {
    ;[existingFilings, clock] = await Promise.all([
      repos.historyFilings.findBySceneCloseId(close.id),
      memoryClockFor(view.chat),
    ])
  } catch (error) {
    const reason = leftOutReason(error, 'record')
    moduleLogger.warn('A close could not read what had been filed; no entry was written', {
      sceneCloseId: close.id,
      error: getErrorMessage(error),
    })
    return {
      entries: [],
      failed: [...byScope.values()].map(({ scope }) => ({ scope, label: scopeLabel(scope, null), reason })),
      destinations: [],
    }
  }

  const alreadyFiled = new Map<string, number>()
  for (const row of existingFilings) {
    if (row.kind !== 'entry') continue
    alreadyFiled.set(row.historyId, (alreadyFiled.get(row.historyId) ?? 0) + row.itemCount)
  }

  const filedAt = new Date().toISOString()
  const dayOf = (iso: string | null | undefined) => memoryDateStamp(iso ?? filedAt, clock) ?? filedAt.slice(0, 10)
  const storyDate = storyDateOf(view, close.throughAt)
  const previous = view.closes.filter(c => c.seq < close.seq).at(-1) ?? null
  const startIndex = closeEndIndex(view.messages, previous) + 1
  const endIndex = closeEndIndex(view.messages, close)
  const stretch = endIndex >= startIndex ? view.messages.slice(startIndex, endIndex + 1) : []
  const entries: FileCloseResult['entries'] = []
  const failed: UnfiledHistory[] = []
  const destinations: Array<{ name: string; itemCount: number }> = []

  for (const { scope, items } of byScope.values()) {
    let name: string | null = null
    let step: HistoryStep = 'record'
    let filedForScope = 0
    try {
      const { history, store } = await openHistory(scope, (ownerName) => { name = ownerName })
      const remaining = items.slice(alreadyFiled.get(history.id) ?? 0)
      if (remaining.length === 0) continue
      const refusal = await historyStoreRefusal(store.mountPointId)
      if (refusal) throw new SceneCloseError(refusal, 409)
      step = 'entry'
      const part: EntryChatPart = {
        chatId: view.chat.id,
        chatTitle: view.chat.title || 'Untitled conversation',
        fromDay: dayOf(stretch[0]?.createdAt ?? close.throughAt),
        toDay: dayOf(close.throughAt),
        items: remaining.map(i => ({ lead: i.lead, text: i.text, timePhrase: i.timePhrase ?? null })),
      }
      const docs = renderEntryDocuments({
        parts: [part],
        origin: 'close',
        filedAt,
        close: { sceneCloseId: close.id, title: close.title, storyDate },
      })
      // Named and sorted by the real day the stretch ended, as a sweep's entry is.
      for (const doc of docs) {
        const path = await writeEntryFiling(store.mountPointId, doc.day, doc.content, (writtenPath) => ({
          historyId: history.id,
          kind: 'entry',
          origin: 'close',
          sceneCloseId: close.id,
          mountPointId: store.mountPointId,
          path: writtenPath,
          runId: close.id,
          leads: doc.leads,
          sources: [{
            chatId: view.chat.id,
            chatTitle: part.chatTitle,
            firstMessageId: remaining[0]?.firstMessageId ?? stretch[0]?.id ?? close.throughMessageId,
            lastMessageId: remaining[remaining.length - 1]?.lastMessageId ?? close.throughMessageId,
            itemCount: doc.itemCount,
          }],
          itemCount: doc.itemCount,
          facts: [],
          proposedText: null,
          baseMtime: null,
          status: 'reviewed',
          filedAt,
          settledAt: filedAt,
        }))
        entries.push({ scope, path, itemCount: doc.itemCount })
        filedForScope += doc.itemCount
      }
      destinations.push({ name: store.ownerName, itemCount: filedForScope })
    } catch (error) {
      if (filedForScope > 0 && name) destinations.push({ name, itemCount: filedForScope })
      failed.push({ scope, label: scopeLabel(scope, name), reason: leftOutReason(error, step) })
      moduleLogger.warn('A close could not file to one history; the rest go ahead', {
        sceneCloseId: close.id,
        scope: scopeKey(scope),
        step,
        error: getErrorMessage(error),
      })
    }
  }

  return { entries, failed, destinations }
}

async function nextSeq(view: ChatLedgerView): Promise<number> {
  return (view.closes[view.closes.length - 1]?.seq ?? 0) + 1
}

/** Record a dismissal through `through`: nothing in the stretch is to be filed anywhere. */
async function writeDismissal(view: ChatLedgerView, through: MessageEvent, title: string): Promise<ChatSceneClose> {
  const repos = getRepositories()
  const close = await repos.chatSceneCloses.create({
    chatId: view.chat.id,
    seq: await nextSeq(view),
    kind: 'dismissed',
    throughMessageId: through.id,
    throughAt: through.createdAt ?? new Date().toISOString(),
    title,
    record: [],
  })
  await moveSweepCursorsPast(view, through)
  return close
}

/** Dismiss the stretch through a message. */
export async function dismissStretch(chatId: string, throughMessageId: string, title = ''): Promise<ChatSceneClose> {
  const view = await loadChatLedgerView(chatId)
  const { endIndex } = stretchThrough(view, throughMessageId)
  const through = view.messages[endIndex]
  const close = await writeDismissal(view, through, title)
  await postLibrarianSceneCloseAnnouncement({ chatId, title, dismissed: true, destinations: [], witnessItemCount: 0 })
  moduleLogger.info('Stretch dismissed', { chatId, sceneCloseId: close.id, seq: close.seq })
  publishRealtime('histories')
  publishRealtime('chats', chatId)
  return close
}

/** *Dismiss everything before here*: a dismissal through the message before the chosen one. */
export async function dismissBefore(chatId: string, beforeMessageId: string): Promise<ChatSceneClose> {
  const view = await loadChatLedgerView(chatId)
  const idx = view.messages.findIndex(m => m.id === beforeMessageId)
  if (idx <= 0) throw new SceneCloseError('There is nothing before that message to dismiss.', 400)
  const latestEnd = closeEndIndex(view.messages, view.closes[view.closes.length - 1])
  if (idx - 1 <= latestEnd) throw new SceneCloseError('Everything before that message is already closed.', 409)
  return dismissStretch(chatId, view.messages[idx - 1].id, '')
}

/** File a close: the record, the entries, the standing facts and the witnesses' memories. */
export async function fileClose(chatId: string, input: FileCloseInput): Promise<FileCloseResult> {
  const repos = getRepositories()
  const view = await loadChatLedgerView(chatId)
  const { endIndex } = stretchThrough(view, input.throughMessageId)
  const through = view.messages[endIndex]
  const chatCharacters = new Set(view.chat.participants.map(p => p.characterId).filter(Boolean) as string[])
  const record: SceneRecordItem[] = input.items.map(item => ({
    ...item,
    witnessCharacterIds: [...new Set(item.witnessCharacterIds)].filter(id => chatCharacters.has(id)),
    scopes: item.scopes.filter((s, i, all) => all.findIndex(o => scopeKey(o) === scopeKey(s)) === i),
  }))

  const close = await repos.chatSceneCloses.create({
    chatId,
    seq: await nextSeq(view),
    kind: 'filed',
    throughMessageId: through.id,
    throughAt: through.createdAt ?? new Date().toISOString(),
    title: input.title.trim(),
    record,
  })

  // ── Entries, one per wider scope with at least one item ─────────────────
  const { entries, failed, destinations } = await oneFilingAtATime(close.id, () => fileCloseEntries(view, close))

  // ── Standing facts the operator confirmed in the dialog ─────────────────
  let standingAccepted = 0
  const standingConflicts: string[] = []
  const standingFailed: UnfiledHistory[] = []
  const filedAt = new Date().toISOString()
  for (const s of input.standing) {
    let name: string | null = null
    let step: HistoryStep = 'record'
    let written = false
    try {
      const { history, store } = await openHistory(s.scope, (ownerName) => { name = ownerName })
      const refusal = await historyStoreRefusal(store.mountPointId)
      if (refusal) throw new SceneCloseError(refusal, 409)
      step = 'file'
      const current = await readHistoryDocument(store.mountPointId, HISTORY_STANDING_PATH)
      step = 'facts'
      // The base the dialog proposed against; a file made since (the history just started) is blank.
      const base = s.baseMtime ?? (current && current.content.trim().split('\n').length <= 6 ? current.mtime : null)
      await replaceHistoryDocument(store.mountPointId, HISTORY_STANDING_PATH, s.text.endsWith('\n') ? s.text : `${s.text}\n`, base)
      written = true
      standingAccepted++
      const facts = record.filter(i => i.worldChange && i.scopes.some(sc => scopeKey(sc) === scopeKey(s.scope))).map(i => i.worldChange as string)
      await repos.historyFilings.create({
        historyId: history.id,
        kind: 'standing-proposal',
        origin: 'close',
        sceneCloseId: close.id,
        mountPointId: store.mountPointId,
        path: HISTORY_STANDING_PATH,
        runId: close.id,
        leads: [],
        sources: [],
        itemCount: 0,
        facts,
        proposedText: s.text,
        baseMtime: s.baseMtime,
        status: 'accepted',
        filedAt,
        settledAt: filedAt,
      })
    } catch (error) {
      if (written) {
        moduleLogger.warn('Standing facts at a close were written, but the row noting them could not be saved', {
          sceneCloseId: close.id,
          scope: scopeKey(s.scope),
          error: getErrorMessage(error),
        })
      } else if (error instanceof DocumentConflictError) {
        standingConflicts.push(scopeKey(s.scope))
        moduleLogger.warn('Standing facts at a close changed meanwhile and were not written', {
          sceneCloseId: close.id,
          scope: scopeKey(s.scope),
          error: getErrorMessage(error),
        })
      } else {
        standingFailed.push({ scope: s.scope, label: scopeLabel(s.scope, name), reason: leftOutReason(error, step) })
        moduleLogger.warn('Standing facts at a close could not be written', {
          sceneCloseId: close.id,
          scope: scopeKey(s.scope),
          step,
          error: getErrorMessage(error),
        })
      }
    }
  }

  // ── The witnesses' memories, in the job child ───────────────────────────
  let memoriesQueued = false
  let memoryNote: string | null = null
  // The close is made, so a profile that cannot be read is not one that is not
  // set: the job is queued, and asks again when it runs.
  let embeddingMissing = false
  try {
    embeddingMissing = !(await repos.embeddingProfiles.findDefault())
  } catch (error) {
    if (!isUnreadableError(error)) throw error
    moduleLogger.warn('Could not read the embedding profile at a close; its memories are queued all the same', {
      sceneCloseId: close.id,
      error: getErrorMessage(error),
    })
  }
  if (embeddingMissing) {
    memoryNote = 'No embedding profile is set, so no memory could be written for the witnesses.'
  } else if (record.some(i => i.witnessCharacterIds.length > 0)) {
    try {
      await enqueueMemoryExtraction({
        chatId,
        turnOpenerMessageId: null,
        extractionAnchorMessageId: null,
        connectionProfileId: pickExtractionConnectionProfileId(view.chat) ?? '',
        pass: 'scene-close',
        sceneCloseId: close.id,
      })
      memoriesQueued = true
    } catch (error) {
      memoryNote = "The witnesses' memories could not be put in the queue, so none was written."
      moduleLogger.error('Could not queue memory extraction at a close', {
        chatId,
        sceneCloseId: close.id,
        error: getErrorMessage(error),
      })
    }
  }

  const sweepsUntold = !(await tryMoveSweepCursorsPast(view, close))
  await postLibrarianSceneCloseAnnouncement({
    chatId,
    title: close.title,
    dismissed: false,
    destinations,
    witnessItemCount: record.filter(i => i.witnessCharacterIds.length > 0).length,
  })
  publishRealtime('histories')
  publishRealtime('chats', chatId)
  moduleLogger.info('Scene closed', {
    chatId,
    sceneCloseId: close.id,
    seq: close.seq,
    items: record.length,
    entries: entries.length,
    failed: failed.length,
    standingAccepted,
    standingFailed: standingFailed.length,
    sweepsUntold,
    memoriesQueued,
  })
  return { close, entries, failed, sweepsUntold, standingAccepted, standingConflicts, standingFailed, memoriesQueued, memoryNote }
}

/** File a stored close to the histories that did not take their entry, and move any sweep cursors still behind it. */
export function refileClose(chatId: string, sceneCloseId: string): Promise<RefileCloseResult> {
  return oneFilingAtATime(sceneCloseId, async () => {
    const view = await loadChatLedgerView(chatId)
    const close = view.closes.find(c => c.id === sceneCloseId)
    if (!close) {
      throw new SceneCloseError("That close is no longer in this chat's ledger, so there is nothing to file from it.", 404)
    }
    const { entries, failed } = await fileCloseEntries(view, close)
    const sweepsUntold = !(await tryMoveSweepCursorsPast(view, close))
    if (entries.length > 0) {
      publishRealtime('histories')
      publishRealtime('chats', chatId)
    }
    moduleLogger.info('Scene close refiled', {
      chatId,
      sceneCloseId,
      entries: entries.length,
      failed: failed.length,
      sweepsUntold,
    })
    return { entries, failed, sweepsUntold }
  })
}

/**
 * Remove the chat's latest close. Only the latest, which keeps stretches
 * contiguous. Refused (409) while the close's memory job is queued or running
 * (#678): the job admits as it goes, moves the episode cursor once it has
 * admitted (#1123) and commits its episode retirement at its end, so removing
 * in between would strand memories naming a close that no longer exists.
 * Retires the memories the close wrote. Filed documents are left alone, and the
 * sweep cursors are not moved back.
 *
 * The removed stretch gets its automatic episodes again (#677), one of two
 * ways:
 *  - the `episode-fold` cursor is at or before the close's last message: it
 *    moves back to the previous close's last message (or is cleared), and the
 *    daily catch-up reads the stretch again. The one place it moves backwards.
 *  - the cursor has read past the close: it stays, and a one-off ranged
 *    `episode-fold` job reads only the stretch, for the holders whose
 *    automatic episodes there the close had retired, so later stretches are
 *    not read twice.
 */
export async function removeLatestClose(chatId: string, sceneCloseId?: string | null): Promise<ChatSceneClose> {
  const repos = getRepositories()
  const view = await loadChatLedgerView(chatId)
  const latest = view.closes[view.closes.length - 1]
  if (!latest) throw new SceneCloseError('This chat has no close to remove.', 404)
  if (sceneCloseId && latest.id !== sceneCloseId) throw new SceneCloseError('Only the latest close can be removed.', 409)
  if (await isSceneCloseJobInFlight(chatId, latest.id)) {
    moduleLogger.info('Close removal refused: its memory job is still queued or running', { chatId, sceneCloseId: latest.id })
    throw new SceneCloseError(
      'This close\'s memories are still being written. Try removing it again once that work has finished.',
      409,
    )
  }

  // These reads come before the first write, and a failed one throws: the close
  // must not go while its memories stay. What it wrote is read raw, so a memory
  // whose row does not validate goes with it. Who still keeps an episode is
  // asked of the rows that validate: a damaged one stands in for nothing.
  const memories = (await repos.memories.findStoredRowsByChatId(chatId)).filter(m => m.sceneCloseId === latest.id)
  const chatMemories = await withStrictRepositoryFailures(() => repos.memories.findByChatId(chatId))
  // The profile the removed stretch may be read again on.
  const episodeProfileId = latest.kind === 'filed'
    ? anchorProfileFor(view.chat, await repos.connections.findAllOrThrow())?.id ?? null
    : null
  if (memories.length > 0) await retireMemories(memories.map(m => m.id), { reason: 'scene-close-removed' })

  let episodeReread: 'cursor-reset' | 'ranged-job' | 'none' = 'none'
  let rangedJob: MemoryExtractionPayload | null = null
  if (latest.kind === 'filed') {
    const previous = view.closes[view.closes.length - 2] ?? null
    const prevEnd = closeEndIndex(view.messages, previous)
    const endIdx = closeEndIndex(view.messages, latest)
    const cursor = await repos.memoryExtractionCursors.findCursor(chatId, 'episode-fold')
    const cursorIdx = cursor ? view.messages.findIndex(m => m.id === cursor) : -1
    if (endIdx > prevEnd && cursorIdx > endIdx) {
      const stretchIds = new Set(view.messages.slice(prevEnd + 1, endIdx + 1).map(m => m.id))
      const beforeIds = new Set(view.messages.slice(0, prevEnd + 1).map(m => m.id))
      const skipCharacterIds = holdersKeepingEpisodes(chatMemories, stretchIds, beforeIds)
      if (episodeProfileId) {
        rangedJob = {
          chatId,
          turnOpenerMessageId: null,
          extractionAnchorMessageId: null,
          connectionProfileId: episodeProfileId,
          pass: 'episode-fold',
          episodeRange: {
            sceneCloseId: latest.id,
            afterMessageId: prevEnd >= 0 ? view.messages[prevEnd].id : null,
            throughMessageId: view.messages[endIdx].id,
            skipCharacterIds,
          },
          backfill: true,
        }
        episodeReread = 'ranged-job'
        moduleLogger.debug('Removed stretch to be read again for its automatic episodes; the episode cursor stays', {
          chatId,
          sceneCloseId: latest.id,
          cursor,
          stretchMessages: stretchIds.size,
          skipCharacterIds: skipCharacterIds.length,
        })
      } else {
        moduleLogger.warn('No connection profile; the removed stretch\'s automatic episodes are not rewritten', {
          chatId,
          sceneCloseId: latest.id,
        })
      }
    } else {
      if (prevEnd >= 0) await repos.memoryExtractionCursors.setCursor(chatId, 'episode-fold', view.messages[prevEnd].id)
      else await repos.memoryExtractionCursors.clearCursor(chatId, 'episode-fold')
      episodeReread = 'cursor-reset'
    }
  }
  await repos.chatSceneCloses.delete(latest.id)
  // Queued only once the row is gone: the job skips a range a close still covers.
  if (rangedJob) await enqueueMemoryExtraction(rangedJob)
  moduleLogger.info('Latest close removed', { chatId, sceneCloseId: latest.id, memoriesRetired: memories.length, episodeReread })
  publishRealtime('histories')
  publishRealtime('chats', chatId)
  return latest
}

/** A close as the transcript divider shows it. */
export interface CloseView extends ChatSceneClose {
  /** Where items were filed. */
  filings: Array<{ historyId: string; path: string | null; kind: HistoryFiling['kind']; itemCount: number }>
  /** The latest close can be removed. */
  removable: boolean
}

/** The chat's closes, for the dividers. */
export async function listCloses(chatId: string): Promise<CloseView[]> {
  const repos = getRepositories()
  const closes = await repos.chatSceneCloses.findByChatId(chatId)
  const views: CloseView[] = []
  for (const [i, close] of closes.entries()) {
    const filings = await repos.historyFilings.findBySceneCloseId(close.id)
    views.push({
      ...close,
      filings: filings.map(f => ({ historyId: f.historyId, path: f.path ?? null, kind: f.kind, itemCount: f.itemCount })),
      removable: i === closes.length - 1,
    })
  }
  return views
}
