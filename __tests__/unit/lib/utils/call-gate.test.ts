/**
 * The call gate: at most `limit` pieces of work in flight, first come first
 * served, whoever holds the gate.
 */

import { createCallGate } from '@/lib/utils/call-gate'

/** Work that stays in flight until `release()` is called. */
function held<T>(value: T) {
  let release!: () => void
  const done = new Promise<void>((resolve) => { release = resolve })
  return { release, work: async () => { await done; return value } }
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

describe('createCallGate', () => {
  it.each([0, -3, Number.NaN])('treats a limit of %p as one lane', (limit) => {
    expect(createCallGate(limit).limit).toBe(1)
  })

  it('floors a fractional limit', () => {
    expect(createCallGate(3.9).limit).toBe(3)
  })

  it('never lets more than the limit run at once, and hands a freed lane to the next in line', async () => {
    const gate = createCallGate(2)
    let active = 0
    let peak = 0
    const started: number[] = []
    const jobs = [0, 1, 2, 3, 4].map((n) => {
      const h = held(n)
      const promise = gate.run(async () => {
        active++
        peak = Math.max(peak, active)
        started.push(n)
        try {
          return await h.work()
        } finally {
          active--
        }
      })
      return { ...h, promise }
    })

    await tick()
    expect(started).toEqual([0, 1])

    jobs[1].release()
    await tick()
    expect(started).toEqual([0, 1, 2])

    jobs[0].release()
    jobs[2].release()
    await tick()
    expect(started).toEqual([0, 1, 2, 3, 4])

    jobs[3].release()
    jobs[4].release()
    await expect(Promise.all(jobs.map(j => j.promise))).resolves.toEqual([0, 1, 2, 3, 4])
    expect(peak).toBe(2)
  })

  it('does not let a newcomer slip past the limit while a freed lane is being handed over', async () => {
    const gate = createCallGate(1)
    let active = 0
    let peak = 0
    const work = async () => {
      active++
      peak = Math.max(peak, active)
      await tick()
      active--
    }
    const first = gate.run(work)
    const second = gate.run(work)
    // Arrives the moment the first finishes, while the lane is on its way to the second.
    const third = first.then(() => gate.run(work))
    await Promise.all([first, second, third])
    expect(peak).toBe(1)
  })

  it('with a limit of one, runs the work strictly in the order it was handed over', async () => {
    const gate = createCallGate(1)
    const order: string[] = []
    await Promise.all(['a', 'b', 'c'].map(name => gate.run(async () => {
      order.push(`${name}:start`)
      await tick()
      order.push(`${name}:end`)
    })))
    expect(order).toEqual(['a:start', 'a:end', 'b:start', 'b:end', 'c:start', 'c:end'])
  })

  it('frees the lane when the work throws, and rejects with the work\'s error', async () => {
    const gate = createCallGate(1)
    await expect(gate.run(async () => { throw new Error('boom') })).rejects.toThrow('boom')
    await expect(gate.run(async () => 'next')).resolves.toBe('next')
  })
})
