/**
 * Seeing a held event loop.
 *
 * The server is one thread and SQLite calls are synchronous, so one long read
 * or loop stops every request, stream and Stop until it ends.
 * {@link startHeldLoopReports} logs it when that happens, with the names of
 * what was open at the time ({@link runOperation}); {@link watchEventLoopDelay}
 * measures one stretch of work. Both watch a timer and see how late it fires.
 *
 * A timer cannot know which open operation held the thread. The report lists
 * them all, longest open first, and does not name a culprit. When only one is
 * open, that is the one; when none is, the work has no name yet and should go
 * through one of the doors `lib/process/open-operations.ts` lists.
 *
 * One statement or one `JSON.parse` cannot yield, so a long hold is not always
 * a loop that forgot to.
 *
 * @module process/event-loop-delay
 */

import { createHistogram } from 'node:perf_hooks'
import { logger } from '@/lib/logger'
import { processSingleton } from '@/lib/utils/process-singleton'
import { forgetClosedOperations, operationsOpenSince } from './open-operations'

export { runOperation } from './open-operations'

const log = logger.child({ module: 'process:event-loop' })

// ============================================================================
// One stretch of work
// ============================================================================

/** How often {@link watchEventLoopDelay} looks. */
const SAMPLE_EVERY_MS = 10

/** How late the event loop ran, in milliseconds. An idle loop is near 0. */
export interface LoopDelay {
  p50Ms: number
  p99Ms: number
  maxMs: number
}

/**
 * Measure the event loop's delay from now until `stop()`. Several may run at
 * once, and none keeps the process alive.
 *
 * Not Node's `monitorEventLoopDelay`: that one starts counting at its first
 * tick and forgets the time since its last, so a job that holds the thread
 * from its first line to its last reads as no delay at all. Here a hold still
 * going when `read()` or `stop()` is called is counted.
 */
export function watchEventLoopDelay(): { read(): LoopDelay; stop(): LoopDelay } {
  const lateness = createHistogram()
  let due = performance.now() + SAMPLE_EVERY_MS
  let stopped: LoopDelay | null = null

  const record = (now: number): void => {
    // A histogram takes whole numbers of at least 1: microseconds.
    lateness.record(Math.max(1, Math.round((now - due) * 1000)))
    due = now + SAMPLE_EVERY_MS
  }
  const timer = setInterval(() => record(performance.now()), SAMPLE_EVERY_MS)
  timer.unref()

  const read = (): LoopDelay => {
    if (stopped) return stopped
    const now = performance.now()
    if (now > due) record(now)
    if (lateness.count === 0) return { p50Ms: 0, p99Ms: 0, maxMs: 0 }
    return {
      p50Ms: lateness.percentile(50) / 1000,
      p99Ms: lateness.percentile(99) / 1000,
      maxMs: lateness.max / 1000,
    }
  }

  return {
    read,
    stop: () => {
      stopped = read()
      clearInterval(timer)
      return stopped
    },
  }
}

// ============================================================================
// Reports of a held loop
// ============================================================================

/** A hold this long is worth a warning. The unit of work warns at the same length. */
const WARN_MS = 250
/** A hold this long is logged at debug, and is the least the Almanack mentions. */
const NOTICE_MS = 100
const CHECK_EVERY_MS = 100
/** The same operations are reported at most once in this long. */
const REPEAT_WINDOW_MS = 10_000
/**
 * A hold in which the process used less than this share of the time was a wait
 * and not work: for a disk, or a computer that was asleep, or a container that
 * was paused. A timer cannot tell these apart, so nothing here claims to.
 *
 * The CPU time is counted from the timer's last run, so it has in it what the
 * process did in the interval before the timer was due. On a hold of
 * {@link ALLOWANCE_FROM_MS} or more, one interval is allowed on top of the
 * share. Without that, a busy server makes work of a sleep of a few seconds.
 */
const WAIT_MAX_CPU_SHARE = 0.01
/** Shorter holds get no allowance: beside them an interval is long enough to hide work. */
const ALLOWANCE_FROM_MS = 1000
/** A wait this long is taken for sleep: an information line, and not a hold. */
const SLEEP_MIN_MS = 60_000

/** One time the loop was held, and what was open then, longest open first. */
export interface HeldLoop {
  heldMs: number
  /** The CPU time the process used meanwhile and in the interval before, on all its threads. */
  cpuMs: number
  operations: string[]
  at: string
}

/** What {@link heldLoopRecord} answers. */
export interface HeldLoopRecord {
  /** False when the reports have not run in this process, so the other two say nothing. */
  measured: boolean
  /** The longest hold in which the process worked. */
  longest: HeldLoop | null
  /**
   * The longest hold in which it hardly ran, when under a minute. Apart from
   * `longest`, so that a short sleep does not usually pass for work or hide it.
   * The CPU rule is a guess, though ({@link WAIT_MAX_CPU_SHARE}): a sleep under
   * a second beside a few milliseconds of CPU, or a longer one beside more than
   * the rule allows (several threads at work before it, or work on waking), is
   * still recorded as `longest`.
   */
  longestWait: HeldLoop | null
}

/** One set of operations already reported at one level, and what has been left out since. */
interface RepeatWindow {
  level: 'warn' | 'debug'
  operations: string[]
  until: number
  leftOut: number
  longestMs: number
}

const reports = processSingleton('process.heldLoopReports', () => ({
  stop: null as (() => void) | null,
  measured: false,
  longest: null as HeldLoop | null,
  longestWait: null as HeldLoop | null,
}))

/**
 * The longest hold and the longest wait since the reports started. For the
 * Almanack. In the server that is when its background services start, so one
 * during an earlier start-up step, such as a data migration, is not in it.
 */
export function heldLoopRecord(): HeldLoopRecord {
  return { measured: reports.measured, longest: reports.longest, longestWait: reports.longestWait }
}

function cpuMs(): number {
  const { user, system } = process.cpuUsage()
  return (user + system) / 1000
}

/**
 * Report, from now until the returned function is called, each time the event
 * loop is held: a warning at `warnMs`, a debug line from 100 ms. The job child
 * passes `Infinity`, since a hold there stops a job and not the server.
 *
 * A hold is measured by how late a timer fires, so it was at least as long as
 * the line says and at most `everyMs` longer. The same operations are reported
 * once in ten seconds; if they held the loop again in that time, one more line
 * at the end of it says how often and how long. Other operations, and a
 * warning after a debug line, are reported at once.
 *
 * One set of reports runs in a process: a second start returns the first's stop.
 */
export function startHeldLoopReports(options: { warnMs?: number; everyMs?: number } = {}): () => void {
  if (reports.stop) {
    log.debug('Held event loop reports are already running')
    return reports.stop
  }
  const warnMs = options.warnMs ?? WARN_MS
  const everyMs = options.everyMs ?? CHECK_EVERY_MS
  const windows = new Map<string, RepeatWindow>()

  /** The line owed for a window that has ended, or is being ended. True when there was one. */
  const reportLeftOut = (window: RepeatWindow): boolean => {
    if (window.leftOut === 0) return false
    log[window.level]('Event loop held again by the same open operations', {
      times: window.leftOut,
      longestMs: Math.round(window.longestMs),
      openWhileHeld: window.operations,
    })
    window.leftOut = 0
    window.longestMs = 0
    return true
  }

  const report = (now: number, heldMs: number, busyMs: number, operations: string[]): void => {
    const allowance = heldMs >= ALLOWANCE_FROM_MS ? everyMs : 0
    const waited = busyMs < heldMs * WAIT_MAX_CPU_SHARE + allowance
    if (waited && heldMs >= SLEEP_MIN_MS) {
      log.info('The process did not run for a while: the computer was probably asleep, or a disk did not answer', {
        forMs: Math.round(heldMs),
        cpuMs: Math.round(busyMs),
        openWhileHeld: operations,
      })
      return
    }
    const kind = waited ? 'longestWait' : 'longest'
    if (heldMs > (reports[kind]?.heldMs ?? 0)) {
      reports[kind] = { heldMs, cpuMs: busyMs, operations, at: new Date().toISOString() }
    }
    const level = heldMs >= warnMs ? 'warn' : 'debug'
    const key = JSON.stringify([level, operations])
    const window = windows.get(key)
    if (window) {
      window.leftOut += 1
      window.longestMs = Math.max(window.longestMs, heldMs)
      return
    }
    windows.set(key, { level, operations, until: now + REPEAT_WINDOW_MS, leftOut: 0, longestMs: 0 })
    log[level]('Event loop held: nothing else ran meanwhile', {
      heldMs: Math.round(heldMs),
      // Well under heldMs, the thread was waiting (for a disk, or asleep with the computer) and not computing.
      cpuMs: Math.round(busyMs),
      openWhileHeld: operations,
    })
  }

  let due = performance.now() + everyMs
  let cpuBefore = cpuMs()
  const timer = setInterval(() => {
    const now = performance.now()
    const cpuNow = cpuMs()
    for (const [key, window] of windows) {
      if (now < window.until) continue
      if (reportLeftOut(window)) window.until = now + REPEAT_WINDOW_MS
      else windows.delete(key)
    }
    const heldMs = now - due
    if (heldMs >= Math.min(NOTICE_MS, warnMs)) {
      report(now, heldMs, cpuNow - cpuBefore, operationsOpenSince(due))
    }
    forgetClosedOperations(true)
    due = now + everyMs
    cpuBefore = cpuNow
  }, everyMs)
  timer.unref()
  forgetClosedOperations(true)
  reports.measured = true

  const stop = (): void => {
    if (reports.stop !== stop) return
    reports.stop = null
    clearInterval(timer)
    for (const window of windows.values()) reportLeftOut(window)
    windows.clear()
    forgetClosedOperations(false)
    log.debug('Held event loop reports stopped')
  }
  reports.stop = stop
  log.debug('Held event loop reports started', { warnMs: Number.isFinite(warnMs) ? warnMs : null, everyMs })
  return stop
}
