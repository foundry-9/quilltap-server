/**
 * Runs the lock must stop.
 *
 * The lock refuses new requests, but a request let in before it goes on
 * running: a reply still streaming, a tool loop, a wizard, an export. Each of
 * them registers here for as long as it lives, so the lock has one thing to
 * call: {@link stopRunsForLock} stops them all and waits (briefly) for them to
 * finish while the databases are still open, and lets nothing new begin until
 * {@link allowRunsAfterUnlock}.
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
 * (`lib/chat/turn-control.ts`), and only the lock ends a run.
 *
 * Server-only (`node:async_hooks`).
 *
 * @module process/stoppable-runs
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { processSingleton } from '@/lib/utils/process-singleton'

/** How long the lock waits for the runs it stopped to put away what they had. */
const STOP_SETTLE_TIMEOUT_MS = 5_000

/** The run was stopped, or refused, because the instance is locking. */
export class RunStoppedError extends Error {
  constructor() {
    super('Quilltap was locked, so this was stopped.')
    this.name = 'RunStoppedError'
  }
}

export interface StoppableRunOptions {
  /** Called once when the lock stops the run, after its signal has fired. */
  onStop?: () => void
  /**
   * Shut the run's stream. Called for a run still going when the lock stops
   * waiting, so that nothing more reaches its client.
   */
  close?: () => void
}

interface StoppableRun extends StoppableRunOptions {
  readonly label: string
  readonly controller: AbortController
  readonly ended: Promise<void>
  readonly markEnded: () => void
}

interface RunsState {
  open: Set<StoppableRun>
  /** A lock is under way or in force: nothing may begin. */
  held: boolean
  als: AsyncLocalStorage<StoppableRun>
}

const state = processSingleton<RunsState>('process.stoppableRuns', () => ({
  open: new Set(),
  held: false,
  als: new AsyncLocalStorage<StoppableRun>(),
}))

function register(label: string, options: StoppableRunOptions): StoppableRun {
  if (state.held) {
    logger.debug('[StoppableRuns] Run refused: the instance is locked or locking', { label })
    throw new RunStoppedError()
  }
  let markEnded!: () => void
  const ended = new Promise<void>((resolve) => { markEnded = resolve })
  const run: StoppableRun = { ...options, label, controller: new AbortController(), ended, markEnded }
  state.open.add(run)
  logger.debug('[StoppableRuns] Run registered', { label, open: state.open.size })
  return run
}

function unregister(run: StoppableRun): void {
  if (!state.open.delete(run)) return
  run.markEnded()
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

/**
 * Register a run that has no single function to wrap (a stream pulled by its
 * reader, a relay of somebody else's events). The caller must call `end()`,
 * which may be called more than once. Throws as {@link runStoppable} does.
 */
export function openStoppable(
  label: string,
  options: StoppableRunOptions = {},
): { signal: AbortSignal; end: () => void } {
  const run = register(label, options)
  return { signal: run.controller.signal, end: () => unregister(run) }
}

/** The stop signal of the run this code is inside, or undefined outside one. */
export function currentRunStopSignal(): AbortSignal | undefined {
  return state.als.getStore()?.controller.signal
}

/** Has the lock stopped the run this code is inside? */
export function isCurrentRunStopped(): boolean {
  return currentRunStopSignal()?.aborted === true
}

/** Throw {@link RunStoppedError} if the lock has stopped the run this code is inside. */
export function throwIfRunStopped(): void {
  if (isCurrentRunStopped()) throw new RunStoppedError()
}

/**
 * Await `call()`, or reject with {@link RunStoppedError} the moment the lock
 * stops the run this code is inside. `call` is never made once it has.
 */
export async function untilRunStopped<T>(call: () => Promise<T>): Promise<T> {
  const signal = currentRunStopSignal()
  if (!signal) return call()
  if (signal.aborted) throw new RunStoppedError()

  let onAbort!: () => void
  const stopped = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new RunStoppedError())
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

/**
 * Stop every open run for a lock, and refuse new ones until
 * {@link allowRunsAfterUnlock}.
 *
 * Call it BEFORE the databases are suspended: a stopped run saves what it had.
 * Resolves once they have all ended, or after `timeoutMs`, when the streams of
 * whatever is left are shut.
 */
export async function stopRunsForLock(timeoutMs: number = STOP_SETTLE_TIMEOUT_MS): Promise<void> {
  state.held = true
  const runs = [...state.open]
  logger.info('[StoppableRuns] Stopping the runs in progress for a lock', { runs: runs.map((run) => run.label) })

  for (const run of runs) {
    run.controller.abort()
    try {
      run.onStop?.()
    } catch (error) {
      logger.warn('[StoppableRuns] A run could not be told to stop', { label: run.label, error: getErrorMessage(error) })
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs)
    timer.unref?.()
  })
  await Promise.race([Promise.all(runs.map((run) => run.ended)), timedOut])
  clearTimeout(timer)

  const left = runs.filter((run) => state.open.has(run))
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
  if (!state.held) return
  state.held = false
  logger.debug('[StoppableRuns] Runs may begin again after an unlock')
}
