/**
 * @jest-environment jsdom
 */

/**
 * The shared clock: one timer per granularity, ticking just past each
 * boundary, stopped with its last subscriber, parked in a hidden tab when
 * finer than a minute and resynced on the way back.
 */

import { __resetNowTickersForTests, DAY_GRANULARITY_MS, nowSnapshot, subscribeNow } from '@/lib/ui/now-ticker'

const NOON = Date.parse('2026-08-26T12:00:00.000Z')
let hidden = false
const stops: Array<() => void> = []

const subscribe = (granularity: number, fn: () => void = jest.fn()) => {
  const stop = subscribeNow(granularity, fn)
  stops.push(stop)
  return { fn: fn as jest.Mock, stop }
}

function setHidden(value: boolean): void {
  hidden = value
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeAll(() => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
})

beforeEach(() => {
  hidden = false
  __resetNowTickersForTests()
  jest.useFakeTimers()
  jest.setSystemTime(NOON)
})

afterEach(() => {
  stops.splice(0).forEach((stop) => stop())
  __resetNowTickersForTests()
  jest.useRealTimers()
})

describe('ticking', () => {
  it('holds its reading between ticks and lands just past the boundary', () => {
    jest.setSystemTime(NOON + 40_000)
    const { fn } = subscribe(60_000)
    expect(nowSnapshot(60_000)).toBe(NOON + 40_000)

    jest.advanceTimersByTime(20_000)
    expect(fn).not.toHaveBeenCalled()
    expect(nowSnapshot(60_000)).toBe(NOON + 40_000)

    jest.advanceTimersByTime(1)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(nowSnapshot(60_000)).toBe(NOON + 60_001)

    jest.advanceTimersByTime(60_000)
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it('shares one timer among the subscribers of a granularity', () => {
    const a = subscribe(60_000)
    jest.advanceTimersByTime(5_000)
    const b = subscribe(60_000)
    expect(jest.getTimerCount()).toBe(1)
    // A late joiner does not move the reading the others have rendered.
    expect(nowSnapshot(60_000)).toBe(NOON)
    jest.advanceTimersByTime(55_001)
    expect(a.fn).toHaveBeenCalledTimes(1)
    expect(b.fn).toHaveBeenCalledTimes(1)
  })

  it('keeps granularities apart', () => {
    const seconds = subscribe(1_000)
    const minutes = subscribe(60_000)
    jest.advanceTimersByTime(1_001)
    expect(seconds.fn).toHaveBeenCalledTimes(1)
    expect(minutes.fn).not.toHaveBeenCalled()
  })

  it('stops the timer with the last subscriber, and reads afresh for the next', () => {
    const a = subscribe(60_000)
    const b = subscribe(60_000)
    a.stop()
    expect(jest.getTimerCount()).toBe(1)
    b.stop()
    expect(jest.getTimerCount()).toBe(0)

    jest.setSystemTime(NOON + 90_000)
    subscribe(60_000)
    expect(nowSnapshot(60_000)).toBe(NOON + 90_000)
  })

  it('does not re-arm when the last subscriber leaves during a tick', () => {
    const stop = subscribeNow(60_000, () => stop())
    jest.advanceTimersByTime(60_001)
    expect(jest.getTimerCount()).toBe(0)
  })

  it('ticks day granularity at midnight', () => {
    const { fn } = subscribe(DAY_GRANULARITY_MS)
    jest.advanceTimersByTime(12 * 3_600_000 - 1)
    expect(fn).not.toHaveBeenCalled()
    jest.advanceTimersByTime(1)
    expect(fn).toHaveBeenCalledTimes(1)
  })
})

describe('a hidden tab', () => {
  it('parks a fine ticker and catches it up on return', () => {
    const { fn } = subscribe(1_000)
    setHidden(true)
    expect(jest.getTimerCount()).toBe(0)
    jest.advanceTimersByTime(10_000)
    expect(fn).not.toHaveBeenCalled()

    setHidden(false)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(nowSnapshot(1_000)).toBe(NOON + 10_000)
    expect(jest.getTimerCount()).toBe(1)
  })

  it('arms nothing for a fine ticker begun while hidden', () => {
    subscribe(60_000)
    setHidden(true)
    subscribe(1_000)
    expect(jest.getTimerCount()).toBe(1)
  })

  it('leaves a minute ticker running', () => {
    const { fn } = subscribe(60_000)
    setHidden(true)
    jest.advanceTimersByTime(120_001)
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it('does not notify on return when no time has passed, or with nobody subscribed', () => {
    const gone = subscribe(1_000)
    gone.stop()
    const { fn } = subscribe(60_000)
    setHidden(true)
    setHidden(false)
    expect(fn).not.toHaveBeenCalled()
    expect(jest.getTimerCount()).toBe(1)
  })
})
