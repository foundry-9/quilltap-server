/**
 * The pass runner (memory refactor §3.7): one way a pass's model output
 * becomes memories.
 *
 * A pass ({@link ExtractionPass}) says which cheap-LLM calls it makes over a
 * window and how to read each answer. {@link runPass} does the rest, the same
 * for every pass: rate limit, call, parse (the pass's cap), floor, candidate,
 * event time, admission. In a dry run admission decides and writes nothing, so
 * the candidate list and the decisions are exactly what live extraction would
 * produce from the same model output (invariant 10).
 *
 * A pass runs in two phases. Its model calls go out together, through the
 * context's gate (`ctx.modelCalls`, capped by `chatParallelCalls`), since no
 * call reads another's answer. Everything that decides or writes — the rate
 * limit, the floors, admission, `afterBatch` — then happens one call at a time
 * in the pass's own order. Last comes the staleness review of the rows the
 * pass inserted (`staleness.ts`). So given the same model output the memories
 * are the same at any gate width. A call whose holders reach the hourly cap
 * after it was made is not used.
 *
 * Between the phases every call's outcome is waited for ({@link settlePasses}).
 * A window is read whole or not at all (#1113): progress is recorded per
 * window, so when a call is lost to a timeout the next run asks every call
 * again, and memories admitted now would be formed a second time in other
 * words. A lost call is made once more, when others answered; if it is lost
 * again nothing is admitted and the window stays unread. A dry run writes
 * nothing that could be formed twice, so it keeps what the others answered.
 *
 * An answer that is not whole (it broke off, has another shape, or is empty;
 * `parse.ts`) is a lost call too: what it left out is not known, so its window
 * has not been read. It is not made once more here, as the same request would
 * most likely end the same way: a turn's job asks again, and a fold asks over
 * less at a time (`fold.ts`). Where nothing will read the window again, the
 * items the answer finished are kept.
 *
 * A memory is admitted only with its vector, so an embedding outage loses work
 * just as a lost call does. Every candidate of the window is therefore embedded
 * before the first is admitted ({@link admitOrWithhold}), and when one fails for
 * a passing reason (`embeddingFailureKind`) nothing is admitted and the window
 * stays unread. A failure that would come again costs its candidate alone.
 *
 * @module memory/extraction/run
 */

import type { LLMMessage } from '@/lib/llm/base'
import { logger } from '@/lib/logger'
import { executeCheapLLMTask } from '../cheap-llm-tasks/core-execution'
import type { AnswerNotes, CheapLLMTaskResult, MemoryDraft } from '../cheap-llm-tasks/types'
import {
  admissionInserted,
  admitPreparedCandidate,
  describeAdmission,
  prepareCandidate,
  type AdmissionOutcome,
  type CandidatePreparation,
} from '../admission'
import { anchorTimeMsFrom, candidateFromDraft, type CandidatePass, type MemoryCandidate } from '../candidate'
import { resolveEpisodicAnchors } from '../time/anchors'
import { applyImportanceFloor, type RateLimitDecision } from './rate-limit'
import type { CastMember, ExtractionContext } from './context'
import { firstValidIso, type TranscriptWindow } from './window'
import { reviewStaleness } from './staleness'
import { getErrorMessage } from '@/lib/error-utils'

export type ExtractionPassName = 'self-turn' | 'other-turn' | 'other-fold' | 'episode-fold'

/**
 * One parsed group of drafts and who they become memories for. A SELF draft is
 * the holder's about themselves (`aboutId` null); an OTHER draft the
 * observer's about one subject; an episode is written for every holder.
 */
export interface DraftBatch {
  holders: CastMember[]
  /** Null: about the holder. */
  about: CastMember | null
  drafts: MemoryDraft[]
  /** Pass floor before the rate limit's (the hybrid mode's per-turn OTHER floor). */
  floor?: { value: number; reason: string } | null
  /** The message the memory cites, and its time (the row's `createdAt`). */
  source: { messageId: string | null; createdAt: string | null }
  /** What a `when` phrase resolves against, and what `occurredAt` falls back to. */
  anchors: { referenceIso: string | null; fallbackIso: string | null }
}

/** One answer as a pass reads it. */
export interface ParsedAnswer {
  batches: DraftBatch[]
  /** False when the answer broke off, had another shape or was empty: the batches hold only the items it finished. */
  whole: boolean
}

/** One cheap-LLM call a pass makes. */
export interface PassCall {
  /** For logs and debug lines (`SELF memory for Amy`). */
  label: string
  /** The characters the call's memories are for; a skip for every one of them skips the call. */
  holders: CastMember[]
  messages: LLMMessage[]
  /** Attribution for the LLM log. */
  logCharacterId?: string
  /** Read the answer into draft batches (the pass's cap applied). */
  parse(raw: string, notes?: AnswerNotes): ParsedAnswer
}

export interface ExtractionPass {
  name: ExtractionPassName
  /** The candidate provenance (`carina` for an answer run on `self-turn`). */
  candidatePass: CandidatePass
  /** The cheap-LLM task type logged with every call. */
  taskType: string
  /**
   * Which capped calls defer a `deferOnRateLimit` run. Unset: any one of them,
   * so no call's memories are skipped for good. `'every-call'`: only when no
   * call has a holder below the cap — for a pass whose calls divide one
   * audience between them, where a capped holder forms nothing from the window
   * whether it shares a call or has its own.
   */
  defersWhenCapped?: 'every-call'
  /** The calls over a window (none when the window holds nothing for this pass). */
  calls(ctx: ExtractionContext, window: TranscriptWindow): Promise<PassCall[]>
  /** After a batch's candidates are admitted (the episode pass links its fragments here). */
  afterBatch?(ctx: ExtractionContext, window: TranscriptWindow, admitted: AdmittedCandidate[]): Promise<void>
}

/** One candidate a pass produced, and what admission did (or, in a dry run, would do) with it. */
export interface AdmittedCandidate {
  candidate: MemoryCandidate
  occurredAt: string | null
  narrativeTime: string | null
  holderName: string
  aboutName: string
  outcome: AdmissionOutcome
}

export interface PassResult {
  pass: ExtractionPassName
  calls: number
  /** Calls lost to a cheap-LLM timeout — work that never happened (bug 107). */
  timedOut: number
  /**
   * Calls whose answer was not whole: cut off, of another shape, or empty. What
   * it left out is not known, so the window is as unread as after a timeout.
   */
  notWhole: number
  /** Calls that failed otherwise (a refusal, a provider error). */
  failed: number
  /** Candidates that met an embedding outage: not formed, and not refused either. */
  embeddingsLost: number
  /** What the embedder last said when `embeddingsLost` is not 0. */
  embeddingError: string | null
  /**
   * Nothing was admitted, because a call was lost or a candidate met an
   * embedding outage. The window is unread: no cursor may pass it.
   */
  withheld: boolean
  admitted: AdmittedCandidate[]
  createdIds: string[]
  reinforcedIds: string[]
  usage: { promptTokens: number; completionTokens: number; totalTokens: number }
  debugLogs: string[]
  /**
   * Set when a `deferOnRateLimit` run was deferred because the holders of one
   * of its calls (or of every call, by the pass's `defersWhenCapped`) were all
   * at the hourly cap: the window was not read, and a fold
   * must not move its cursor past it.
   */
  rateDeferred: boolean
}

export interface RunPassOptions {
  /**
   * Make no call at all when any call's holders (every call's, for a pass with
   * `defersWhenCapped: 'every-call'`) are all at the rate limit's cap, and
   * report `rateDeferred` (the fold passes: a skipped call there
   * would otherwise pass for a read slice and its messages would never be
   * read again). The turn passes leave this off — a capped holder simply
   * forms nothing from that turn.
   */
  deferOnRateLimit?: boolean
  /**
   * Hold this pass's admissions until this settles. The pass's model calls
   * still go out at once (with a gate of more than one lane); only what it
   * decides and writes waits. A fold uses it to keep the episode pass's
   * memories ahead of the OTHER pass's while both passes' calls are in flight
   * together.
   */
  admitAfter?: Promise<unknown>
  /**
   * An answer that is not whole is as good as this window's will get (a fold's
   * single turn): keep the items it finished and take the window as read. A
   * call that timed out still leaves it unread.
   */
  keepWholeItems?: boolean
}

/** What became of one call that was made. */
type CallOutcome =
  | { kind: 'answered'; answer: CheapLLMTaskResult<ParsedAnswer> }
  /** The call threw (never a model failure, which is an unsuccessful answer). */
  | { kind: 'threw'; error: unknown }

/** A pass's calls and which of them go out: the first half of phase one. */
export interface PlannedPass {
  pass: ExtractionPass
  window: TranscriptWindow
  calls: PassCall[]
  /** `make[i]`: call `i` goes out. */
  make: boolean[]
  /** The call that deferred the whole pass, when `deferOnRateLimit` found one. */
  deferredBy: PassCall | null
}

/** A pass whose calls are on their way (or wait their turn) and nothing yet admitted. */
export interface CalledPass extends PlannedPass {
  /**
   * `sent[i]`: call `i`'s answer on its way, or null when the call was not
   * sent ahead — its holders were all capped, or the gate is one lane wide and
   * the calls are made in {@link settlePasses}. Never rejects.
   */
  sent: Array<Promise<CallOutcome> | null>
}

/** One draft that passed the floors, and what admission can do with it. */
interface PreparedDraft {
  candidate: MemoryCandidate
  occurredAt: string | null
  narrativeTime: string | null
  preparation: CandidatePreparation | { kind: 'threw'; error: unknown }
}

/** A settled pass whose drafts are embedded, and nothing yet admitted. */
interface PreparedPass extends SettledPass {
  /** By batch, then {@link draftKey}. Null for a draft with no usable text. */
  drafts: Map<DraftBatch, Map<string, PreparedDraft | null>>
  embedded: number
  embeddingsLost: number
  embeddingError: string | null
}

/** A pass whose every call has come to something, and nothing yet admitted. */
export interface SettledPass extends PlannedPass {
  /** `outcomes[i]`: what became of call `i`; null when it was not made, or was lost and no holder could have used it. */
  outcomes: Array<CallOutcome | null>
}

export function emptyPassResult(pass: ExtractionPassName): PassResult {
  return {
    pass,
    calls: 0,
    timedOut: 0,
    notWhole: 0,
    failed: 0,
    embeddingsLost: 0,
    embeddingError: null,
    withheld: false,
    admitted: [],
    createdIds: [],
    reinforcedIds: [],
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    debugLogs: [],
    rateDeferred: false,
  }
}

/** Fold `next` into `into` (same pass or not); returns `into`. */
export function mergePassResult(into: PassResult, next: PassResult): PassResult {
  into.calls += next.calls
  into.timedOut += next.timedOut
  into.notWhole += next.notWhole
  into.failed += next.failed
  into.embeddingsLost += next.embeddingsLost
  into.embeddingError = next.embeddingError ?? into.embeddingError
  into.withheld = into.withheld || next.withheld
  into.admitted.push(...next.admitted)
  into.createdIds.push(...next.createdIds)
  into.reinforcedIds.push(...next.reinforcedIds)
  into.usage.promptTokens += next.usage.promptTokens
  into.usage.completionTokens += next.usage.completionTokens
  into.usage.totalTokens += next.usage.totalTokens
  into.debugLogs.push(...next.debugLogs)
  into.rateDeferred = into.rateDeferred || next.rateDeferred
  return into
}

/**
 * Whether part of what a result covers was lost to a model timeout, an answer
 * that was not whole, or an embedding outage. After a fold slice that lost a
 * call or an embedding the cursor stays put and the run stops; a dry run's does
 * too, though it keeps what it has. One whose answers were only not whole is
 * read again in halves.
 */
export function lostWork(result: Pick<PassResult, 'timedOut' | 'notWhole' | 'embeddingsLost'>): boolean {
  return result.timedOut > 0 || result.notWhole > 0 || result.embeddingsLost > 0
}

/** A result whose loss is a successor job's to make good: what this one read stands. */
export function withoutLoss<T extends PassResult>(result: T): T {
  return { ...result, timedOut: 0, notWhole: 0, embeddingsLost: 0, embeddingError: null, withheld: false }
}

function describeLimit(member: CastMember, rl: RateLimitDecision): string | null {
  if (rl.mode === 'skip') {
    return `[Memory] SKIPPED extraction for ${member.name} — rate limit reached (${rl.recentCount}/${rl.cap} memories in last hour)`
  }
  if (rl.mode === 'throttle') {
    return `[Memory] THROTTLING ${member.name} — ${rl.recentCount}/${rl.cap}; floor ${rl.floor}`
  }
  return null
}

/** Whether every holder of a call is at the hourly cap, so none may use its answer. */
async function isCallCapped(call: PassCall, ctx: ExtractionContext): Promise<boolean> {
  if (call.holders.length === 0) return false
  const decisions = await Promise.all(call.holders.map(h => ctx.rateLimit.decide(h.characterId)))
  return decisions.every(d => d.mode === 'skip')
}

/** The capped call, if any, that defers a `deferOnRateLimit` pass (it reads nothing then). */
async function deferringCall(
  pass: ExtractionPass,
  calls: readonly PassCall[],
  ctx: ExtractionContext,
): Promise<PassCall | null> {
  const needsEvery = pass.defersWhenCapped === 'every-call'
  let capped: PassCall | null = null
  for (const call of calls) {
    if (await isCallCapped(call, ctx)) {
      capped ??= call
      if (!needsEvery) return capped
    } else if (needsEvery) {
      if (capped) {
        logger.debug('[Memory] Pass not deferred: another call has a holder below the hourly cap', {
          chatId: ctx.chat.id,
          pass: pass.name,
          calls: calls.length,
          cappedHolders: capped.holders.map(h => h.characterId),
        })
      }
      return null
    }
  }
  return capped
}

/** Mark a pass deferred by the rate limit: the window is left unread. */
function deferPass(result: PassResult, ctx: ExtractionContext, pass: ExtractionPass, call: PassCall): PassResult {
  result.rateDeferred = true
  result.debugLogs.push(`[Memory] ${call.label} deferred — every holder is at the hourly cap; the window is left unread`)
  logger.info('[Memory] Pass deferred by the rate limit; window left unread', {
    chatId: ctx.chat.id,
    pass: pass.name,
    call: call.label,
  })
  return result
}

/**
 * Phase one, first half: the pass's calls over the window, and which of them
 * go out. A call none of whose holders may use — every one at the hourly cap —
 * is not made.
 */
export async function planPass(
  pass: ExtractionPass,
  ctx: ExtractionContext,
  window: TranscriptWindow,
  opts: RunPassOptions = {},
): Promise<PlannedPass> {
  const calls = await pass.calls(ctx, window)
  const planned: PlannedPass = { pass, window, calls, make: [], deferredBy: null }
  if (opts.deferOnRateLimit) {
    planned.deferredBy = await deferringCall(pass, calls, ctx)
    if (planned.deferredBy) return planned
  }
  for (const call of calls) {
    planned.make.push(!(await isCallCapped(call, ctx)))
  }
  return planned
}

/** Make one call through the context's gate. Never rejects: a throw is carried as an outcome. */
function issueCall(pass: ExtractionPass, ctx: ExtractionContext, call: PassCall): Promise<CallOutcome> {
  return ctx.modelCalls
    .run(() => executeCheapLLMTask(
      ctx.route.cheapLLM,
      call.messages,
      ctx.userId,
      (raw, notes) => call.parse(raw, notes),
      pass.taskType,
      ctx.chat.id,
      undefined,
      ctx.route.uncensoredFallback ?? undefined,
      ctx.route.maxTokens,
      call.logCharacterId,
    ))
    .then(
      (answer): CallOutcome => ({ kind: 'answered', answer }),
      (error): CallOutcome => ({ kind: 'threw', error }),
    )
}

/**
 * Phase one, second half: hand the planned calls to the context's gate. The
 * calls enter the gate in the pass's order before this returns, so two passes
 * sent one after the other queue in that order. With a gate of one lane
 * nothing is sent here; {@link settlePasses} makes the calls one after another.
 */
export function sendPass(planned: PlannedPass, ctx: ExtractionContext): CalledPass {
  const ahead = ctx.modelCalls.limit > 1 && !planned.deferredBy
  const sent = planned.calls.map((call, i) => (ahead && planned.make[i] ? issueCall(planned.pass, ctx, call) : null))
  const made = sent.filter(Boolean).length
  if (made > 1) {
    logger.debug('[Memory] Pass calls sent together', {
      chatId: ctx.chat.id,
      pass: planned.pass.name,
      calls: made,
      atOnce: ctx.modelCalls.limit,
    })
  }
  return { ...planned, sent }
}

/** Whether a call came to an answer that is not a whole one: cut off, of another shape, or empty. */
function wasNotWhole(answer: CheapLLMTaskResult<ParsedAnswer>): boolean {
  return answer.success ? answer.result?.whole === false : answer.unanswered === true
}

/** Whether a call's work never happened: it timed out, it threw, or its answer was not whole. */
function wasLost(outcome: CallOutcome): boolean {
  return outcome.kind === 'threw' || (!outcome.answer.success && outcome.answer.timedOut === true) || wasNotWhole(outcome.answer)
}

/**
 * Between the phases: wait for every call of every pass (making those not sent
 * ahead, in order), so whether the window was read whole is known before
 * anything is admitted. Passes whose memories stand or fall together, a turn's
 * SELF and OTHER, are settled together.
 *
 * A call that timed out is made once more when another call answered: a call
 * that fails every time must not hold back the rest without a second chance.
 * When none answered the provider is down, and the next run is that chance.
 * An answer that was not whole is not asked for again here (see the module doc).
 *
 * `whole` is false when a call was still lost; with `keepWholeItems`, only when
 * one was lost to a timeout or a throw. {@link admitOrWithhold} takes it
 * from there: it admits none of the passes, unless nothing will read the window
 * again.
 */
export async function settlePasses(
  called: readonly CalledPass[],
  ctx: ExtractionContext,
  opts: Pick<RunPassOptions, 'keepWholeItems'> = {},
): Promise<{ passes: SettledPass[]; whole: boolean }> {
  const passes: SettledPass[] = []
  for (const { sent, ...planned } of called) {
    const outcomes: Array<CallOutcome | null> = []
    for (let i = 0; i < planned.calls.length; i++) {
      const call = planned.calls[i]
      if (sent[i]) outcomes.push(await sent[i])
      else if (planned.deferredBy || !planned.make[i] || await isCallCapped(call, ctx)) outcomes.push(null)
      else outcomes.push(await issueCall(planned.pass, ctx, call))
    }
    passes.push({ ...planned, outcomes })
  }

  const anyAnswered = passes.some(p => p.outcomes.some(o => o?.kind === 'answered' && o.answer.success))
  await Promise.all(passes.flatMap(p => p.outcomes.map(async (outcome, i) => {
    if (!outcome || !wasLost(outcome)) return
    const call = p.calls[i]
    if (await isCallCapped(call, ctx)) {
      // Nobody could have used its answer, so nothing is missing without it.
      // One that did answer keeps its place, for the tokens it cost.
      p.outcomes[i] = outcome.kind === 'answered' && outcome.answer.success
        ? { kind: 'answered', answer: { ...outcome.answer, result: { batches: [], whole: true } } }
        : null
      return
    }
    if (outcome.kind === 'threw' || !anyAnswered || wasNotWhole(outcome.answer)) return
    logger.info('[Memory] Extraction call timed out while others answered; making it once more', {
      chatId: ctx.chat.id,
      pass: p.pass.name,
      call: call.label,
    })
    p.outcomes[i] = await issueCall(p.pass, ctx, call)
  })))

  const all = passes.flatMap(p => p.outcomes).filter((o): o is CallOutcome => o !== null)
  const notWhole = all.filter(o => o.kind === 'answered' && wasNotWhole(o.answer)).length
  const lost = all.filter(wasLost).length
  logger.debug('[Memory] Every call of the window has settled', {
    chatId: ctx.chat.id,
    passes: passes.map(p => p.pass.name),
    calls: all.length,
    lost,
    notWhole,
  })
  return { passes, whole: lost - (opts.keepWholeItems ? notWhole : 0) === 0 }
}

/** Count a call that did not succeed, and say so. */
function noteFailedCall(
  result: PassResult,
  ctx: ExtractionContext,
  call: PassCall,
  answer: Extract<CallOutcome, { kind: 'answered' }>['answer'],
): void {
  if (answer.timedOut) result.timedOut++
  else if (wasNotWhole(answer)) result.notWhole++
  else result.failed++
  result.debugLogs.push(
    `[Memory] ${call.label} ${answer.timedOut ? 'was LOST to a timeout, not refused' : 'failed'}: ${answer.error}`,
  )
  logger.warn('[Memory] Extraction call failed', {
    chatId: ctx.chat.id,
    pass: result.pass,
    call: call.label,
    timedOut: answer.timedOut === true,
    error: answer.error,
  })
}

/** Count an answer that was not whole, and say so. */
function noteAnswerNotWhole(result: PassResult, ctx: ExtractionContext, call: PassCall, answer: ParsedAnswer): void {
  const finished = answer.batches.reduce((n, b) => n + b.drafts.length, 0)
  result.notWhole++
  result.debugLogs.push(
    `[Memory] ${call.label} gave an answer that was cut off, empty or not in the asked form (${finished} finished candidate(s) in it)`,
  )
  logger.warn('[Memory] Extraction answer was not whole', {
    chatId: ctx.chat.id,
    pass: result.pass,
    call: call.label,
    finishedCandidates: finished,
  })
}

/**
 * The result of a pass that admits nothing because its window was not read
 * whole: what was spent and what was lost. Throws what a call threw.
 * `prepared`, when it was the embedder that failed: the pass as far as it was
 * embedded, or null when an earlier pass of the window had met the outage.
 */
function withholdPass(settled: SettledPass, ctx: ExtractionContext, prepared?: PreparedPass | null): PassResult {
  const result = emptyPassResult(settled.pass.name)
  settled.outcomes.forEach((outcome, i) => {
    if (!outcome) return
    if (outcome.kind === 'threw') throw outcome.error
    result.calls++
    addUsage(result, outcome.answer)
    if (!outcome.answer.success) noteFailedCall(result, ctx, settled.calls[i], outcome.answer)
    else if (outcome.answer.result && wasNotWhole(outcome.answer)) {
      noteAnswerNotWhole(result, ctx, settled.calls[i], outcome.answer.result)
    }
  })
  result.withheld = true
  if (prepared) noteEmbeddingLoss(result, prepared)
  result.debugLogs.push(
    prepared !== undefined
      ? '[Memory] The embedding provider did not answer, so nothing from this window is saved; it will be read again'
      : '[Memory] A call was lost, so nothing from this window is saved; it will be read again',
  )
  logger.info('[Memory] Pass admitted nothing: its window was not read whole', {
    chatId: ctx.chat.id,
    pass: settled.pass.name,
    calls: result.calls,
    timedOut: result.timedOut,
    notWhole: result.notWhole,
    embeddingsLost: result.embeddingsLost,
    embeddingError: result.embeddingError,
  })
  return result
}

function noteEmbeddingLoss(result: PassResult, prepared: PreparedPass): void {
  result.embeddingsLost = prepared.embeddingsLost
  result.embeddingError = prepared.embeddingError
}

/**
 * Phase two for passes whose memories stand or fall together: embed what every
 * one of them found, then admit pass by pass, or admit nothing from any
 * (`withheld`) and leave the window unread.
 *
 * `whole` is {@link settlePasses}'s answer. `keepPartial`: nothing will read
 * the window again (a turn's last attempt), so what was answered and embedded
 * is kept; if nothing could be embedded the window is withheld all the same,
 * and its job says that it failed. A dry run writes nothing and never withholds.
 */
export async function admitOrWithhold(
  settled: readonly SettledPass[],
  ctx: ExtractionContext,
  opts: { whole: boolean; keepPartial?: boolean },
): Promise<PassResult[]> {
  const keepPartial = opts.keepPartial === true || ctx.dryRun
  if (!opts.whole && !keepPartial) return settled.map(pass => withholdPass(pass, ctx))

  const prepared: PreparedPass[] = []
  for (const pass of settled) {
    const ready = await preparePass(pass, ctx, { stopAtLoss: !keepPartial })
    prepared.push(ready)
    if (ready.embeddingsLost > 0 && !keepPartial) break
  }
  const lost = prepared.reduce((n, p) => n + p.embeddingsLost, 0)
  const embedded = prepared.reduce((n, p) => n + p.embedded, 0)
  if (lost > 0) {
    logger.warn('[Memory] The embedding provider failed over a window', {
      chatId: ctx.chat.id,
      passes: settled.map(p => p.pass.name),
      embedded,
      lost,
      keepPartial,
      dryRun: ctx.dryRun,
    })
    if (!ctx.dryRun && (!keepPartial || embedded === 0)) {
      return settled.map((pass, i) => withholdPass(pass, ctx, prepared[i] ?? null))
    }
  }

  const results: PassResult[] = []
  for (const pass of prepared) results.push(await admitPass(pass, ctx))
  return results
}

/** What each holder of a call may admit now. */
async function limitsFor(call: PassCall, ctx: ExtractionContext): Promise<Map<string, RateLimitDecision>> {
  const limits = new Map<string, RateLimitDecision>()
  for (const holder of call.holders) limits.set(holder.characterId, await ctx.rateLimit.decide(holder.characterId))
  return limits
}

/** The drafts of a batch above the pass's own floor. */
function aboveBatchFloor(batch: DraftBatch): MemoryDraft[] {
  return batch.floor ? applyImportanceFloor(batch.drafts, batch.floor.value) : batch.drafts
}

/** Of those, the ones a holder may still admit. */
function keptFor(drafts: MemoryDraft[], limit: RateLimitDecision): MemoryDraft[] {
  if (limit.mode === 'skip') return []
  return limit.mode === 'throttle' ? applyImportanceFloor(drafts, limit.floor) : drafts
}

function draftKey(batch: DraftBatch, holder: CastMember, draft: MemoryDraft): string {
  return `${holder.characterId}:${batch.drafts.indexOf(draft)}`
}

/**
 * Embed every draft of a pass that may be admitted. The rate limit is read as
 * it stands before any of them lands. It only tightens from there, so
 * {@link admitPass}, which reads it again for each call, admits a part of these
 * and never one that is missing. With `stopAtLoss` the first outage ends it.
 */
async function preparePass(
  settled: SettledPass,
  ctx: ExtractionContext,
  opts: { stopAtLoss: boolean },
): Promise<PreparedPass> {
  const prepared: PreparedPass = { ...settled, drafts: new Map(), embedded: 0, embeddingsLost: 0, embeddingError: null }
  for (let i = 0; i < settled.calls.length; i++) {
    const outcome = settled.outcomes[i]
    if (outcome?.kind !== 'answered' || !outcome.answer.success) continue
    const limits = await limitsFor(settled.calls[i], ctx)
    for (const batch of outcome.answer.result?.batches ?? []) {
      const ofBatch = new Map<string, PreparedDraft | null>()
      prepared.drafts.set(batch, ofBatch)
      const drafts = aboveBatchFloor(batch)
      for (const holder of batch.holders) {
        for (const draft of keptFor(drafts, limits.get(holder.characterId) ?? { mode: 'allow' })) {
          const ready = await prepareDraft(settled.pass, ctx, batch, holder, draft)
          ofBatch.set(draftKey(batch, holder, draft), ready)
          if (ready?.preparation.kind === 'prepared') prepared.embedded++
          if (ready?.preparation.kind !== 'rejected' || ready.preparation.embeddingFailure !== 'passing') continue
          prepared.embeddingsLost++
          prepared.embeddingError = ready.preparation.outcome.trace.notes.at(-1) ?? null
          if (opts.stopAtLoss) return prepared
        }
      }
    }
  }
  logger.debug('[Memory] Every candidate of the pass is prepared', {
    chatId: ctx.chat.id,
    pass: settled.pass.name,
    embedded: prepared.embedded,
    embeddingsLost: prepared.embeddingsLost,
  })
  return prepared
}

/**
 * Decide and write, one call at a time in the pass's order — the rate limit
 * (read afresh for each call, so it counts every insert that landed before
 * it), the floors, admission and `afterBatch`.
 */
async function admitPass(prepared: PreparedPass, ctx: ExtractionContext): Promise<PassResult> {
  const { pass, window, calls, outcomes } = prepared
  const result = emptyPassResult(pass.name)
  noteEmbeddingLoss(result, prepared)

  for (let i = 0; i < calls.length; i++) {
    const call = calls[i]

    // The rate limit gates each holder; a call none of its holders may use is not used.
    const limits = await limitsFor(call, ctx)
    for (const holder of call.holders) {
      const line = describeLimit(holder, limits.get(holder.characterId)!)
      if (line) result.debugLogs.push(line)
    }
    const everyHolderCapped = call.holders.length > 0 && call.holders.every(h => limits.get(h.characterId)?.mode === 'skip')

    const outcome = outcomes[i]
    if (!outcome) {
      logger.debug('[Memory] Call skipped: every holder is rate-limited', { chatId: ctx.chat.id, pass: pass.name, call: call.label })
      continue
    }
    if (outcome.kind === 'answered') {
      result.calls++
      addUsage(result, outcome.answer)
    }
    if (everyHolderCapped) {
      // The cap was reached by memories that landed since the call was made.
      result.debugLogs.push(`[Memory] ${call.label} — every holder reached the hourly cap after the call was made; its answer is not used`)
      logger.debug('[Memory] Call answered after every holder reached the rate limit; answer not used', {
        chatId: ctx.chat.id,
        pass: pass.name,
        call: call.label,
      })
      continue
    }
    if (outcome.kind === 'threw') throw outcome.error

    const { answer } = outcome
    if (!answer.success) {
      noteFailedCall(result, ctx, call, answer)
      continue
    }

    if (answer.result && wasNotWhole(answer)) noteAnswerNotWhole(result, ctx, call, answer.result)

    for (const batch of answer.result?.batches ?? []) {
      const admitted = await admitBatch(prepared, ctx, batch, limits, call.label, result)
      if (pass.afterBatch && admitted.length > 0) await pass.afterBatch(ctx, window, admitted)
    }
  }

  // Last of the pass's writes: retire what its new rows show is out of date
  // (a fresh "doesn't know yet" beside the telling). Never throws.
  await reviewStaleness(ctx, result)

  logger.debug('[Memory] Pass complete', {
    chatId: ctx.chat.id,
    pass: pass.name,
    dryRun: ctx.dryRun,
    calls: result.calls,
    timedOut: result.timedOut,
    notWhole: result.notWhole,
    candidates: result.admitted.length,
    created: result.createdIds.length,
    reinforced: result.reinforcedIds.length,
  })
  return result
}

function addUsage(result: PassResult, answer: CheapLLMTaskResult<ParsedAnswer>): void {
  if (!answer.usage) return
  result.usage.promptTokens += answer.usage.promptTokens
  result.usage.completionTokens += answer.usage.completionTokens
  result.usage.totalTokens += answer.usage.totalTokens
}

/**
 * Run one pass over one window: extract → cap → floor → admit (or decide only,
 * in a dry run). Never throws for a model failure. A call lost to a timeout is
 * counted in `timedOut`, an answer that was not whole in `notWhole`, and a
 * candidate that met an embedding outage in `embeddingsLost`; each way the pass admitted nothing ({@link lostWork}): the
 * window is unread, and the caller must leave its cursor before it or fail its
 * job. A dry run counts them too, but reports the candidates it could decide on.
 * With `keepWholeItems`, `notWhole` answers do not hold the pass back.
 */
export async function runPass(
  pass: ExtractionPass,
  ctx: ExtractionContext,
  window: TranscriptWindow,
  opts: RunPassOptions = {},
): Promise<PassResult> {
  const called = sendPass(await planPass(pass, ctx, window, opts), ctx)
  // Whatever that work came to, this pass's turn to admit has arrived.
  if (opts.admitAfter) await opts.admitAfter.catch(() => undefined)

  if (called.deferredBy) return deferPass(emptyPassResult(pass.name), ctx, pass, called.deferredBy)
  // Asked again now that everything ahead of this pass has landed: a pass that
  // would have been deferred had it started here is deferred all the same, and
  // its window is left unread for the next fold.
  if (opts.deferOnRateLimit) {
    const capped = await deferringCall(pass, called.calls, ctx)
    if (capped) {
      const result = emptyPassResult(pass.name)
      for (const pending of called.sent) {
        const outcome = pending ? await pending : null
        if (outcome?.kind !== 'answered') continue
        result.calls++
        addUsage(result, outcome.answer)
      }
      return deferPass(result, ctx, pass, capped)
    }
  }

  const { passes: [settled], whole } = await settlePasses([called], ctx, { keepWholeItems: opts.keepWholeItems })
  if (!whole && ctx.dryRun) {
    logger.debug('[Memory] A call over the window was lost in a dry run; keeping what was answered', {
      chatId: ctx.chat.id,
      pass: pass.name,
      calls: settled.calls.length,
    })
  }
  const [result] = await admitOrWithhold([settled], ctx, { whole })
  return result
}

async function admitBatch(
  prepared: PreparedPass,
  ctx: ExtractionContext,
  batch: DraftBatch,
  limits: ReadonlyMap<string, RateLimitDecision>,
  callLabel: string,
  result: PassResult,
): Promise<AdmittedCandidate[]> {
  const aboutName = batch.about?.name
  const drafts = aboveBatchFloor(batch)
  if (batch.floor && drafts.length < batch.drafts.length) {
    result.debugLogs.push(
      `[Memory] ${batch.floor.reason} dropped ${batch.drafts.length - drafts.length} candidate(s) ` +
      `(${callLabel}${aboutName ? ` about ${aboutName}` : ''}) below importance ${batch.floor.value}`,
    )
  }

  const admitted: AdmittedCandidate[] = []
  for (const holder of batch.holders) {
    const rl = limits.get(holder.characterId) ?? { mode: 'allow' as const }
    if (rl.mode === 'skip') continue
    const kept = keptFor(drafts, rl)
    if (rl.mode === 'throttle' && kept.length < drafts.length) {
      result.debugLogs.push(
        `[Memory] Throttle dropped ${drafts.length - kept.length} candidate(s) for ${holder.name}` +
        `${aboutName ? ` about ${aboutName}` : ''} below importance ${rl.floor}`,
      )
    }
    const label = batch.about
      ? `${callLabel} — ${holder.name} about ${batch.about.name}`
      : batch.holders.length > 1 ? `${callLabel} — for ${holder.name}` : callLabel
    result.debugLogs.push(`[Memory] ${label}: ${kept.length} candidate(s)`)

    for (const draft of kept) {
      const ready = prepared.drafts.get(batch)?.get(draftKey(batch, holder, draft)) ?? null
      const one = await admitDraft(prepared.pass, ctx, batch, holder, ready, label, result)
      if (one) admitted.push(one)
    }
  }
  return admitted
}

/** Turn one draft into its candidate and embed it. Writes nothing. Null when it has no usable text. */
async function prepareDraft(
  pass: ExtractionPass,
  ctx: ExtractionContext,
  batch: DraftBatch,
  holder: CastMember,
  draft: MemoryDraft,
): Promise<PreparedDraft | null> {
  const anchorTimeMs = anchorTimeMsFrom([batch.anchors.referenceIso, batch.anchors.fallbackIso])
  const anchorIso = firstValidIso(batch.anchors.referenceIso, batch.anchors.fallbackIso) ?? new Date(anchorTimeMs).toISOString()
  const fallbackIso = firstValidIso(batch.anchors.fallbackIso) ?? anchorIso
  const { occurredAt, narrativeTime } = resolveEpisodicAnchors({
    when: draft.when,
    referenceIso: anchorIso,
    fallbackIso,
    timelineMode: ctx.clock.timelineMode,
    narrativeTime: draft.narrativeTime,
    timeZone: ctx.clock.timeZone,
  })

  const candidate = candidateFromDraft(
    draft,
    { holderId: holder.characterId, aboutId: batch.about?.characterId ?? null },
    {
      source: 'AUTO',
      witnessedContext: ctx.inAutonomousRoom ? 'autonomous_room' : 'user_present',
      chatId: ctx.chat.id,
      projectId: ctx.project.id,
      sourceMessageId: batch.source.messageId,
      anchorTimeMs,
      pass: pass.candidatePass,
    },
  )
  if (!candidate) return null
  const sourceMessageTimestamp = firstValidIso(batch.source.createdAt) ?? undefined
  try {
    const preparation = await prepareCandidate(
      candidate,
      { occurredAt, narrativeTime, sourceMessageTimestamp },
      { userId: ctx.userId },
    )
    return { candidate, occurredAt, narrativeTime, preparation }
  } catch (error) {
    return { candidate, occurredAt, narrativeTime, preparation: { kind: 'threw', error } }
  }
}

async function admitDraft(
  pass: ExtractionPass,
  ctx: ExtractionContext,
  batch: DraftBatch,
  holder: CastMember,
  ready: PreparedDraft | null,
  label: string,
  result: PassResult,
): Promise<AdmittedCandidate | null> {
  if (!ready) {
    result.debugLogs.push(`[Memory] ${label} — skipped a draft with no usable text`)
    return null
  }

  const { candidate, occurredAt, narrativeTime, preparation } = ready
  // One candidate's failed admission costs that candidate alone, never the
  // holder's other candidates, the batch's other holders or the rest of the pass.
  let outcome: AdmissionOutcome
  try {
    if (preparation.kind === 'threw') throw preparation.error
    outcome = preparation.kind === 'rejected'
      ? preparation.outcome
      : await admitPreparedCandidate(preparation.prepared, {
          userId: ctx.userId,
          ...(ctx.dryRun ? { dryRun: true } : {}),
          ...(ctx.backfill ? { backfill: true } : {}),
          ...(ctx.dryRun && ctx.dryRunBook ? { dryRunBook: ctx.dryRunBook } : {}),
        })
  } catch (error) {
    const message = getErrorMessage(error)
    logger.warn('[Memory] Admission failed for one candidate; continuing', {
      chatId: ctx.chat.id,
      pass: pass.name,
      holderId: holder.characterId,
      error: message,
    })
    result.debugLogs.push(`[Memory] ${label} — admission failed (${message}): ${candidate.summary}`)
    return null
  }

  const action = outcome.action
  if (admissionInserted(outcome)) {
    ctx.rateLimit.record(holder.characterId)
    if (outcome.memory && !ctx.dryRun) result.createdIds.push(outcome.memory.id)
  } else if (
    outcome.memory &&
    !ctx.dryRun &&
    (action.kind === 'reinforce' || (action.kind === 'promote-and-reinforce' && action.withFootnotes))
  ) {
    // A near-duplicate absorption counts on its row but adds no detail; the debug line reports it.
    result.reinforcedIds.push(outcome.memory.id)
  }
  result.debugLogs.push(
    ctx.dryRun
      ? `[Memory] DRY-RUN ${label} — would ${action.kind}: ${candidate.summary}`
      : describeAdmission(outcome, label, candidate.summary),
  )

  const admitted: AdmittedCandidate = {
    candidate,
    occurredAt,
    narrativeTime,
    holderName: holder.name,
    aboutName: batch.about?.name ?? holder.name,
    outcome,
  }
  result.admitted.push(admitted)
  return admitted
}
