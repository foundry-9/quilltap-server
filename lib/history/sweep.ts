/**
 * The history sweep: read what is new in a history's source chats, ask a
 * model what in it is significant by the history's rubric, and file the
 * answer as one dated entry.
 *
 * Runs in the job child (`HISTORY_SWEEP`). One model call per slice of one
 * chat's unread lines, as the whole room heard them (whispers never read). A
 * job reads a bounded number of slices and continues itself. When every chat
 * in the run has been drafted, the job writes one entry for the run (split
 * by chat when it would be too long for recall to send whole), or none when
 * there are no items; then it moves each chat's cursor past what was read,
 * sets `lastSweptAt`, writes the filing rows, posts the Librarian's line in
 * each chat it drew from, and proposes standing facts for any world changes.
 *
 * A store that cannot take a write fails the job with the reason, and so does
 * a rubric or standing-facts file that is there and cannot be read: nothing is
 * drafted without it, and no cursor moves. A slice whose draft failed stops that chat for this run: the
 * cursor stays before it.
 *
 * @module history/sweep
 */

import { randomUUID } from 'node:crypto'
import { getRepositories } from '@/lib/repositories/factory'
import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution'
import { loadChatMessageEvents } from '@/lib/services/chat-message/turn-transcript'
import { loadSpeakerNames, type SpeakerNames } from '@/lib/chat/speaker-names'
import {
  isFoldEligibleMessage,
  sliceFoldWindow,
  stretchHeardByRoom,
  stretchWindow,
} from '@/lib/memory/extraction/window'
import { memoryClockFor, memoryDateStamp } from '@/lib/memory/time/clock'
import { postLibrarianHistoryFilingAnnouncement } from '@/lib/services/librarian-notifications/writer'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'
import type { ChatMetadata, MessageEvent } from '@/lib/schemas/types'
import type { History, HistoryFiling, HistoryFilingSource } from '@/lib/schemas/history.types'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { buildHistoryDraftMessages, isEmptyDraftAnswer, parseHistoryDraft, type HistoryDraftItem } from './draft'
import { HISTORY_RUBRIC_PATH, renderEntryDocuments, type EntryChatPart } from './entry'
import { chatMayHaveUnread, isChatTooRecent, resolveHistorySourceChats, unreadMessages } from './sources'
import { historyStoreRefusal, readHistoryDocument, resolveHistoryStore, createEntryDocument } from './store'
import { readStandingFacts, splitFrontmatter, planStandingProposal } from './standing'
import { resolveHistoryRoute } from './route'
import { stillThere } from '@/lib/database/repository-errors'

const moduleLogger = logger.child({ module: 'history.sweep' })

/** Eligible lines per drafting call. */
export const HISTORY_SWEEP_SLICE_MESSAGES = 60

/** A slice that got no answer is split in two until it is this small. */
export const HISTORY_SWEEP_MIN_SLICE_MESSAGES = 15

/** Slices one job drafts before it continues itself. */
export const HISTORY_SWEEP_MAX_SLICES_PER_JOB = 6

/** How many recent leads the drafter is shown, so it does not repeat them. */
const RECENT_LEADS_SHOWN = 30

/** What one sweep job did. */
export interface HistorySweepResult {
  historyId: string
  chatsRead: number
  slicesDrafted: number
  itemCount: number
  entryPaths: string[]
  /** More unread lines remain: the job should continue itself. */
  more: boolean
  skippedReason?: string
}

/** One chat's drafted part of a run. */
interface ChatRunPart {
  chat: ChatMetadata
  items: Array<HistoryDraftItem & { firstMessageId: string; lastMessageId: string }>
  firstMessage: MessageEvent | null
  lastMessage: MessageEvent | null
  /** Where the cursor moves: the last message covered (read or passed over). */
  cursorTo: MessageEvent | null
}

/**
 * The histories the daily tick should sweep: enabled, not General, with at
 * least one source chat that may hold unread lines and is past the quiet wait.
 */
export async function findHistoriesDueForSweep(nowMs: number = Date.now()): Promise<History[]> {
  const repos = getRepositories()
  const histories = await repos.histories.findSweepEnabled()
  if (histories.length === 0) return []
  const chats = await repos.chats.findAll()
  const due: History[] = []
  for (const history of histories) {
    try {
      const sources = await resolveHistorySourceChats(history, chats)
      const cursors = await repos.historySweepCursors.findByHistoryId(history.id)
      if (sources.some(c => !isChatTooRecent(c, nowMs) && chatMayHaveUnread(c, history, cursors.get(c.id)))) {
        due.push(history)
      }
    } catch (error) {
      moduleLogger.warn('Could not judge whether a history is due; skipping it this run', {
        historyId: history.id,
        error: getErrorMessage(error),
      })
    }
  }
  moduleLogger.debug('Histories due for a sweep', { enabled: histories.length, due: due.length })
  return due
}

/** Read the rubric's body (frontmatter dropped); empty when there is none. A failed read throws. */
async function readRubric(mountPointId: string): Promise<string> {
  const doc = await readHistoryDocument(mountPointId, HISTORY_RUBRIC_PATH)
  return doc ? splitFrontmatter(doc.content).body : ''
}

/** Run one sweep job for a history. Throws when the store cannot take a write, or its rubric or standing facts cannot be read. */
export async function runHistorySweep(input: {
  historyId: string
  ignoreWait?: boolean
  nowMs?: number
}): Promise<HistorySweepResult> {
  const nowMs = input.nowMs ?? Date.now()
  const repos = getRepositories()
  const empty = (skippedReason: string): HistorySweepResult => ({
    historyId: input.historyId,
    chatsRead: 0,
    slicesDrafted: 0,
    itemCount: 0,
    entryPaths: [],
    more: false,
    skippedReason,
  })

  const history = await repos.histories.findById(input.historyId)
  if (!history) return empty('no-history')
  if (history.ownerKind === 'general') return empty('general-is-never-swept')

  const store = await resolveHistoryStore(history)
  if (!store) throw new Error('The history has no store to file to.')
  const refusal = await historyStoreRefusal(store.mountPointId)
  if (refusal) throw new Error(`The history's store cannot take a write: ${refusal}`)

  const [rubric, standing, filings, cursors, allChats] = await Promise.all([
    readRubric(store.mountPointId),
    readStandingFacts(store.mountPointId),
    repos.historyFilings.findByHistoryId(history.id),
    repos.historySweepCursors.findByHistoryId(history.id),
    repos.chats.findAll(),
  ])
  const recentLeads = filings
    .filter(f => f.kind === 'entry')
    .flatMap(f => f.leads)
    .slice(0, RECENT_LEADS_SHOWN)
  const standingBody = standing.content ? splitFrontmatter(standing.content).body : ''
  const sources = await resolveHistorySourceChats(history, allChats)

  let slicesLeft = HISTORY_SWEEP_MAX_SLICES_PER_JOB
  let more = false
  let chatsRead = 0
  let slicesDrafted = 0
  const parts: ChatRunPart[] = []
  const worldChanges: string[] = []

  for (const chat of sources) {
    if (!input.ignoreWait && isChatTooRecent(chat, nowMs)) continue
    const cursor = cursors.get(chat.id)
    if (!chatMayHaveUnread(chat, history, cursor) && !input.ignoreWait) continue
    if (slicesLeft <= 0) {
      more = true
      break
    }

    let all: MessageEvent[]
    try {
      all = await loadChatMessageEvents(chat.id)
    } catch (error) {
      moduleLogger.warn('Could not read a source chat; leaving it for the next run', {
        historyId: history.id,
        chatId: chat.id,
        error: getErrorMessage(error),
      })
      continue
    }
    const unread = unreadMessages(all, history, cursor)
    if (unread.length === 0) continue
    chatsRead++

    const eligible = unread.filter(isFoldEligibleMessage)
    const part: ChatRunPart = { chat, items: [], firstMessage: null, lastMessage: null, cursorTo: null }
    if (eligible.length === 0) {
      // Nothing spoken: pass the cursor over what was there.
      part.cursorTo = unread[unread.length - 1]
      parts.push(part)
      continue
    }

    const byId = new Map(all.map(m => [m.id, m]))
    let speakerNames: SpeakerNames
    try {
      speakerNames = await loadSpeakerNames(chat)
    } catch (error) {
      moduleLogger.warn('Could not read who spoke in a source chat; leaving it for the next run', {
        historyId: history.id,
        chatId: chat.id,
        error: getErrorMessage(error),
      })
      continue
    }
    const clock = await memoryClockFor(chat, nowMs)
    const route = await resolveHistoryRoute(chat)
    if (!route) {
      moduleLogger.warn('No profile to draft with; leaving the chat for the next run', { historyId: history.id, chatId: chat.id })
      continue
    }

    const slices = sliceFoldWindow(eligible, HISTORY_SWEEP_SLICE_MESSAGES, unread[unread.length - 1].id)
    for (let i = 0; i < slices.length; i++) {
      if (slicesLeft <= 0) {
        more = true
        break
      }
      const slice = slices[i]
      const room = stretchHeardByRoom(stretchWindow(slice.messages, speakerNames, slice.coverThroughMessageId, nowMs))
      const coverTo = slice.coverThroughMessageId ? byId.get(slice.coverThroughMessageId) ?? null : null
      if (room.messages.length === 0) {
        // Every line was a whisper: nothing the room heard.
        part.cursorTo = coverTo
        continue
      }
      slicesLeft--
      slicesDrafted++
      const messages = buildHistoryDraftMessages({
        rubric,
        standingFacts: standingBody,
        recentLeads: [...recentLeads, ...parts.flatMap(p => p.items.map(it => it.lead)), ...part.items.map(it => it.lead)],
        chatTitle: chat.title || 'Untitled conversation',
        stretch: room.rendered,
        clock: { nowIso: room.nowIso, timelineMode: clock.timelineMode ?? 'realtime', timeZone: clock.timeZone },
      })
      const result = await executeCheapLLMTask(
        route.selection,
        messages,
        SINGLE_USER_ID,
        raw => parseHistoryDraft(raw),
        'history-sweep-draft',
        chat.id,
        undefined,
        route.uncensoredFallback ?? undefined,
        route.maxTokens,
      )
      if (!result.success && isEmptyDraftAnswer(result.error) && slice.messages.length >= HISTORY_SWEEP_MIN_SLICE_MESSAGES * 2) {
        // A reasoning model thought itself out of room: try the same lines in two halves.
        const half = Math.ceil(slice.messages.length / 2)
        const head = slice.messages.slice(0, half)
        const tail = slice.messages.slice(half)
        slices.splice(i, 1,
          { messages: head, coverThroughMessageId: head[head.length - 1].id },
          { messages: tail, coverThroughMessageId: slice.coverThroughMessageId },
        )
        moduleLogger.info('A sweep slice got no answer; drafting it in halves', {
          historyId: history.id,
          chatId: chat.id,
          slice: i,
          lines: slice.messages.length,
        })
        slicesLeft++
        slicesDrafted--
        i--
        continue
      }
      if (!result.success || !result.result) {
        moduleLogger.warn('A sweep draft failed; the chat stops here for this run', {
          historyId: history.id,
          chatId: chat.id,
          slice: i,
          error: result.error,
        })
        break
      }
      const first = room.messages[0]
      const last = room.messages[room.messages.length - 1]
      if (!part.firstMessage) part.firstMessage = first
      part.lastMessage = last
      part.cursorTo = coverTo ?? last
      for (const item of result.result) {
        part.items.push({ ...item, firstMessageId: first.id, lastMessageId: last.id })
        if (item.worldChange) worldChanges.push(item.worldChange)
      }
      moduleLogger.debug('Sweep slice drafted', {
        historyId: history.id,
        chatId: chat.id,
        slice: i,
        lines: room.messages.length,
        items: result.result.length,
      })
    }
    if (part.cursorTo) parts.push(part)
    if (more) break
  }

  // ── Compute everything the run will write, then write it ──────────────────
  const filedAt = new Date(nowMs).toISOString()
  const timeZone = (await memoryClockFor(null, nowMs)).timeZone
  const dayOf = (m: MessageEvent | null) => memoryDateStamp(m?.createdAt ?? filedAt, { timeZone }) ?? filedAt.slice(0, 10)
  const entryParts: EntryChatPart[] = parts
    .filter(p => p.items.length > 0)
    .map(p => ({
      chatId: p.chat.id,
      chatTitle: p.chat.title || 'Untitled conversation',
      fromDay: dayOf(p.firstMessage),
      toDay: dayOf(p.lastMessage),
      items: p.items.map(it => ({ lead: it.lead, text: it.text, timePhrase: it.timePhrase })),
    }))
  const docs = renderEntryDocuments({ parts: entryParts, origin: 'sweep', filedAt })
  const runId = randomUUID()

  const entryPaths: string[] = []
  const filingRows: Array<Omit<HistoryFiling, 'id' | 'createdAt' | 'updatedAt'>> = []
  for (const doc of docs) {
    const path = await createEntryDocument(store.mountPointId, doc.day, doc.content)
    entryPaths.push(path)
    const sources: HistoryFilingSource[] = doc.parts.map(dp => {
      const runPart = parts.find(p => p.chat.id === dp.chatId)
      const inDoc = new Set(dp.items.map(i => i.lead))
      const items = runPart?.items.filter(i => inDoc.has(i.lead)) ?? []
      return {
        chatId: dp.chatId,
        chatTitle: dp.chatTitle,
        firstMessageId: items[0]?.firstMessageId ?? runPart?.firstMessage?.id ?? '',
        lastMessageId: items[items.length - 1]?.lastMessageId ?? runPart?.lastMessage?.id ?? '',
        itemCount: dp.items.length,
      }
    })
    filingRows.push({
      historyId: history.id,
      kind: 'entry',
      origin: 'sweep',
      sceneCloseId: null,
      mountPointId: store.mountPointId,
      path,
      runId,
      leads: doc.leads,
      sources,
      itemCount: doc.itemCount,
      facts: [],
      proposedText: null,
      baseMtime: null,
      status: 'unreviewed',
      filedAt,
      settledAt: null,
    })
  }

  for (const row of filingRows) await repos.historyFilings.create(row)
  for (const part of parts) {
    if (!part.cursorTo) continue
    await repos.historySweepCursors.setCursor(
      history.id,
      part.chat.id,
      part.cursorTo.id,
      part.cursorTo.createdAt ?? filedAt,
    )
  }
  await repos.histories.markSwept(history.id, filedAt)

  // The Librarian's line in each chat the entry drew from: counts, no text.
  for (const part of parts) {
    if (part.items.length === 0) continue
    await postLibrarianHistoryFilingAnnouncement({
      chatId: part.chat.id,
      historyName: store.ownerName,
      itemCount: part.items.length,
    })
  }

  // World changes wait for the operator as a standing-facts proposal.
  if (worldChanges.length > 0) {
    try {
      const plan = await planStandingProposal({
        history,
        mountPointId: store.mountPointId,
        ownerName: store.ownerName,
        newFacts: worldChanges,
        chat: parts.find(p => p.items.some(i => i.worldChange))?.chat ?? null,
        origin: 'sweep',
        filedAt,
      })
      if (plan?.kind === 'create') await repos.historyFilings.create(plan.row)
      if (plan?.kind === 'update') stillThere(await repos.historyFilings.update(plan.id, plan.patch), 'The proposal')
    } catch (error) {
      moduleLogger.warn('Could not propose standing facts; the facts stay in the entry', {
        historyId: history.id,
        error: getErrorMessage(error),
      })
    }
  }

  const itemCount = entryParts.reduce((n, p) => n + p.items.length, 0)
  moduleLogger.info('History sweep finished', {
    historyId: history.id,
    chatsRead,
    slicesDrafted,
    itemCount,
    entries: entryPaths.length,
    worldChanges: worldChanges.length,
    more,
  })
  return { historyId: history.id, chatsRead, slicesDrafted, itemCount, entryPaths, more }
}
