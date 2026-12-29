/**
 * Runs the lock must stop.
 *
 * The lock refuses new requests, but a request let in before it goes on
 * running: a reply still streaming, a tool loop, a wizard, a picture being
 * painted. Every request behind the readiness gate is a run
 * (`lib/api/middleware/context.ts`), and so is each stream it answers with and
 * each piece of work it leaves behind ({@link runDetached}). So the lock has
 * one thing to call: {@link stopRunsForLock} stops them all and waits (briefly)
 * for them to finish while the databases are still open, and lets nothing new
 * begin until {@link allowRunsAfterUnlock}.
 *
 * A few runs must not be cut short (a restore, an import): they register with
 * `mustFinish`, and {@link holdRunsForLock} refuses the lock while one is open.
 *
 * A stop reaches a run three ways:
 *
 *   - `onStop`, for a run that already has a stop of its own (a Salon stream's
 *     hard stop, search and replace's stop request);
 *   - the signal, passed in or read from {@link currentRunStopSignal}, by code
 *     that works in steps;
 *   - {@link untilRunStopped}, around a provider call, which stops *waiting*
 *     and rejects with {@link RunStoppedError}. The call itself is abandoned,
 *     not cancelled, as the stream watchdog does with a stalled stream.
 *
 * Everything a run awaits inherits it through `AsyncLocalStorage`. Outside a
 * run (the interval schedulers, the job child) every reader here answers "not
 * stopped" and `untilRunStopped` is a plain call.
 *
 * A run is not a Salon turn: the operator's Stop ends one chat's streams
 * (`lib/chat/turn-control.ts`), and the lock ends a run. One kind of run has a
 * second way to be stopped, the `stopOn` it was opened with: a background job in
 * the server, which a stop of the queue, a wipe and a shutdown end as well
 * (`lib/background-jobs/host/server-runner.ts`).
 *
 * Server-only (`node:async_hooks`).
 *
 * @module process/stoppable-runs
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { processSingleton } from '@/lib/utils/process-singleton'
import { openOperation } from './open-operations'

/** How long the lock waits for the runs it stopped to put away what they had. */
const STOP_SETTLE_TIMEOUT_MS = 5_000

/** The run was stopped, or refused, because the instance is locking or its `stopOn` fired. */
export class RunStoppedError extends Error {
  constructor(message = 'Quilltap was locked, so this was stopped.') {
    super(message)
    this.name = 'RunStoppedError'
  }
}

export interface StoppableRunOptions {
  /** Called once when the run is stopped, after its signal has fired. */
  onStop?: () => void
  /**
   * Shut the run's stream. Called for a run still going when the lock stops
   * waiting, so that nothing more reaches its client.
   */
  close?: () => void
  /**
   * The run must not be cut short, so the lock waits for it. What it is, as a
   * clause for the sentence the user reads: `'a backup is being made'`.
   */
  mustFinish?: string
  /**
   * False for a run that a report of a held event loop should not list under
   * its label (`lib/process/open-operations.ts`): a request, which `route()`
   * marks open under its route pattern, and a relay, which does no work.
   */
  operation?: boolean
  /**
   * Stops the run when it fires, as the lock would. A run begun inside this one
   * is stopped by it too, and none begins once it has fired; detached work
   * ({@link runDetached}) is a run of its own and is not.
   */
  stopOn?: AbortSignal
}

interface StoppableRun extends Omit<StoppableRunOptions, 'mustFinish' | 'operation'> {
  readonly label: string
  /** Null for an ordinary run, and once a must-finish run has given that up. */
  mustFinish: string | null
  /** Settles when the run ends or stops being one that must finish. */
  readonly released: Promise<void>
  readonly markReleased: () => void
  /** Something inside was cut short: a model call given up, a step not taken. */
  interrupted: boolean
  readonly controller: AbortController
  readonly ended: Promise<void>
  readonly markEnded: () => void
  /** Ends its mark as an open operation, and its wait for `stopOn`. */
  readonly letGoOf: () => void
}

interface RunsState {
  open: Set<StoppableRun>
  /**
   * `open`: runs may begin. `stopping`: a lock is ending the runs in progress,
   * and only what one of them leaves behind may begin ({@link runDetached}).
   * `held`: nothing may begin.
   */
  gate: 'open' | 'stopping' | 'held'
  als: AsyncLocalStorage<StoppableRun>
}

const state = processSingleton<RunsState>('process.stoppableRuns', () => ({
  open: new Set(),
  gate: 'open',
  als: new AsyncLocalStorage<StoppableRun>(),
}))

function register(label: string, options: StoppableRunOptions, leftBehind = false): StoppableRun {
  if (state.gate === 'held' || (state.gate === 'stopping' && !leftBehind)) {
    logger.debug('[StoppableRuns] Run refused: the instance is locked or locking', { label })
    throw new RunStoppedError()
  }
  const stopOn = leftBehind ? undefined : options.stopOn ?? state.als.getStore()?.stopOn
  if (stopOn?.aborted) {
    logger.debug('[StoppableRuns] Run refused: what it is part of was stopped', { label })
    throw stoppedError(stopOn)
  }
  let markEnded!: () => void
  const ended = new Promise<void>((resolve) => { markEnded = resolve })
  let markReleased!: () => void
  const released = new Promise<void>((resolve) => { markReleased = resolve })
  const { mustFinish, operation, ...handlers } = options
  const closeOperation = operation === false ? () => {} : openOperation(label)
  const onStopSignal = () => stopRun(run)
  const run: StoppableRun = {
    ...handlers,
    stopOn,
    label,
    mustFinish: mustFinish ?? null,
    letGoOf: () => {
      closeOperation()
      stopOn?.removeEventListener('abort', onStopSignal)
    },
    controller: new AbortController(),
    ended,
    markEnded,
    released,
    markReleased,
    interrupted: false,
  }
  // Begun while the lock is stopping runs: it may write, but asks no model.
  if (state.gate === 'stopping') run.controller.abort()
  stopOn?.addEventListener('abort', onStopSignal, { once: true })
  state.open.add(run)
  logger.debug('[StoppableRuns] Run registered', { label, open: state.open.size })
  return run
}

/** Fire a run's signal and tell it. Once: the lock and `stopOn` may both ask. */
function stopRun(run: StoppableRun): void {
  if (run.controller.signal.aborted) return
  run.controller.abort()
  try {
    run.onStop?.()
  } catch (error) {
    logger.warn('[StoppableRuns] A run could not be told to stop', { label: run.label, error: getErrorMessage(error) })
  }
}

/** The error of a run that was stopped: by its `stopOn` when that has fired, else by the lock. */
function stoppedError(stopOn: AbortSignal | undefined): RunStoppedError {
  return stopOn?.aborted ? new RunStoppedError('The background job this was part of was stopped.') : new RunStoppedError()
}

function unregister(run: StoppableRun): void {
  if (!state.open.delete(run)) return
  run.letGoOf()
  run.markEnded()
  run.markReleased()
  logger.debug('[StoppableRuns] Run ended', { label: run.label, stopped: run.controller.signal.aborted, open: state.open.size })
}

/**
 * Run `fn` as one the lock can stop. Throws {@link RunStoppedError}, without
 * calling `fn`, while the instance is locked or locking.
 */
export async function runStoppable<T>(
  label: string,
  fn: (signal: AbortSignal) => Promise<T>,
  options: StoppableRunOptions = {},
): Promise<T> {
  const run = register(label, options)
  try {
    return await state.als.run(run, () => fn(run.controller.signal))
  } finally {
    unregister(run)
  }
}

/** A run opened with {@link openStoppable}. */
export interface OpenRun {
  signal: AbortSignal
  /** The run is over. May be called more than once. */
  end: () => void
  /** It need no longer finish: a lock may now cut it short. */
  letGo: () => void
}

/**
 * Register a run that has no single function to wrap (a stream pulled by its
 * reader, a relay of somebody else's events). The caller must call `end()`.
 * Throws as {@link runStoppable} does.
 */
export function openStoppable(label: string, options: StoppableRunOptions = {}): OpenRun {
  const run = register(label, options)
  return {
    signal: run.controller.signal,
    end: () => unregister(run),
    letGo: () => {
      if (run.mustFinish === null) return
      logger.debug('[StoppableRuns] Run need no longer finish', { label })
      run.mustFinish = null
      run.markReleased()
    },
  }
}

/**
 * Start work nobody waits for (a summary fold after a reply, a re-index after a
 * write) as a run of its own. Started bare it would carry the signal of the
 * run it was started in, which no longer means anything once that run has
 * ended: the lock would neither stop it nor wait for it. Never throws; a
 * failure is logged unless `fn` handles it.
 */
export function runDetached(label: string, fn: () => Promise<unknown>): void {
  void (async () => {
    const run = register(label, {}, true)
    try {
      await state.als.run(run, fn)
    } finally {
      unregister(run)
    }
  })().catch((error: unknown) => {
    if (error instanceof RunStoppedError) {
      logger.debug('[StoppableRuns] Detached work not done: the instance is locked or locking', { label })
      return
    }
    logger.warn('[StoppableRuns] Detached work failed', { label, error: getErrorMessage(error) })
  })
}

/** The stop signal of the run this code is inside, or undefined outside one. */
export function currentRunStopSignal(): AbortSignal | undefined {
  return state.als.getStore()?.controller.signal
}

/** May a run begin now? No while the instance is locked or locking. */
export function mayRunsBegin(): boolean {
  return state.gate === 'open'
}

/** Has the lock stopped the run this code is inside? */
export function isCurrentRunStopped(): boolean {
  return currentRunStopSignal()?.aborted === true
}

/** Throw {@link RunStoppedError} if the lock has stopped the run this code is inside. */
export function throwIfRunStopped(): void {
  if (isCurrentRunStopped()) throw interrupted()
}

/**
 * Did the lock cut short anything inside the run this code is in? True even
 * when that code caught the error and carried on with less.
 */
export function wasCurrentRunInterrupted(): boolean {
  return state.als.getStore()?.interrupted === true
}

/** The error for work given up in this run, noted on the run. */
function interrupted(): RunStoppedError {
  const run = state.als.getStore()
  if (run) run.interrupted = true
  return stoppedError(run?.stopOn)
}

/**
 * Await `call()`, or reject with {@link RunStoppedError} the moment the lock
 * stops the run this code is inside. `call` is never made once it has.
 */
export async function untilRunStopped<T>(call: () => Promise<T>): Promise<T> {
  const signal = currentRunStopSignal()
  if (!signal) return call()
  if (signal.aborted) throw interrupted()

  const run = state.als.getStore()
  let onAbort!: () => void
  const stopped = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      // The abort is fired from outside the run, so its own store is not this one.
      if (run) run.interrupted = true
      reject(stoppedError(run?.stopOn))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
  const pending = call()
  // Abandoned at a stop, it may still reject later with nobody waiting.
  pending.catch(() => {})
  try {
    return await Promise.race([pending, stopped])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/** What {@link holdRunsForLock} answers: held, or the run the lock must wait for. */
export type RunsHold = { ok: true } | { ok: false; reason: string; released: Promise<void> }

/**
 * Begin a lock: let no new run begin, unless one that must finish is open, in
 * which case nothing changes and the caller learns which, and when to ask
 * again. One step, so no such run can slip in between the look and the hold.
 */
export function holdRunsForLock(): RunsHold {
  for (const run of state.open) {
    if (run.mustFinish === null) continue
    logger.info('[StoppableRuns] A lock must wait for a run', { label: run.label })
    return { ok: false, reason: run.mustFinish, released: run.released }
  }
  if (state.gate === 'open') state.gate = 'stopping'
  return { ok: true }
}

/**
 * Stop every open run for a lock, and refuse new ones until
 * {@link allowRunsAfterUnlock}. The lock calls {@link holdRunsForLock} first.
 *
 * Call it BEFORE the databases are suspended: a stopped run saves what it had.
 * Resolves once they have all ended, with whatever they left behind, or after
 * `timeoutMs`, when the streams of whatever is left are shut.
 */
export async function stopRunsForLock(timeoutMs: number = STOP_SETTLE_TIMEOUT_MS): Promise<void> {
  state.gate = 'stopping'
  const runs = [...state.open]
  logger.info('[StoppableRuns] Stopping the runs in progress for a lock', { runs: runs.map((run) => run.label) })

  for (const run of runs) stopRun(run)

  let expired = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      expired = true
      resolve()
    }, timeoutMs)
    timer.unref?.()
  })
  // Again for what the ending runs left behind.
  while (state.open.size > 0 && !expired) {
    await Promise.race([Promise.all([...state.open].map((run) => run.ended)), timedOut])
  }
  clearTimeout(timer)
  state.gate = 'held'

  const left = [...state.open]
  for (const run of left) {
    try {
      run.close?.()
    } catch (error) {
      logger.debug('[StoppableRuns] A run\'s stream was already shut', { label: run.label, error: getErrorMessage(error) })
    }
  }
  if (left.length > 0) {
    logger.warn('[StoppableRuns] Some runs were still going when the lock stopped waiting', {
      timeoutMs,
      runs: left.map((run) => run.label),
    })
  } else {
    logger.debug('[StoppableRuns] Every run in progress has ended', { runs: runs.length })
  }
}

/** End a {@link stopRunsForLock}: runs may begin again. A no-op when none was in force. */
export function allowRunsAfterUnlock(): void {
  if (state.gate === 'open') return
  state.gate = 'open'
  logger.debug('[StoppableRuns] Runs may begin again after an unlock')
}
