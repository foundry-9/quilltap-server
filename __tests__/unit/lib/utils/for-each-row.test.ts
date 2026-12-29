/**
 * The one walk over many rows. The turns are real: a timer or a `setImmediate`
 * set beside a walk runs at one of them. Only the clock is made up, so that no
 * case depends on how fast the machine is.
 */

import { forEachRow, mapRows } from '@/lib/utils/for-each-row'
import { everyRowTakes } from '../../../helpers/slow-rows'

const upTo = (n: number): number[] => Array.from({ length: n }, (_unused, i) => i)

async function* inBatches<R>(batches: readonly (readonly R[])[]): AsyncGenerator<readonly R[]> {
  for (const batch of batches) yield batch
}

async function* oneByOne<R>(rows: readonly R[]): AsyncGenerator<R> {
  for (const row of rows) yield row
}

/** How many turns the event loop took while `work` ran. */
async function turnsDuring(work: () => Promise<unknown>): Promise<number> {
  let turns = 0
  let going = true
  const tick = (): void => {
    if (!going) return
    turns++
    setImmediate(tick)
  }
  setImmediate(tick)
  await work()
  going = false
  return turns
}

afterEach(() => jest.restoreAllMocks())

describe('forEachRow', () => {
  it('gives each row and its place, one after another, and answers how many', async () => {
    const log: string[] = []
    const walked = await forEachRow(['a', 'b', 'c'], async (row, index) => {
      log.push(`${row}${index} begins`)
      await Promise.resolve()
      log.push(`${row}${index} ends`)
    })
    expect(walked).toBe(3)
    expect(log).toEqual(['a0 begins', 'a0 ends', 'b1 begins', 'b1 ends', 'c2 begins', 'c2 ends'])
  })

  it('lets a timer fire during a long walk over synchronous work', async () => {
    let firedAt = -1
    let row = 0
    setTimeout(() => { firedAt = row }, 1)
    // 40 rows of 2 ms each, on the real clock.
    await forEachRow(upTo(40), (n) => {
      row = n
      const until = performance.now() + 2
      while (performance.now() < until) { /* what a synchronous query does */ }
    })
    expect(firedAt).toBeGreaterThanOrEqual(0)
    expect(firedAt).toBeLessThan(39)
  })

  it('goes by time and not by the number of rows', async () => {
    let now = 0
    jest.spyOn(performance, 'now').mockImplementation(() => now)
    const none = await turnsDuring(() => forEachRow(upTo(5000), () => {}))
    expect(none).toBe(0)
    // 100 rows of 1 ms: a turn after each 10 of them.
    expect(await turnsDuring(() => forEachRow(upTo(100), () => { now += 1 }))).toBe(10)
    expect(await turnsDuring(() => forEachRow(upTo(100), () => { now += 1 }, { budgetMs: 50 }))).toBe(2)
  })

  it('takes batches from an async source, and counts the rows across them', async () => {
    const seen: Array<[string, number]> = []
    const walked = await forEachRow(inBatches([['a', 'b'], [], ['c']]), (row, index) => { seen.push([row, index]) })
    expect(walked).toBe(3)
    expect(seen).toEqual([['a', 0], ['b', 1], ['c', 2]])
  })

  it('gives a turn between batches that turn out to be empty', async () => {
    everyRowTakes()
    expect(await turnsDuring(() => forEachRow(inBatches<string>([[], [], []]), () => {}))).toBeGreaterThanOrEqual(3)
  })

  it('takes single rows from an async source', async () => {
    const seen: string[] = []
    expect(await forEachRow(oneByOne(['a', 'b']), (row) => { seen.push(row) })).toBe(2)
    expect(seen).toEqual(['a', 'b'])
  })

  it('takes an array from an ordinary iterable for a row, as an entry of a map', async () => {
    const seen: string[] = []
    await forEachRow(new Map([['a', 1], ['b', 2]]), ([key, value]) => { seen.push(`${key}${value}`) })
    expect(seen).toEqual(['a1', 'b2'])
  })

  it.each([
    ['a list', [] as string[]],
    ['an async source', oneByOne<string>([])],
    ['a source of batches', inBatches<string>([])],
  ])('does nothing for %s with nothing in it', async (_what, source) => {
    const fn = jest.fn()
    expect(await forEachRow(source as string[], fn)).toBe(0)
    expect(fn).not.toHaveBeenCalled()
  })

  it('asks the source for a row only after the turn, so that one can end itself there', async () => {
    everyRowTakes()
    let stop = false
    function* untilStop(): Generator<number> {
      for (const n of upTo(10)) {
        if (stop) return
        yield n
      }
    }
    const walked = await forEachRow(untilStop(), (n) => {
      if (n === 2) setImmediate(() => { stop = true })
    })
    expect(walked).toBe(3)
  })

  describe('with a signal', () => {
    it('stops at the next row and throws what the signal carries', async () => {
      everyRowTakes()
      const controller = new AbortController()
      const reason = new Error('the run was stopped')
      const seen: number[] = []
      const walk = forEachRow(upTo(10), (n) => {
        seen.push(n)
        if (n === 2) setImmediate(() => controller.abort(reason))
      }, { signal: controller.signal })
      await expect(walk).rejects.toBe(reason)
      expect(seen).toEqual([0, 1, 2])
    })

    it('stops within a batch, and closes the source', async () => {
      const controller = new AbortController()
      let closed = false
      async function* batches(): AsyncGenerator<number[]> {
        try {
          yield [1, 2, 3]
          yield [4]
        } finally {
          closed = true
        }
      }
      const seen: number[] = []
      await expect(forEachRow(batches(), (n) => {
        seen.push(n)
        if (n === 2) controller.abort(new Error('enough'))
      }, { signal: controller.signal })).rejects.toThrow('enough')
      expect(seen).toEqual([1, 2])
      expect(closed).toBe(true)
    })

    it('calls nothing when it had fired before the walk began', async () => {
      const fn = jest.fn()
      await expect(forEachRow([1], fn, { signal: AbortSignal.abort(new Error('too late')) })).rejects.toThrow('too late')
      expect(fn).not.toHaveBeenCalled()
    })

    it('is not an error when it fires after the last row', async () => {
      const controller = new AbortController()
      expect(await forEachRow([1, 2], (n) => { if (n === 2) controller.abort() }, { signal: controller.signal })).toBe(2)
    })
  })

  it.each([
    ['thrown', () => { throw new Error('row 1 failed') }],
    ['rejected', async () => { throw new Error('row 1 failed') }],
  ])('an error %s by the function ends the walk', async (_how, fail) => {
    const seen: number[] = []
    await expect(forEachRow(upTo(3), (n) => {
      seen.push(n)
      return n === 1 ? fail() : undefined
    })).rejects.toThrow('row 1 failed')
    expect(seen).toEqual([0, 1])
  })

  it('an error from the source ends the walk, and is not taken for its end', async () => {
    async function* breaks(): AsyncGenerator<number[]> {
      yield [1]
      throw new Error('the second page could not be read')
    }
    const seen: number[] = []
    await expect(forEachRow(breaks(), (n) => { seen.push(n) })).rejects.toThrow('the second page could not be read')
    expect(seen).toEqual([1])
  })
})

describe('mapRows', () => {
  it('answers in the order of the rows, whatever the source and however long each takes', async () => {
    const twice = async (n: number): Promise<number> => {
      if (n === 1) await new Promise((resolve) => setTimeout(resolve, 5))
      return n * 2
    }
    expect(await mapRows([1, 2, 3], twice)).toEqual([2, 4, 6])
    expect(await mapRows(inBatches([[1, 2], [3]]), (n) => n + 1)).toEqual([2, 3, 4])
    expect(await mapRows([], twice)).toEqual([])
  })

  it('gives turns as forEachRow does, and keeps an answer that is undefined', async () => {
    everyRowTakes()
    let made: Array<number | undefined> = []
    const turns = await turnsDuring(async () => { made = await mapRows(upTo(5), (n) => (n % 2 ? n : undefined)) })
    expect(made).toEqual([undefined, 1, undefined, 3, undefined])
    expect(turns).toBeGreaterThanOrEqual(4)
  })
})
