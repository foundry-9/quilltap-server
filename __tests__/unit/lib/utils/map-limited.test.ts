/**
 * mapLimited — the bounded-concurrency map the character generators and the
 * collage composer share.
 */

import { mapLimited } from '@/lib/utils/map-limited'

/** A unit of work that reports how many of its siblings were in flight with it. */
function tracker() {
  let inFlight = 0
  let peak = 0
  return {
    peak: () => peak,
    work: async <T>(value: T, delayMs: number): Promise<T> => {
      inFlight++
      peak = Math.max(peak, inFlight)
      await new Promise((resolve) => setTimeout(resolve, delayMs))
      inFlight--
      return value
    },
  }
}

describe('mapLimited', () => {
  it('never runs more than the limit at once, and fills every lane', async () => {
    const t = tracker()
    await mapLimited([1, 2, 3, 4, 5, 6, 7, 8, 9], 3, (n) => t.work(n, 5))
    expect(t.peak()).toBe(3)
  })

  it('keeps results in item order whichever finished first', async () => {
    const t = tracker()
    // The first item is the slowest, the last the quickest.
    const out = await mapLimited([40, 30, 20, 10], 4, (ms, i) => t.work(`item-${i}`, ms))
    expect(out).toEqual(['item-0', 'item-1', 'item-2', 'item-3'])
  })

  it('runs one at a time at a limit of 1', async () => {
    const t = tracker()
    const order: number[] = []
    await mapLimited([1, 2, 3], 1, async (n) => {
      await t.work(n, 3)
      order.push(n)
    })
    expect(t.peak()).toBe(1)
    expect(order).toEqual([1, 2, 3])
  })

  it('treats a limit below 1, or one that is not a number, as 1', async () => {
    for (const limit of [0, -4, Number.NaN]) {
      const t = tracker()
      const out = await mapLimited([1, 2, 3], limit, (n) => t.work(n * 2, 2))
      expect(out).toEqual([2, 4, 6])
      expect(t.peak()).toBe(1)
    }
  })

  it('does not open more lanes than there are items', async () => {
    const t = tracker()
    await mapLimited([1, 2], 16, (n) => t.work(n, 3))
    expect(t.peak()).toBe(2)
  })

  it('returns an empty list for no items without calling the worker', async () => {
    const work = jest.fn()
    await expect(mapLimited([], 4, work)).resolves.toEqual([])
    expect(work).not.toHaveBeenCalled()
  })

  it('rejects when the worker rejects', async () => {
    await expect(
      mapLimited([1, 2, 3], 2, async (n) => {
        if (n === 2) throw new Error('boom')
        return n
      }),
    ).rejects.toThrow('boom')
  })

  it('starts no further items once one has rejected', async () => {
    const started: number[] = []
    await expect(
      mapLimited([1, 2, 3, 4, 5, 6], 2, async (n) => {
        started.push(n)
        await new Promise((resolve) => setTimeout(resolve, 2))
        if (n === 1) throw new Error('boom')
        return n
      }),
    ).rejects.toThrow('boom')
    // Give any lane that would have carried on the time to do so.
    await new Promise((resolve) => setTimeout(resolve, 20))
    // Item 2 was already running beside item 1 and finishes; nothing after it starts.
    expect(started).toEqual([1, 2])
  })
})
