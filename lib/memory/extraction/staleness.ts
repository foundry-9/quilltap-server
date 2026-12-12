/**
 * The save-time staleness review: after a pass admits its candidates, ask the
 * cheap LLM whether any new memory describes a state of affairs one of its
 * neighbours shows has ended — or ends one a neighbour still describes — and
 * retire the stale side.
 *
 * Why: consolidation retires the older side of a contradiction, but only
 * among rows past `matureAfterDays` (7 days by default). A fresh mistake — a
 * character confabulating "Tobias doesn't know yet" days after telling him —
 * sat hot for a week in exactly the rows the chat-start recap reads, and the
 * character re-announced the news every chat. The review closes that window.
 *
 * What it reads: each row the pass inserted (importance at least
 * {@link STALENESS_MIN_IMPORTANCE}), with the neighbours admission already
 * found for it — no second search — at cosine {@link STALENESS_MIN_COSINE} or
 * more. A row with no such neighbour is not reviewed, so most passes make no
 * call. One call per holder per pass, at most {@link STALENESS_MAX_NEW_PER_CALL}
 * new rows to a call, through the context's gate.
 *
 * What it writes: nothing itself. Its judgements go to
 * `supersedeStaleMemories` (`admission/staleness-writes.ts`), which re-checks
 * each row in the parent and moves the stale one cold under its superseder.
 * Only a pairing the model was shown is accepted: a NEW row with one of its
 * own neighbours, either way round.
 *
 * Skipped in a dry run and a backfill (a history rebuild re-extracts the whole
 * chat; reviewing every row of it is a cost nobody asked for). Never throws: a
 * failed review costs the review, never the pass.
 *
 * @module memory/extraction/staleness
 */

import { truncateText } from '@/lib/utils/truncate-text'
import { z } from 'zod'
import type { LLMMessage } from '@/lib/llm/base'
import type { Memory } from '@/lib/schemas/types'
import { parseLLMJsonObject } from '@/lib/llm/llm-json'
import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
import { executeCheapLLMTask } from '../cheap-llm-tasks/core-execution'
import { admissionInserted, supersedeStaleMemories, type StaleMove } from '../admission'
import { memoryEventStamp } from '../time'
import type { ExtractionContext } from './context'
import type { AdmittedCandidate, PassResult } from './run'
import { getErrorMessage } from '@/lib/error-utils'

const log = logger.child({ module: 'memory:extraction:staleness' })

/** The cheap-LLM task type (logged as MEMORY_EXTRACTION). */
export const STALENESS_TASK_TYPE = 'memory-staleness-review'
/** Lowest admission cosine at which a neighbour is shown to the review. */
export const STALENESS_MIN_COSINE = 0.6
/** Lowest importance of a new row worth a review. */
export const STALENESS_MIN_IMPORTANCE = 0.5
/** Most new rows in one review call. */
export const STALENESS_MAX_NEW_PER_CALL = 6
/** Most neighbours shown per new row. */
export const STALENESS_MAX_NEIGHBOURS = 5
/** Characters of a note's detail shown to the model. */
const DETAIL_CHARS = 300

/** One new row and the neighbours admission found for it. */
export interface StalenessItem {
  memory: Memory
  holderName: string
  neighbourIds: string[]
}

/** A row as the prompt shows it, under its handle (`n1`, `m1`, …). */
interface HandledNote {
  handle: string
  memory: Memory
}

/** The handles of one call and which pairings it may answer with. */
export interface StalenessCall {
  holderId: string
  holderName: string
  notes: Map<string, Memory>
  /** `n` handle → the `m` handles listed with it. */
  pairs: Map<string, string[]>
  userMessage: string
}

/**
 * The rows a pass inserted that are worth a review, each with its close
 * neighbours (ids only; the rows are read when the calls are built).
 */
export function collectStalenessItems(admitted: readonly AdmittedCandidate[]): StalenessItem[] {
  const items: StalenessItem[] = []
  for (const a of admitted) {
    const memory = a.outcome.memory
    if (!memory || !admissionInserted(a.outcome)) continue
    if ((memory.importance ?? 0) < STALENESS_MIN_IMPORTANCE) continue
    const neighbourIds = [...a.outcome.trace.assessments]
      .filter((n) => n.cosine >= STALENESS_MIN_COSINE && n.id !== memory.id)
      .sort((x, y) => y.cosine - x.cosine)
      .slice(0, STALENESS_MAX_NEIGHBOURS)
      .map((n) => n.id)
    if (neighbourIds.length === 0) continue
    items.push({ memory, holderName: a.holderName, neighbourIds })
  }
  return items
}

function noteLine(note: HandledNote, timeZone: string): string {
  const when = memoryEventStamp(note.memory, { timeZone, withTime: true }) ?? 'undated'
  const summary = note.memory.summary?.trim() || ''
  const detail = (note.memory.content ?? '').trim().replace(/\s+/g, ' ')
  const clipped = truncateText(detail, DETAIL_CHARS, { trimEnd: true })
  return `${note.handle} | ${when} | ${summary}${clipped && clipped !== summary ? ` — ${clipped}` : ''}`
}

/**
 * Build one holder's calls: new rows `n1…`, their neighbours `m1…` (each
 * neighbour listed once, however many new rows share it). Neighbours that are
 * gone or cold are left out, and a new row left with none is dropped. Pure
 * apart from the rows it is handed.
 */
export function buildStalenessCalls(
  items: readonly StalenessItem[],
  rows: ReadonlyMap<string, Memory>,
  timeZone: string,
): StalenessCall[] {
  const byHolder = new Map<string, StalenessItem[]>()
  for (const item of items) {
    const list = byHolder.get(item.memory.characterId) ?? []
    list.push(item)
    byHolder.set(item.memory.characterId, list)
  }

  const calls: StalenessCall[] = []
  for (const [holderId, holderItems] of byHolder) {
    for (let start = 0; start < holderItems.length; start += STALENESS_MAX_NEW_PER_CALL) {
      const chunk = holderItems.slice(start, start + STALENESS_MAX_NEW_PER_CALL)
      const newIds = new Set(chunk.map((i) => i.memory.id))
      const notes = new Map<string, Memory>()
      const pairs = new Map<string, string[]>()
      const neighbourHandle = new Map<string, string>()
      const newLines: string[] = []
      const earlierLines: string[] = []

      chunk.forEach((item) => {
        const listed: string[] = []
        for (const id of item.neighbourIds) {
          const row = rows.get(id)
          if (!row || row.characterId !== holderId || (row.tier ?? 'hot') !== 'hot' || newIds.has(id)) continue
          let handle = neighbourHandle.get(id)
          if (!handle) {
            handle = `m${neighbourHandle.size + 1}`
            neighbourHandle.set(id, handle)
            notes.set(handle, row)
            earlierLines.push(noteLine({ handle, memory: row }, timeZone))
          }
          listed.push(handle)
        }
        if (listed.length === 0) return
        const handle = `n${pairs.size + 1}`
        notes.set(handle, item.memory)
        pairs.set(handle, listed)
        newLines.push(`${noteLine({ handle, memory: item.memory }, timeZone)}\n   related: ${listed.join(', ')}`)
      })
      if (pairs.size === 0) continue

      const holderName = chunk[0].holderName
      const userMessage = [
        `HOLDER: ${holderName}`,
        '',
        'NEW NOTES (just written)',
        ...newLines,
        '',
        'RELATED NOTES (already in the book)',
        ...earlierLines,
      ].join('\n')
      calls.push({ holderId, holderName, notes, pairs, userMessage })
    }
  }
  return calls
}

/** The stable system body (everything that varies is in the user message). */
export const STALENESS_SYSTEM_PROMPT = `You keep a character's memory book honest. The book is the HOLDER's private record of what they know.

Some NEW notes were just written. Each lists the RELATED notes already in the book that sit closest to it. Each note is given as
  handle | when it happened | summary — detail

Your one question: does any note describe how things stand — a secret not yet told, someone not yet knowing, a plan not yet carried out, a question still open, something still missing or still undecided — when another note shows that has since changed? Such a note is OUT OF DATE.

The rules:
- People do not un-learn news. If any note says someone was told something, or found it out, a note saying they do not know it is out of date — even when it is dated later.
- Otherwise the later note wins: a plan, then its doing; a question, then its answer; a search, then the finding.
- Events stay true. A note that something happened is never out of date because something else happened afterwards.
- Different feelings, opinions or preferences are not out of date. Leave them.
- Two notes that disagree on a fact (a date, a number, a name) with no change between them: leave them.
- A note about one person or one thing does not overtake a note about another.
- When unsure, leave it. Marking a true note out of date makes the character forget it.

Pair a NEW note only with a note listed as related to it, either way round: the new note may overtake a related one, or a related one may overtake the new note.

Answer with JSON only:
{"outOfDate": [{"note": "m2", "overtakenBy": "n1", "why": "a few words"}]}
Return {"outOfDate": []} when nothing is out of date.`

const StalenessAnswerSchema = z.object({
  outOfDate: z
    .array(
      z.object({
        note: z.string(),
        overtakenBy: z.string(),
        why: z.string().optional(),
      }),
    )
    .default([]),
})

/**
 * Read an answer into moves, keeping only pairings the call offered (a NEW
 * note with one of its own related notes, either way round). Never throws: an
 * unreadable answer is no moves.
 */
export function parseStalenessAnswer(raw: string, call: Pick<StalenessCall, 'notes' | 'pairs'>): StaleMove[] {
  if (!raw.trim()) return []
  let parsed: z.infer<typeof StalenessAnswerSchema>
  try {
    const result = StalenessAnswerSchema.safeParse(parseLLMJsonObject<unknown>(raw))
    if (!result.success) return []
    parsed = result.data
  } catch {
    return []
  }
  const offered = (a: string, b: string): boolean =>
    (call.pairs.get(a)?.includes(b) ?? false) || (call.pairs.get(b)?.includes(a) ?? false)
  const moves: StaleMove[] = []
  const seen = new Set<string>()
  for (const entry of parsed.outOfDate) {
    const note = entry.note.trim()
    const by = entry.overtakenBy.trim()
    if (note === by || !offered(note, by)) continue
    const stale = call.notes.get(note)
    const superseder = call.notes.get(by)
    if (!stale || !superseder || seen.has(stale.id)) continue
    seen.add(stale.id)
    moves.push({ staleId: stale.id, supersededById: superseder.id, ...(entry.why ? { why: entry.why } : {}) })
  }
  return moves
}

/**
 * Review the rows a pass inserted and retire what they show is out of date.
 * Adds its usage and debug lines to `result`. Never throws.
 */
export async function reviewStaleness(ctx: ExtractionContext, result: PassResult): Promise<void> {
  if (ctx.dryRun || ctx.backfill) return
  try {
    const items = collectStalenessItems(result.admitted)
    if (items.length === 0) return

    const ids = Array.from(new Set(items.flatMap((i) => i.neighbourIds)))
    const rows = new Map((await getRepositories().memories.findByIds(ids)).map((m) => [m.id, m]))
    const calls = buildStalenessCalls(items, rows, ctx.clock.timeZone)
    if (calls.length === 0) return

    for (const call of calls) {
      const messages: LLMMessage[] = [
        { role: 'system', content: STALENESS_SYSTEM_PROMPT },
        { role: 'user', content: call.userMessage },
      ]
      const answer = await ctx.modelCalls.run(() =>
        executeCheapLLMTask(
          ctx.route.cheapLLM,
          messages,
          ctx.userId,
          (raw: string) => parseStalenessAnswer(raw, call),
          STALENESS_TASK_TYPE,
          ctx.chat.id,
          undefined,
          ctx.route.uncensoredFallback ?? undefined,
          undefined,
          call.holderId,
        ),
      )
      if (answer.usage) {
        result.usage.promptTokens += answer.usage.promptTokens
        result.usage.completionTokens += answer.usage.completionTokens
        result.usage.totalTokens += answer.usage.totalTokens
      }
      if (!answer.success) {
        result.debugLogs.push(`[Memory] Staleness review for ${call.holderName} failed: ${answer.error}`)
        log.debug('Staleness review call failed', { chatId: ctx.chat.id, holderId: call.holderId, error: answer.error })
        continue
      }
      const moves = answer.result ?? []
      if (moves.length === 0) {
        log.debug('Staleness review found nothing out of date', { chatId: ctx.chat.id, holderId: call.holderId, newRows: call.pairs.size })
        continue
      }
      const applied = await supersedeStaleMemories({ characterId: call.holderId, moves })
      const summaryOf = (id: string) => [...call.notes.values()].find((m) => m.id === id)?.summary ?? id
      for (const id of applied.superseded) {
        result.debugLogs.push(`[Memory] Staleness review for ${call.holderName}: retired "${summaryOf(id)}" as out of date`)
      }
      log.info('Staleness review retired out-of-date memories', {
        chatId: ctx.chat.id,
        holderId: call.holderId,
        proposed: moves.length,
        superseded: applied.superseded.length,
        skipped: applied.skipped,
      })
    }
  } catch (error) {
    const message = getErrorMessage(error)
    result.debugLogs.push(`[Memory] Staleness review failed: ${message}`)
    log.warn('Staleness review failed; the pass stands', { chatId: ctx.chat.id, error: message })
  }
}
