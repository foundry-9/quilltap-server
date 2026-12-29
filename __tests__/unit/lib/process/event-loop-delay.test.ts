/**
 * Seeing a held event loop (`lib/process/event-loop-delay.ts`) and the register
 * of what is open (`lib/process/open-operations.ts`).
 *
 * The holds are real ones, `sleepSync` on this thread, and are only ever
 * asserted to be at least as long as they were made. Time that would take too
 * long to pass (the ten-second window, a night asleep) is a jump of
 * `performance.now()`.
 */

import {
  type HeldLoopRecord,
  heldLoopRecord,
  runOperation,
  startHeldLoopReports,
  watchEventLoopDelay,
} from '@/lib/process/event-loop-delay'
import { forgetClosedOperations, openOperation, operationsOpenSince } from '@/lib/process/open-operations'
import { processSingleton } from '@/lib/utils/process-singleton'
import { sleep, sleepSync } from '@/lib/utils/sleep'

const mockLog = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
jest.mock('@/lib/logger', () => ({
  logger: {
    child: () => ({
      debug: (...args: unknown[]) => mockLog.debug(...args),
      info: (...args: unknown[]) => mockLog.info(...args),
      warn: (...args: unknown[]) => mockLog.warn(...args),
      error: (...args: unknown[]) => mockLog.error(...args),
    }),
  },
}))

const HELD = 'Event loop held: nothing else ran meanwhile'
const HELD_AGAIN = 'Event loop held again by the same open operations'
/** Checked often, so that a hold is measured to within 10 ms and not 100. */
const OFTEN = { everyMs: 10 }

type Fields = { heldMs?: number; openWhileHeld?: string[]; times?: number; longestMs?: number }
function lines(level: 'debug' | 'info' | 'warn', message: string): Fields[] {
  return mockLog[level].mock.calls.filter(([m]) => m === message).map(([, fields]) => fields as Fields)
}

/** Keep this thread computing, where `sleepSync` keeps it waiting. */
function spin(ms: number): void {
  const until = performance.now() + ms
  while (performance.now() < until) { /* work */ }
}

/** The one record of the process, which every case here writes. The module keeps this object, so it is emptied and not replaced. */
const record = processSingleton<HeldLoopRecord>('process.heldLoopReports', () => {
  throw new Error('lib/process/event-loop-delay.ts keeps its record under another key')
})

let jumpedMs = 0
let stop: () => void = () => undefined

beforeEach(() => {
  jest.clearAllMocks()
  jumpedMs = 0
  Object.assign(record, { measured: false, longest: null, longestWait: null })
  const real = performance.now.bind(performance)
  jest.spyOn(performance, 'now').mockImplementation(() => real() + jumpedMs)
})

afterEach(() => {
  stop()
  stop = () => undefined
  jest.restoreAllMocks()
})

describe('runOperation', () => {
  const open = () => operationsOpenSince(performance.now())

  it('is open while the work runs, and answers what the work answers', async () => {
    let inside: string[] = []
    await expect(runOperation('read', async () => {
      await sleep(1)
      inside = open()
      return 7
    })).resolves.toBe(7)
    expect(inside).toEqual(['read'])
    expect(open()).toEqual([])
  })

  it('leaves no label when its work fails, at once or later', async () => {
    await expect(runOperation('later', async () => { await sleep(1); throw new Error('late') })).rejects.toThrow('late')
    await expect(runOperation('at once', () => { throw new Error('early') })).rejects.toThrow('early')
    expect(open()).toEqual([])
  })

  it('lists the longest open first, and two of one name once', () => {
    const ends = [openOperation('first')]
    sleepSync(2)
    ends.push(openOperation('second'), openOperation('first'))
    expect(open()).toEqual(['first', 'second'])
    ends[0]()
    ends[0]()
    expect(open()).toEqual(['second', 'first'])
    ends.forEach((end) => end())
    expect(open()).toEqual([])
  })

  it('keeps nothing that has closed while no reports run', () => {
    forgetClosedOperations(false)
    openOperation('gone')()
    expect(operationsOpenSince(0)).toEqual([])
  })
})

describe('startHeldLoopReports', () => {
  it('warns of a hold with the name of the operation that made it, although it has ended by then', async () => {
    stop = startHeldLoopReports(OFTEN)
    await sleep(30)
    // Settles in the same turn as the hold, before any timer can fire.
    await runOperation('GET /api/v1/things', async () => { sleepSync(300) })
    await sleep(30)

    const held = lines('warn', HELD)
    expect(held).toHaveLength(1)
    expect(held[0].openWhileHeld).toEqual(['GET /api/v1/things'])
    expect(held[0].heldMs).toBeGreaterThanOrEqual(280)
  })

  it('does not list what had ended before the hold began', async () => {
    stop = startHeldLoopReports(OFTEN)
    await runOperation('earlier', async () => undefined)
    await sleep(40)
    sleepSync(300)
    await sleep(30)
    expect(lines('warn', HELD).map((l) => l.openWhileHeld)).toEqual([[]])
  })

  it('gives one line and a count for a second hold within ten seconds', async () => {
    stop = startHeldLoopReports(OFTEN)
    const hold = () => runOperation('sweep', async () => { sleepSync(300) })
    await sleep(20)
    await hold()
    await sleep(30)
    await hold()
    await sleep(30)
    expect(lines('warn', HELD)).toHaveLength(1)
    expect(lines('warn', HELD_AGAIN)).toHaveLength(0)

    stop()
    const again = lines('warn', HELD_AGAIN)
    expect(again).toEqual([expect.objectContaining({ times: 1, openWhileHeld: ['sweep'] })])
    expect(again[0].longestMs).toBeGreaterThanOrEqual(280)
  })

  it('writes the count when the ten seconds are over, and then reports afresh', async () => {
    stop = startHeldLoopReports(OFTEN)
    const end = openOperation('import')
    await sleep(20)
    sleepSync(300)
    await sleep(30)
    sleepSync(300)
    await sleep(30)
    // The jump is itself a hold of ten seconds, by the same operation: the
    // count is written first, and the hold is left for the next window.
    jumpedMs += 10_100
    await sleep(30)
    expect(lines('warn', HELD)).toHaveLength(1)
    expect(lines('warn', HELD_AGAIN).map((l) => l.times)).toEqual([1])
    jumpedMs += 10_100
    await sleep(30)
    expect(lines('warn', HELD_AGAIN).map((l) => l.times)).toEqual([1, 1])
    end()
  })

  it('reports another operation, and a warning after a debug line, at once', async () => {
    stop = startHeldLoopReports(OFTEN)
    await sleep(20)
    await runOperation('one', async () => { sleepSync(150) })
    await sleep(30)
    await runOperation('one', async () => { sleepSync(300) })
    await sleep(30)
    await runOperation('two', async () => { sleepSync(300) })
    await sleep(30)
    expect(lines('debug', HELD).map((l) => l.openWhileHeld)).toEqual([['one']])
    expect(lines('warn', HELD).map((l) => l.openWhileHeld)).toEqual([['one'], ['two']])
  })

  it('logs at debug only in the job child, however long the hold', async () => {
    stop = startHeldLoopReports({ ...OFTEN, warnMs: Infinity })
    await sleep(20)
    await runOperation('MEMORY_EXTRACTION', async () => { sleepSync(300) })
    await sleep(30)
    expect(mockLog.warn).not.toHaveBeenCalled()
    expect(lines('debug', HELD).map((l) => l.openWhileHeld)).toEqual([['MEMORY_EXTRACTION']])
  })

  it('keeps a short sleep apart from the longest pause, and a later working hold is not lost behind it (L315)', async () => {
    expect(heldLoopRecord()).toEqual({ measured: false, longest: null, longestWait: null })
    stop = startHeldLoopReports(OFTEN)
    await sleep(20)
    // With almost no CPU time.
    jumpedMs += 40_000
    await sleep(30)
    const slept = heldLoopRecord()
    expect(slept.measured).toBe(true)
    // Not `null`: a loaded machine can hold the loop for a moment of its own.
    expect(slept.longest?.heldMs ?? 0).toBeLessThan(39_000)
    expect(slept.longestWait!.heldMs).toBeGreaterThanOrEqual(39_900)
    expect(slept.longestWait!.cpuMs).toBeLessThan(400)

    await runOperation('sums', async () => { spin(600) })
    await sleep(30)
    const worked = heldLoopRecord()
    expect(worked.longest!.heldMs).toBeGreaterThanOrEqual(580)
    expect(worked.longest!.heldMs).toBeLessThan(39_000)
    expect(worked.longest!.operations).toEqual(['sums'])
    expect(worked.longest!.cpuMs).toBeGreaterThan(100)
    expect(worked.longestWait).toEqual(slept.longestWait)
  })

  it('counts a minute or more without work for no pause, and names what was open', async () => {
    stop = startHeldLoopReports(OFTEN)
    const end = openOperation('GET /api/v1/files/[id]')
    await sleep(20)
    jumpedMs += 8 * 3_600_000
    await sleep(30)
    end()
    expect(mockLog.warn).not.toHaveBeenCalled()
    expect(mockLog.info.mock.calls).toEqual([[
      'The process did not run for a while: the computer was probably asleep, or a disk did not answer',
      { forMs: expect.any(Number), cpuMs: expect.any(Number), openWhileHeld: ['GET /api/v1/files/[id]'] },
    ]])
    const { longest, longestWait } = heldLoopRecord()
    expect(longest?.heldMs ?? 0).toBeLessThan(60_000)
    expect(longestWait?.heldMs ?? 0).toBeLessThan(60_000)
  })

  it('does not keep the process alive, runs once in a process, and stops', async () => {
    const setIntervalSpy = jest.spyOn(global, 'setInterval')
    stop = startHeldLoopReports(OFTEN)
    expect(startHeldLoopReports(OFTEN)).toBe(stop)
    expect(setIntervalSpy).toHaveBeenCalledTimes(1)
    const timer = setIntervalSpy.mock.results[0].value as NodeJS.Timeout
    expect(timer.hasRef()).toBe(false)

    stop()
    await sleep(20)
    sleepSync(300)
    await sleep(30)
    expect(mockLog.warn).not.toHaveBeenCalled()
  })

  it('is one set of reports for two copies of the module', () => {
    stop = startHeldLoopReports(OFTEN)
    jest.isolateModules(() => {
      const copy = jest.requireActual<typeof import('@/lib/process/event-loop-delay')>('@/lib/process/event-loop-delay')
      expect(copy.startHeldLoopReports).not.toBe(startHeldLoopReports)
      expect(copy.startHeldLoopReports(OFTEN)).toBe(stop)
    })
  })
})

describe('the CPU time of the interval before a hold (L405)', () => {
  /** As the server has it: up to 100 ms of ordinary work comes before a hold. */
  const AS_THE_SERVER = { everyMs: 100 }

  /** Use this much CPU time, however long a busy machine takes to give it. */
  function burn(ms: number): void {
    const before = process.cpuUsage()
    for (;;) {
      const { user, system } = process.cpuUsage(before)
      if ((user + system) / 1000 >= ms) return
    }
  }

  it('does not make work of a short sleep, on a server that was busy just before it', async () => {
    stop = startHeldLoopReports(AS_THE_SERVER)
    const end = openOperation('GET /api/v1/things')
    burn(75)
    jumpedMs += 5_000
    await sleep(150)
    end()
    const { longest, longestWait } = heldLoopRecord()
    expect(longest).toBeNull()
    expect(longestWait!.heldMs).toBeGreaterThanOrEqual(4_900)
    // More than 1% of the hold: the share alone calls it work.
    expect(longestWait!.cpuMs).toBeGreaterThanOrEqual(longestWait!.heldMs * 0.01)
  })

  it('still counts a second of work as work', async () => {
    stop = startHeldLoopReports(AS_THE_SERVER)
    await runOperation('sums', async () => { spin(1_300) })
    await sleep(150)
    const { longest, longestWait } = heldLoopRecord()
    expect(longest!.heldMs).toBeGreaterThanOrEqual(1_000)
    expect(longest!.operations).toEqual(['sums'])
    expect(longestWait).toBeNull()
  })

  it('makes no allowance on a hold under a second, where it could hide work', async () => {
    stop = startHeldLoopReports(AS_THE_SERVER)
    burn(75)
    jumpedMs += 400
    await sleep(150)
    const { longest, longestWait } = heldLoopRecord()
    expect(longest!.heldMs).toBeGreaterThanOrEqual(300)
    expect(longestWait).toBeNull()
  })
})

describe('watchEventLoopDelay', () => {
  it('counts a hold that fills the whole of what it watched', () => {
    // No timer fires between the start and the stop.
    const watch = watchEventLoopDelay()
    sleepSync(120)
    const delay = watch.stop()
    expect(delay.maxMs).toBeGreaterThanOrEqual(100)
    expect(watch.stop()).toEqual(delay)
  })

  it('reads near nothing for an idle loop, and watches of their own do not mix', async () => {
    const outer = watchEventLoopDelay()
    expect(outer.read()).toEqual({ p50Ms: 0, p99Ms: 0, maxMs: 0 })
    sleepSync(120)
    await sleep(20)
    const inner = watchEventLoopDelay()
    await sleep(150)
    expect(inner.stop().p50Ms).toBeLessThan(50)
    expect(outer.stop().maxMs).toBeGreaterThanOrEqual(100)
  })

  it('does not keep the process alive', () => {
    const setIntervalSpy = jest.spyOn(global, 'setInterval')
    const watch = watchEventLoopDelay()
    expect((setIntervalSpy.mock.results[0].value as NodeJS.Timeout).hasRef()).toBe(false)
    watch.stop()
  })
})
