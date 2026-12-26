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
 * @module memory/extraction/run
 */

import type { LLMMessage } from '@/lib/llm/base'
import { logger } from '@/lib/logger'
import { executeCheapLLMTask } from '../cheap-llm-tasks/core-execution'
import type { CheapLLMTaskResult, MemoryDraft } from '../cheap-llm-tasks/types'
import { admitCandidate, admissionInserted, describeAdmission, type AdmissionOutcome } from '../admission'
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
  parse(raw: string): DraftBatch[]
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
  /** Calls that failed otherwise (a refusal, an unparseable answer). */
  failed: number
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
}

/** What became of one call that was made. */
type CallOutcome =
  | { kind: 'answered'; answer: CheapLLMTaskResult<DraftBatch[]> }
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
    failed: 0,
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
  into.failed += next.failed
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
      (raw: string) => call.parse(raw),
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

/** Whether a call's work never happened: it timed out, or it threw. */
function wasLost(outcome: CallOutcome): boolean {
  return outcome.kind === 'threw' || (!outcome.answer.success && outcome.answer.timedOut === true)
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
 *
 * `whole` is false when a call was still lost: the caller then admits none of
 * the passes and hands each to {@link withholdPass}, unless nothing will read
 * the window again.
 */
export async function settlePasses(
  called: readonly CalledPass[],
  ctx: ExtractionContext,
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
      p.outcomes[i] = null
      return
    }
    if (outcome.kind === 'threw' || !anyAnswered) return
    logger.info('[Memory] Extraction call timed out while others answered; making it once more', {
      chatId: ctx.chat.id,
      pass: p.pass.name,
      call: call.label,
    })
    p.outcomes[i] = await issueCall(p.pass, ctx, call)
  })))

  const lost = passes.reduce((n, p) => n + p.outcomes.filter(o => o && wasLost(o)).length, 0)
  logger.debug('[Memory] Every call of the window has settled', {
    chatId: ctx.chat.id,
    passes: passes.map(p => p.pass.name),
    calls: passes.reduce((n, p) => n + p.outcomes.filter(Boolean).length, 0),
    lost,
  })
  return { passes, whole: lost === 0 }
}

/** Count a call that did not succeed, and say so. */
function noteFailedCall(
  result: PassResult,
  ctx: ExtractionContext,
  call: PassCall,
  answer: Extract<CallOutcome, { kind: 'answered' }>['answer'],
): void {
  if (answer.timedOut) result.timedOut++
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

/**
 * The result of a pass that admits nothing because its window was not read
 * whole: what was spent and what was lost. Throws what a call threw.
 */
export function withholdPass(settled: SettledPass, ctx: ExtractionContext): PassResult {
  const result = emptyPassResult(settled.pass.name)
  settled.outcomes.forEach((outcome, i) => {
    if (!outcome) return
    if (outcome.kind === 'threw') throw outcome.error
    result.calls++
    addUsage(result, outcome.answer)
    if (!outcome.answer.success) noteFailedCall(result, ctx, settled.calls[i], outcome.answer)
  })
  result.debugLogs.push('[Memory] A call was lost, so nothing from this window is saved; it will be read again')
  logger.info('[Memory] Pass admitted nothing: a call over its window was lost', {
    chatId: ctx.chat.id,
    pass: settled.pass.name,
    calls: result.calls,
    timedOut: result.timedOut,
  })
  return result
}

/**
 * Phase two: decide and write, one call at a time in the pass's order — the
 * rate limit (read afresh for each call, so it counts every insert that landed
 * before it), the floors, admission and `afterBatch`.
 */
export async function admitPass(settled: SettledPass, ctx: ExtractionContext): Promise<PassResult> {
  const { pass, window, calls, outcomes } = settled
  const result = emptyPassResult(pass.name)

  for (let i = 0; i < calls.length; i++) {
    const call = calls[i]

    // The rate limit gates each holder; a call none of its holders may use is not used.
    const limits = new Map<string, RateLimitDecision>()
    for (const holder of call.holders) {
      const rl = await ctx.rateLimit.decide(holder.characterId)
      limits.set(holder.characterId, rl)
      const line = describeLimit(holder, rl)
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

    for (const batch of answer.result ?? []) {
      const admitted = await admitBatch(pass, ctx, batch, limits, call.label, result)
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
    candidates: result.admitted.length,
    created: result.createdIds.length,
    reinforced: result.reinforcedIds.length,
  })
  return result
}

function addUsage(result: PassResult, answer: CheapLLMTaskResult<DraftBatch[]>): void {
  if (!answer.usage) return
  result.usage.promptTokens += answer.usage.promptTokens
  result.usage.completionTokens += answer.usage.completionTokens
  result.usage.totalTokens += answer.usage.totalTokens
}

/**
 * Run one pass over one window: extract → cap → floor → admit (or decide only,
 * in a dry run). Never throws for a model failure. A call lost to a timeout is
 * counted in `timedOut`, and then the pass admitted nothing: the window is
 * unread, and the caller must leave its cursor before it or fail its job. A dry
 * run counts it too, but reports the candidates of the calls that were answered.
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

  const { passes: [settled], whole } = await settlePasses([called], ctx)
  if (whole) return admitPass(settled, ctx)
  if (!ctx.dryRun) return withholdPass(settled, ctx)
  logger.debug('[Memory] A call over the window was lost in a dry run; keeping what was answered', {
    chatId: ctx.chat.id,
    pass: pass.name,
    calls: settled.calls.length,
  })
  return admitPass(settled, ctx)
}

async function admitBatch(
  pass: ExtractionPass,
  ctx: ExtractionContext,
  batch: DraftBatch,
  limits: ReadonlyMap<string, RateLimitDecision>,
  callLabel: string,
  result: PassResult,
): Promise<AdmittedCandidate[]> {
  let drafts = batch.drafts
  const aboutName = batch.about?.name
  if (batch.floor) {
    const floored = applyImportanceFloor(drafts, batch.floor.value)
    if (floored.length < drafts.length) {
      result.debugLogs.push(
        `[Memory] ${batch.floor.reason} dropped ${drafts.length - floored.length} candidate(s) ` +
        `(${callLabel}${aboutName ? ` about ${aboutName}` : ''}) below importance ${batch.floor.value}`,
      )
    }
    drafts = floored
  }

  const admitted: AdmittedCandidate[] = []
  for (const holder of batch.holders) {
    const rl = limits.get(holder.characterId) ?? { mode: 'allow' as const }
    if (rl.mode === 'skip') continue
    const kept = rl.mode === 'throttle' ? applyImportanceFloor(drafts, rl.floor) : drafts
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
      const one = await admitDraft(pass, ctx, batch, holder, draft, label, result)
      if (one) admitted.push(one)
    }
  }
  return admitted
}

async function admitDraft(
  pass: ExtractionPass,
  ctx: ExtractionContext,
  batch: DraftBatch,
  holder: CastMember,
  draft: MemoryDraft,
  label: string,
  result: PassResult,
): Promise<AdmittedCandidate | null> {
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
  if (!candidate) {
    result.debugLogs.push(`[Memory] ${label} — skipped a draft with no usable text`)
    return null
  }

  const createdAt = firstValidIso(batch.source.createdAt) ?? undefined
  // One candidate's failed admission costs that candidate alone, never the
  // holder's other candidates, the batch's other holders or the rest of the pass.
  let outcome: AdmissionOutcome
  try {
    outcome = await admitCandidate(
      candidate,
      { occurredAt, narrativeTime, sourceMessageTimestamp: createdAt },
      {
        userId: ctx.userId,
        ...(ctx.dryRun ? { dryRun: true } : {}),
        ...(ctx.backfill ? { backfill: true } : {}),
        ...(ctx.dryRun && ctx.dryRunBook ? { dryRunBook: ctx.dryRunBook } : {}),
      },
    )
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
